import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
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
import { legacyProgramToMotion } from "@/app/project/motion-persist";
import { useProject } from "@/app/project/use-project";
import { motionProgramToLegacyProgram, resolveProgramChapterItems } from "../components/program-panel/resolve-program-motion";
import { isControlProgramEmpty, programPageCount, sliceProgramPage } from "../components/program-panel/program-utils";
import {
  PROGRAM_SLOTS_PER_PAGE,
  type ChapterItem,
  type Program,
} from "../components/program-panel/program-data";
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
  return motionProgramToLegacyProgram(document.motion) ?? buildEmptyProgram(document);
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
  const [currentPageIndex, setCurrentPageIndex] = useState(0);
  const [lastPersistError, setLastPersistError] = useState<string | null>(null);

  const programRef = useRef(program);
  programRef.current = program;
  const currentChapterIdRef = useRef(currentChapterId);
  currentChapterIdRef.current = currentChapterId;
  const currentPageIndexRef = useRef(currentPageIndex);
  currentPageIndexRef.current = currentPageIndex;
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
        setCurrentPageIndex(0);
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
    const chapter =
      nextProgram.chapters.find((item) => item.id === nextChapterId) ??
      nextProgram.chapters[0];
    const total = programPageCount(chapter?.items ?? []);
    const nextPage = projectChanged
      ? 0
      : Math.min(currentPageIndexRef.current, total - 1);

    hydratingRef.current = true;
    programRef.current = nextProgram;
    setProgram(nextProgram);
    setCurrentChapterId(nextChapterId);
    setCurrentPageIndex(nextPage);
    hydratedProjectIdRef.current = currentProject.id;
    hydratedMotionRef.current = document.motion;
    hydratingRef.current = false;
  }, [currentProject?.id, currentProject?.document, documentRevision]);

  const currentChapter = useMemo(
    () => program.chapters.find((chapter) => chapter.id === currentChapterId) ?? program.chapters[0],
    [program.chapters, currentChapterId]
  );

  const totalPages = useMemo(() => programPageCount(currentChapter?.items ?? []), [currentChapter]);

  const pageItems = useMemo(
    () => ({
      chapterId: currentChapter?.id ?? "",
      startIndex: currentPageIndex * PROGRAM_SLOTS_PER_PAGE,
      sequences: sliceProgramPage(currentChapter?.items ?? [], currentPageIndex),
    }),
    [currentChapter, currentPageIndex]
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
          motion: legacyProgramToMotion(nextProgram, doc.motion),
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
    (programId: string, update: (program: ProgramConfig, motion: ProjectMotion) => ProgramConfig): boolean => {
      if (!can("program.edit") || hydratingRef.current || programId !== programRef.current.id) {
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
      const projection = nextMotion && motionProgramToLegacyProgram(nextMotion, programId);
      if (projection) {
        programRef.current = projection;
        setProgram(projection);
      }
      return true;
    },
    [can, updateCurrentDocument],
  );

  const setProgramItemNote = useCallback(
    (programId: string, chapterId: string, index: number, refId: number, text: string) => {
      const note = text.trim() || undefined;
      return updateProgramMetadata(programId, (program, motion) => {
        const chapter = program.chapters.find((candidate) => candidate.id === chapterId);
        if (!chapter) throw new Error("未找到章节");
        const row = resolveProgramChapterItems(motion, chapter.items)[index];
        if (!row || row.sequence.id !== refId) throw new Error("动作条目已变更");
        const item = chapter.items[row.sourceIndex]!;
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
    setCurrentPageIndex(0);
  }, []);

  const nextPage = useCallback(() => {
    setCurrentPageIndex((current) => Math.min(totalPages - 1, current + 1));
  }, [totalPages]);

  const prevPage = useCallback(() => {
    setCurrentPageIndex((current) => Math.max(0, current - 1));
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

  const reorderItemInChapter = useCallback(
    (chapterId: string, fromIndex: number, toIndex: number) => {
      mutateProgram((current) => ({
        ...current,
        chapters: current.chapters.map((chapter) => {
          if (chapter.id !== chapterId) return chapter;
          const items = chapter.items.slice();
          const [removed] = items.splice(fromIndex, 1);
          items.splice(toIndex, 0, removed);
          return { ...chapter, items };
        }),
      }));
    },
    [mutateProgram],
  );

  const moveItemAcrossChapter = useCallback(
    (fromChapterId: string, fromIndex: number, toChapterId: string, toIndex: number) => {
      mutateProgram((current) => {
        const fromChapter = current.chapters.find((chapter) => chapter.id === fromChapterId);
        if (!fromChapter) return current;
        const item = fromChapter.items[fromIndex];
        if (!item) return current;
        return {
          ...current,
          chapters: current.chapters.map((chapter) => {
            if (chapter.id === fromChapterId && chapter.id === toChapterId) {
              const items = chapter.items.slice();
              items.splice(fromIndex, 1);
              items.splice(toIndex, 0, item);
              return { ...chapter, items };
            }
            if (chapter.id === fromChapterId) {
              const items = chapter.items.slice();
              items.splice(fromIndex, 1);
              return { ...chapter, items };
            }
            if (chapter.id === toChapterId) {
              const items = chapter.items.slice();
              items.splice(toIndex, 0, item);
              return { ...chapter, items };
            }
            return chapter;
          }),
        };
      });
    },
    [mutateProgram],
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
              { kind: "sequence", sequence: { id, name, durationMs: 5000 } },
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
          const motion = legacyProgramToMotion(nextProgram, doc.motion);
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
          const motion = legacyProgramToMotion(nextProgram, doc.motion);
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
          return { ...chapter, items };
        }),
      }));
    },
    [mutateProgram],
  );

  const setItemRunOptions = useCallback(
    (chapterId: string, index: number, runOptions: ProgramItemRunOptions | undefined) => {
      mutateProgram((current) => {
        const item = current.chapters.find((chapter) => chapter.id === chapterId)?.items[index];
        if (!item) return current;
        const { runOptions: _previous, ...rest } = item;
        const nextItem: ChapterItem = runOptions ? { ...rest, runOptions } : rest;
        return {
          ...current,
          chapters: current.chapters.map((chapter) => {
            if (chapter.id !== chapterId) return chapter;
            const items = chapter.items.slice();
            items[index] = nextItem;
            return { ...chapter, items };
          }),
        };
      });
    },
    [mutateProgram],
  );

  const value = useMemo(
    (): ProgramContextValue => ({
      program,
      currentChapterId,
      currentPageIndex,
      totalPages,
      pageItems,
      setProgramItemNote,
      setCurrentChapter,
      nextPage,
      prevPage,
      addChapter,
      removeChapter,
      renameChapter,
      reorderItemInChapter,
      moveItemAcrossChapter,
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
      currentPageIndex,
      totalPages,
      pageItems,
      setProgramItemNote,
      setCurrentChapter,
      nextPage,
      prevPage,
      addChapter,
      removeChapter,
      renameChapter,
      reorderItemInChapter,
      moveItemAcrossChapter,
      addSequence,
      addCapturedPoseSequence,
      removeItem,
      setItemRunOptions,
      lastPersistError,
    ]
  );

  return <ProgramContext.Provider value={value}>{children}</ProgramContext.Provider>;
};
