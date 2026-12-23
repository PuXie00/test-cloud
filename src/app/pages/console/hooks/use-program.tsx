import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { usePermissions } from "@/app/auth/permissions";
import { nextNewSequenceName, normalizeSequenceName, sequenceNameError } from "@/app/project/action-sequence/sequence-name";
import { allocateSequenceIdsInProject } from "@/app/project/action-sequence/sequence-id";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import { buildCapturedPoseSequence, type CapturedPoseRequest } from "@/app/project/capture-pose-sequence";
import type {
  ProgramConfig,
  ProgramItemRef,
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
import {
  ProgramContext,
  type CapturedPosePlacement,
  type CapturedPoseResult,
  type ProgramContextValue,
} from "./program-context";

export type { PageItems } from "./program-context";
export { useProgram } from "./program-context";

type ProgramProviderProps = { children: ReactNode };

const newChapter = (ordinal: number): Program["chapters"][number] => ({
  id: `ch-${Date.now().toString(36)}`,
  name: `新建章节-${ordinal}`,
  items: [],
});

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

  /** 按条目身份改一章的条目。断开的自定义过渡随之丢弃并提示；update 返回 null 表示不用改 */
  const updateChapterItems = useCallback((
    chapterId: string, update: (items: ProgramItemRef[], motion: ProjectMotion) => ProgramItemRef[] | null,
  ): boolean => {
    let changed = false;
    let dropped = 0;
    const saved = updateProgramMetadata(programRef.current.id, (program, motion) => {
      changed = false;
      const chapter = program.chapters.find((candidate) => candidate.id === chapterId);
      const items = chapter && update(chapter.items, motion);
      if (!chapter || !items) return program;
      changed = true;
      const next = reconcileChannelTransitions({ ...chapter, items }, items);
      dropped = (chapter.channelTransitions?.length ?? 0) - (next.channelTransitions?.length ?? 0);
      return { ...program, chapters: program.chapters.map((candidate) => candidate === chapter ? next : candidate) };
    });
    if (saved && dropped > 0) toast.warning(`已丢弃 ${dropped} 个自定义通道过渡`);
    return saved && changed;
  }, [updateProgramMetadata]);

  const moveItemInChannel = useCallback((chapterId: string, entryId: string, direction: -1 | 1) =>
    updateChapterItems(chapterId, (items, motion) => {
      const moved = items.find((item) => item.entryId === entryId);
      if (!moved) return null;
      // 控制页不显示序列已丢失的条目，相邻按看得见的算
      const known = new Set(motion.actionSequences.map((sequence) => sequence.id));
      const queue = items.filter((item) => item.channelIndex === moved.channelIndex && known.has(item.refId));
      const neighbor = queue[queue.indexOf(moved) + direction];
      if (!neighbor) return null;
      const at = items.indexOf(neighbor);
      const next = items.filter((item) => item !== moved);
      next.splice(at, 0, moved);
      return next;
    }), [updateChapterItems]);

  const removeItem = useCallback((chapterId: string, entryId: string) =>
    updateChapterItems(chapterId, (items) =>
      items.some((item) => item.entryId === entryId) ? items.filter((item) => item.entryId !== entryId) : null,
    ), [updateChapterItems]);

  const selectChannelEntry = useCallback((chapterId: string, channelIndex: number, entryId: string) => {
    const chapter = programRef.current.chapters.find((candidate) => candidate.id === chapterId);
    if (!chapter?.items.some((item) => item.channelIndex === channelIndex &&
      item.entryId === entryId)) return;
    setChapterCursors((current) => current[chapterId]?.[channelIndex] === entryId ? current : ({
      ...current, [chapterId]: { ...current[chapterId], [channelIndex]: entryId },
    }));
  }, []);

  const addChapter = useCallback(() => {
    mutateProgram((current) => ({
      ...current,
      chapters: [...current.chapters, newChapter(current.chapters.length + 1)],
    }));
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
    (args: CapturedPoseRequest, placement: CapturedPosePlacement = {}): CapturedPoseResult => {
      const failed = (reason: string): CapturedPoseResult => ({ saved: false, reason });
      if (hydratingRef.current || !currentProject?.document) return failed("工程还没加载好，稍后再试");
      let current = programRef.current;
      if (placement.createFirstChapter) {
        if (!can("program.edit")) return failed("新建章节需要节目编排权限");
        if (current.chapters.length || placement.chapterId !== undefined) return failed("节目已有章节，请重新选择保存位置");
        // 仅构建待保存的数据，验证通过后再和序列一起写入工程。
        current = { ...current, chapters: [newChapter(1)] };
      }
      const target = placement.chapterId !== undefined
        ? current.chapters.find((chapter) => chapter.id === placement.chapterId)
        : current.chapters.find((chapter) => chapter.id === currentChapterIdRef.current) ?? current.chapters[0];
      if (!target) return failed(placement.chapterId !== undefined ? "所选章节已不存在" : "没有章节可存");
      const channelIndex = placement.channelIndex ?? 0;
      const names = currentProject.document.motion.actionSequences.map((sequence) => sequence.name);
      const nameError = placement.name === undefined ? null : sequenceNameError(placement.name, names);
      if (nameError) return failed(nameError);
      let id: number;
      try {
        [id] = allocateSequenceIdsInProject(currentProject.document.motion.actionSequences, 1);
      } catch (error) {
        const reason = error instanceof Error ? error.message : "动作序列 id 已满（1~65535）";
        setLastPersistError(reason);
        return failed(reason);
      }
      const createdSequence = buildCapturedPoseSequence({
        id,
        name: placement.name === undefined ? nextNewSequenceName(names) : normalizeSequenceName(placement.name),
        objectIds: args.objectIds,
        poseForObject: args.poseForObject,
      });
      if (!createdSequence) return failed("所选物体没有位置数据");
      const items = target.items.slice();
      const before = items.findIndex((item) => item.entryId === placement.beforeEntryId);
      items.splice(before < 0 ? items.length : before, 0, {
        kind: "sequence",
        entryId: createProgramEntryId(),
        channelIndex,
        sequence: { id: createdSequence.id, name: createdSequence.name, durationMs: 0 },
      });
      const nextChapter = reconcileChannelTransitions({ ...target, items }, items);
      const dropped = (target.channelTransitions?.length ?? 0) - (nextChapter.channelTransitions?.length ?? 0);
      const nextProgram: Program = {
        ...current,
        chapters: current.chapters.map((chapter) => chapter === target ? nextChapter : chapter),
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
        return failed(result.reason);
      }
      setLastPersistError(null);
      programRef.current = nextProgram;
      setProgram(nextProgram);
      if (placement.createFirstChapter) setCurrentChapterId(target.id);
      if (dropped > 0) toast.warning(`已丢弃 ${dropped} 个自定义通道过渡`);
      return { saved: true, sequenceId: createdSequence.id, name: createdSequence.name, chapterName: target.name, channelIndex };
    },
    [can, currentProject?.document, updateCurrentDocument],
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
      moveItemInChannel,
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
      moveItemInChannel,
      setItemRunOptions,
      lastPersistError,
    ]
  );

  return <ProgramContext.Provider value={value}>{children}</ProgramContext.Provider>;
};
