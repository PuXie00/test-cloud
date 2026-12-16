import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { usePermissions } from "@/app/auth/permissions";
import { nextNewSequenceName } from "@/app/project/action-sequence/sequence-name";
import { allocateSequenceIdsInProject } from "@/app/project/action-sequence/sequence-id";
import type { ActionSequenceConfig, ModelPose } from "@/app/project/action-sequence/types";
import { buildCapturedPoseSequence } from "@/app/project/capture-pose-sequence";
import type {
  ProgramConfig,
  ProgramItemRunOptions,
  ProjectDocument,
  ProjectMotion,
} from "@/app/project/project-document-types";
import { programToMotion } from "@/app/project/motion-persist";
import { useProject } from "@/app/project/use-project";
import { motionProgramToProgram, resolveProgramChapterItems } from "../components/program-panel/resolve-program-motion";
import { isControlProgramEmpty } from "../components/program-panel/program-utils";
import { createProgramEntryId, PROGRAM_CHANNEL_COUNT, reconcileChannelTransitions } from "@/app/project/program-channels";
import type { Program } from "../components/program-panel/program-data";
import { ProgramContext, type ProgramContextValue } from "./program-context";

export type { PageItems } from "./program-context";
export { useProgram } from "./program-context";

type ProgramProviderProps = { children: ReactNode };

const buildEmptyProgram = (document: ProjectDocument): Program => ({
  id: "prog-empty",
  name: document.meta.name,
  note: undefined,
  chapters: [],
});

const resolveProgramFromDocument = (
  document: ProjectDocument | undefined,
): Program => {
  if (!document) return { id: "prog-empty", name: "", chapters: [] };
  return motionProgramToProgram(document.motion) ?? buildEmptyProgram(document);
};

