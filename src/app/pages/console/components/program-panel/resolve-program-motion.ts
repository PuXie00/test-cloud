import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import { isSingleFrame, singleFrameTargets } from "@/app/project/action-sequence/single-frame";
import { hasStaggeredRefs } from "@/app/project/action-sequence/single-frame-references";
import {
  isSequenceProgramItemRef,
  type ActionSequenceConfig,
  type ProgramItemRef,
  type ProgramItemRunOptions,
  type ProjectMotion,
} from "@/app/project/project-document-types";
import type { ActionSequence, Chapter, ChapterItem, Program } from "./program-data";
import type { ProgramEntryPlacement } from "@/app/project/program-channels";

export type ResolvedChapterItem = ProgramEntryPlacement & {
  kind: "sequence";
  sourceIndex: number;
  sequence: ActionSequenceConfig;
  note?: string;
  runOptions?: ProgramItemRunOptions;
};

export const resolveProgramChapterItems = (
  motion: ProjectMotion,
  items: ProgramItemRef[],
): ResolvedChapterItem[] => {
  const seqById = new Map(motion.actionSequences.map((s) => [s.id, s]));
  return items.flatMap((item, sourceIndex): ResolvedChapterItem[] => {
    if (!isSequenceProgramItemRef(item)) return [];
    const sequence = seqById.get(item.refId);
    if (!sequence) return [];
    return [
      {
        kind: "sequence" as const,
        sourceIndex,
        sequence,
        entryId: item.entryId,
        channelIndex: item.channelIndex,
        ...(item.note !== undefined ? { note: item.note } : {}),
        ...(item.runOptions ? { runOptions: item.runOptions } : {}),
      },
    ];
  });
};

const sequenceDisplayDurationMs = (sequence: ActionSequenceConfig): number => {
  try {
    return resolveActionSequence(sequence).totalMs;
  } catch {
    return 0;
  }
};

const singleFrameInfo = (sequence: ActionSequenceConfig): Pick<ActionSequence, "singleFrame" | "departures"> => {
  if (!isSingleFrame(sequence)) return {};
  try {
    return {
      singleFrame: true,
      departures: singleFrameTargets(sequence).map(({ objectId, departMs }) => ({ objectId, departMs })),
    };
  } catch {
    // 预设参数有误，条目另显示待修复
    return { singleFrame: true };
  }
};

const resolvedToChapterItems = (resolved: ResolvedChapterItem[]): ChapterItem[] =>
  resolved.map((item) => ({
    kind: "sequence",
    entryId: item.entryId,
    channelIndex: item.channelIndex,
    ...(item.note !== undefined ? { note: item.note } : {}),
    sequence: {
      id: item.sequence.id,
      name: item.sequence.name,
      ...(item.sequence.note ? { note: item.sequence.note } : {}),
      durationMs: sequenceDisplayDurationMs(item.sequence),
      ...(hasStaggeredRefs(item.sequence) ? { staggeredRefs: true } : {}),
      trajectoryMode: item.sequence.trajectoryMode,
      ...(item.sequence.loop && !isSingleFrame(item.sequence) ? { loop: true } : {}),
      ...singleFrameInfo(item.sequence),
    },
    ...(item.runOptions ? { runOptions: item.runOptions } : {}),
  }));

/** 将 document.motion 中首个（或指定）节目转为嵌入式 Program */
export const motionProgramToProgram = (
  motion: ProjectMotion,
  programId?: string,
): Program | null => {
  const program = programId
    ? motion.programs.find((p) => p.id === programId)
    : motion.programs[0];
  if (!program) return null;

  const chapters: Chapter[] = program.chapters.map((chapter) => ({
    id: chapter.id,
    name: chapter.name,
    note: chapter.note,
    ...(chapter.channelNotes ? { channelNotes: [...chapter.channelNotes] } : {}),
    ...(chapter.channelTransitions ? { channelTransitions: structuredClone(chapter.channelTransitions) } : {}),
    items: resolvedToChapterItems(resolveProgramChapterItems(motion, chapter.items)),
  }));

  return {
    id: program.id,
    name: program.name,
    note: program.note,
    chapters,
  };
};