export const ProgramProvider = ({ children }: ProgramProviderProps) => {
  const { currentProject, updateCurrentDocument, documentRevision } = useProject();
  const { can } = usePermissions();
  const [program, setProgram] = useState<Program>(() =>
    resolveProgramFromDocument(currentProject?.document),
  );
  const [currentChapterId, setCurrentChapterId] = useState<string>(
    () => resolveProgramFromDocument(currentProject?.document).chapters[0]?.id ?? "",
  );
  const [chapterCursors, setChapterCursors] = useState<Record<string, Record<number, string>>>({});
  const [lastPersistError, setLastPersistError] = useState<string | null>(null);

  const programRef = useRef(program);
  programRef.current = program;
  const currentChapterIdRef = useRef(currentChapterId);
  currentChapterIdRef.current = currentChapterId;
  const hydratingRef = useRef(false);
  const hydratedProjectIdRef = useRef<string | null>(null);
  const hydratedMotionRef = useRef<ProjectMotion | null>(null);

  useEffect(() => {
    if (!currentProject?.document) {
      if (hydratedProjectIdRef.current !== null) {
        hydratedProjectIdRef.current = null;
        hydratedMotionRef.current = null;
        hydratingRef.current = true;
        const empty = resolveProgramFromDocument(undefined);
        programRef.current = empty;
        setProgram(empty);
        setCurrentChapterId("");
        setChapterCursors({});
        hydratingRef.current = false;
      }
      return;
    }

    const document = currentProject.document;
    const projectChanged = hydratedProjectIdRef.current !== currentProject.id;
    if (!projectChanged) {
      if (documentRevision.origin === "program") {
        hydratedMotionRef.current = document.motion;
        return;
      }
      if (
        documentRevision.origin === "setup" &&
        hydratedMotionRef.current === document.motion
      ) {
        return;
      }
    }

    const nextProgram = resolveProgramFromDocument(document);
    const nextChapterId = nextProgram.chapters.some(
      (chapter) => chapter.id === currentChapterIdRef.current,
    )
      ? currentChapterIdRef.current
      : (nextProgram.chapters[0]?.id ?? "");

    hydratingRef.current = true;
    programRef.current = nextProgram;
    setProgram(nextProgram);
    setCurrentChapterId(nextChapterId);
    if (projectChanged) setChapterCursors({});
    hydratedProjectIdRef.current = currentProject.id;
    hydratedMotionRef.current = document.motion;
    hydratingRef.current = false;
  }, [currentProject?.id, currentProject?.document, documentRevision]);

  const currentChapter = useMemo(
    () => program.chapters.find((chapter) => chapter.id === currentChapterId) ?? program.chapters[0],
    [program.chapters, currentChapterId]
  );

  const pageItems = useMemo(
    () => ({
      chapterId: currentChapter?.id ?? "",
      startIndex: 0,
      sequences: currentChapter?.items ?? [],
      channelNotes: currentChapter?.channelNotes,
      channelTransitions: currentChapter?.channelTransitions,
      selectedEntries: currentChapter && chapterCursors[currentChapter.id],
    }),
    [currentChapter, chapterCursors]
  );

  const isProgramEmpty = useMemo(
    () => isControlProgramEmpty(currentProject?.document, program),
    [currentProject?.document, program],
  );

  const commitProgramProjection = useCallback(
    (nextProgram: Program): boolean => {
      if (hydratingRef.current) return false;
      if (!currentProject?.document) return false;
      const result = updateCurrentDocument(
        (doc) => ({
          ...doc,
          motion: programToMotion(nextProgram, doc.motion),
        }),
        "program",
      );
      if (!result.ok) {
        setLastPersistError(result.reason);
        return false;
      }
      setLastPersistError(null);
      programRef.current = nextProgram;
      setProgram(nextProgram);
      return true;
    },
    [currentProject?.document, updateCurrentDocument],
  );

  const mutateProgram = useCallback(
    (updater: (current: Program) => Program) => {
      const next = updater(programRef.current);
      if (next === programRef.current) return;
      commitProgramProjection(next);
    },
    [commitProgramProjection],
  );

  // 控制页只投影能解析的序列。改动作备注或章节名时，保留工程里的完整条目。
  const updateProgramMetadata = useCallback(
    (programId: string, update: (program: ProgramConfig, motion: ProjectMotion) => ProgramConfig, permission: "program.edit" | "control.run" = "program.edit"): boolean => {
      if (!can(permission) || hydratingRef.current || programId !== programRef.current.id) {
        return false;
      }
      let nextMotion: ProjectMotion | undefined;
      const result = updateCurrentDocument((doc) => {
        const program = doc.motion.programs.find((item) => item.id === programId);
        if (!program) throw new Error("未找到节目");
        const next = update(program, doc.motion);
        if (next === program) return doc;
        nextMotion = {
          ...doc.motion,
          programs: doc.motion.programs.map((item) => item === program ? next : item),
        };
        return { ...doc, motion: nextMotion };
      }, "program");
      if (!result.ok) {
        setLastPersistError(result.reason);
        return false;
      }
      setLastPersistError(null);
      const projection = nextMotion && motionProgramToProgram(nextMotion, programId);
      if (projection) {
        programRef.current = projection;
        setProgram(projection);
      }
      return true;
    },
    [can, updateCurrentDocument],
  );

  const setProgramItemNote = useCallback(
    (programId: string, chapterId: string, index: number, refId: number, text: string, entryId?: string) => {
      const note = text.trim() || undefined;
      return updateProgramMetadata(programId, (program, motion) => {
        const chapter = program.chapters.find((candidate) => candidate.id === chapterId);
        if (!chapter) throw new Error("未找到章节");
        const row = resolveProgramChapterItems(motion, chapter.items)[index];
        if (!row || row.sequence.id !== refId) throw new Error("动作条目已变更");
        const item = chapter.items[row.sourceIndex]!;
        if (entryId !== undefined && item.entryId !== entryId) {
          throw new Error("动作条目已变更");
        }
        if (item.note === note) return program;
        const items = chapter.items.slice();
        items[row.sourceIndex] = { ...item, note };
        return {
          ...program,
          chapters: program.chapters.map((candidate) => candidate === chapter ? { ...chapter, items } : candidate),
        };
      });
    },
    [updateProgramMetadata],
  );

  const setCurrentChapter = useCallback((chapterId: string) => {
    setCurrentChapterId(chapterId);
  }, []);

  const moveItemToChannel = useCallback((
    fromChapterId: string, fromIndex: number, toChapterId: string, channelIndex: number, expectedEntryId?: string,
  ) => {
    if (!Number.isInteger(channelIndex) || channelIndex < 0 || channelIndex >= PROGRAM_CHANNEL_COUNT) return;
    // 移出原通道会断开前后两段过渡，自定义的随之丢弃，移动后提示。
    let dropped = 0;
    const saved = updateProgramMetadata(programRef.current.id, (program, motion) => {
      dropped = 0;
      const source = program.chapters.find(chapter => chapter.id === fromChapterId);
      if (!source || !program.chapters.some(chapter => chapter.id === toChapterId)) return program;
      const row = resolveProgramChapterItems(motion, source.items)[fromIndex];
      if (!row) return program;
      const original = source.items[row.sourceIndex]!;
      const moved = { ...original, channelIndex };
      if (expectedEntryId !== undefined && moved.entryId !== expectedEntryId) return program;
      const chapters = program.chapters.map(chapter => {
        if (chapter.id !== fromChapterId && chapter.id !== toChapterId) return chapter;
        const items = chapter.items.filter((_, index) =>
          chapter.id !== fromChapterId || index !== row.sourceIndex,
        );
        if (chapter.id === toChapterId) items.push(moved);
        const next = reconcileChannelTransitions({ ...chapter, items }, items);
        dropped += (chapter.channelTransitions?.length ?? 0) - (next.channelTransitions?.length ?? 0);
        return next;
      });
      return { ...program, chapters };
    });
    if (saved && dropped > 0) toast.warning(`已丢弃 ${dropped} 个自定义通道过渡`);
  }, [updateProgramMetadata]);

  const selectChannelEntry = useCallback((chapterId: string, channelIndex: number, entryId: string) => {
    const chapter = programRef.current.chapters.find((candidate) => candidate.id === chapterId);
    if (!chapter?.items.some((item) => item.channelIndex === channelIndex &&
      item.entryId === entryId)) return;
    setChapterCursors((current) => current[chapterId]?.[channelIndex] === entryId ? current : ({
      ...current, [chapterId]: { ...current[chapterId], [channelIndex]: entryId },
    }));
  }, []);

  const addChapter = useCallback(() => {
    mutateProgram((current) => {
      const id = `ch-${Date.now().toString(36)}`;
      return {
        ...current,
        chapters: [...current.chapters, { id, name: `新建章节-${current.chapters.length + 1}`, items: [] }],
      };
    });
  }, [mutateProgram]);

  const removeChapter = useCallback(
    (chapterId: string) => {
      mutateProgram((current) => ({
        ...current,
        chapters: current.chapters.filter((chapter) => chapter.id !== chapterId),
      }));
    },
    [mutateProgram],
  );

  const renameChapter = useCallback(
    (chapterId: string, name: string) => {
      const nextName = name.trim();
      if (!nextName || !programRef.current.chapters.some((chapter) => chapter.id === chapterId)) {
        return false;
      }
      return updateProgramMetadata(programRef.current.id, (current) => {
        const target = current.chapters.find((chapter) => chapter.id === chapterId);
        if (!target || target.name === nextName) return current;
        return {
          ...current,
          chapters: current.chapters.map((chapter) =>
            chapter === target ? { ...chapter, name: nextName } : chapter
          ),
        };
      });
    },
    [updateProgramMetadata],
  );

  const addSequence = useCallback(
    (chapterId: string) => {
      if (hydratingRef.current) return;
      if (!currentProject?.document) return;
      const current = programRef.current;
      let id: number;
      try {
        [id] = allocateSequenceIdsInProject(currentProject.document.motion.actionSequences, 1);
      } catch (error) {
        setLastPersistError(error instanceof Error ? error.message : "动作序列 id 已满（1~65535）");
        return;
      }
      const name = nextNewSequenceName(
        currentProject.document.motion.actionSequences.map((sequence) => sequence.name),
      );
      let found = false;
      const nextProgram: Program = {
        ...current,
        chapters: current.chapters.map((chapter) => {
          if (chapter.id !== chapterId) return chapter;
          found = true;
          return {
            ...chapter,
            items: [
              ...chapter.items,
              { kind: "sequence", entryId: createProgramEntryId(), channelIndex: 0, sequence: { id, name, durationMs: 5000 } },
            ],
          };
        }),
      };
      if (!found) return;
      const createdSequence: ActionSequenceConfig = {
        id,
        name,
        trajectoryMode: false,
        loop: false,
        blocks: [],
        segments: [],
      };
      const result = updateCurrentDocument(
        (doc) => {
          const motion = programToMotion(nextProgram, doc.motion);
          return {
            ...doc,
            motion: {
              ...motion,
              actionSequences: [...motion.actionSequences, createdSequence],
            },
          };
        },
        "program",
      );
      if (!result.ok) {
        setLastPersistError(result.reason);
        return;
      }
      setLastPersistError(null);
      programRef.current = nextProgram;
      setProgram(nextProgram);
    },
    [currentProject?.document, updateCurrentDocument],
  );

  const addCapturedPoseSequence = useCallback(
    (args: {
      objectIds: readonly number[];
      poseForObject: (objectId: number) => ModelPose | null;
    }) => {
      if (hydratingRef.current) return;
      if (!currentProject?.document) return;
      const current = programRef.current;
      const requestedId = currentChapterIdRef.current;
      const chapterId = current.chapters.some((chapter) => chapter.id === requestedId)
        ? requestedId
        : current.chapters[0]?.id;
      if (!chapterId) return;
      let id: number;
      try {
        [id] = allocateSequenceIdsInProject(currentProject.document.motion.actionSequences, 1);
      } catch (error) {
        setLastPersistError(error instanceof Error ? error.message : "动作序列 id 已满（1~65535）");
        return;
      }
      const createdSequence = buildCapturedPoseSequence({
        id,
        name: nextNewSequenceName(
          currentProject.document.motion.actionSequences.map((sequence) => sequence.name),
        ),
        objectIds: args.objectIds,
        poseForObject: args.poseForObject,
      });
      if (!createdSequence) return;
      let found = false;
      const nextProgram: Program = {
        ...current,
        chapters: current.chapters.map((chapter) => {
          if (chapter.id !== chapterId) return chapter;
          found = true;
          return {
            ...chapter,
            items: [
              ...chapter.items,
              {
                kind: "sequence",
                entryId: createProgramEntryId(),
                channelIndex: 0,
                sequence: {
                  id: createdSequence.id,
                  name: createdSequence.name,
                  durationMs: 0,
                },
              },
            ],
          };
        }),
      };
      if (!found) return;
      const result = updateCurrentDocument(
        (doc) => {
          const motion = programToMotion(nextProgram, doc.motion);
          return {
            ...doc,
            motion: {
              ...motion,
              actionSequences: [...motion.actionSequences, createdSequence],
            },
          };
        },
        "program",
      );
      if (!result.ok) {
        setLastPersistError(result.reason);
        return;
      }
      setLastPersistError(null);
      programRef.current = nextProgram;
      setProgram(nextProgram);
    },
    [currentProject?.document, updateCurrentDocument],
  );

  const removeItem = useCallback(
    (chapterId: string, index: number) => {
      mutateProgram((current) => ({
        ...current,
        chapters: current.chapters.map((chapter) => {
          if (chapter.id !== chapterId) return chapter;
          const items = chapter.items.slice();
          items.splice(index, 1);
          return reconcileChannelTransitions({ ...chapter, items }, items);
        }),
      }));
    },
    [mutateProgram],
  );

  const setItemRunOptions = useCallback(
    (chapterId: string, index: number, runOptions: ProgramItemRunOptions | undefined, expectedEntryId?: string) => {
      updateProgramMetadata(programRef.current.id, (current, motion) => {
        const chapter = current.chapters.find((candidate) => candidate.id === chapterId);
        if (!chapter) return current;
        const row = resolveProgramChapterItems(motion, chapter.items)[index];
        if (!row) return current;
        if (expectedEntryId !== undefined && chapter.items[row.sourceIndex]!.entryId !== expectedEntryId) return current;
        const items = chapter.items.map((item, at) => {
          if (at !== row.sourceIndex) return item;
          const { runOptions: _previous, ...rest } = item;
          return runOptions ? { ...rest, runOptions } : rest;
        });
        return {
          ...current,
          chapters: current.chapters.map((candidate) => candidate === chapter ? { ...chapter, items } : candidate),
        };
      }, "control.run");
    },
    [updateProgramMetadata],
  );

  const value = useMemo(
    (): ProgramContextValue => ({
      program,
      currentChapterId,
      pageItems,
      setProgramItemNote,
      setCurrentChapter,
      selectChannelEntry,
      moveItemToChannel,
      addChapter,
      removeChapter,
      renameChapter,
      addSequence,
      addCapturedPoseSequence,
      removeItem,
      setItemRunOptions,
      isProgramEmpty,
      lastPersistError,
    }),
    [
      program,
      isProgramEmpty,
      currentChapterId,
      pageItems,
      setProgramItemNote,
      setCurrentChapter,
      selectChannelEntry,
      moveItemToChannel,
      addChapter,
      removeChapter,
      renameChapter,
      addSequence,
      addCapturedPoseSequence,
      removeItem,
      setItemRunOptions,
      lastPersistError,
    ]
  );

  return <ProgramContext.Provider value={value}>{children}</ProgramContext.Provider>;
};
