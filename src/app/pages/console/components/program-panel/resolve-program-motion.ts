import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import {
  isSequenceProgramItemRef,
  type ActionSequenceConfig,
  type ProgramItemRef,
  type ProgramItemRunOptions,
  type ProjectMotion,
} from "@/app/project/project-document-types";
import type { Chapter, ChapterItem, Program } from "./program-data";
import { programEntryPlacement, type ProgramEntryPlacement } from "@/app/project/program-channels";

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
        ...(item.entryId !== undefined ? { entryId: item.entryId } : {}),
        ...(item.channelIndex !== undefined ? { channelIndex: item.channelIndex } : {}),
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

const resolvedToChapterItems = (resolved: ResolvedChapterItem[], chapterId: string): ChapterItem[] =>
  resolved.map((item) => ({
    kind: "sequence",
    ...programEntryPlacement(item, chapterId, item.sourceIndex),
    ...(item.note !== undefined ? { note: item.note } : {}),
    sequence: {
      id: item.sequence.id,
      name: item.sequence.name,
      ...(item.sequence.note ? { note: item.sequence.note } : {}),
      durationMs: sequenceDisplayDurationMs(item.sequence),
      trajectoryMode: item.sequence.trajectoryMode,
      ...(item.sequence.loop ? { loop: true } : {}),
    },
    ...(item.runOptions ? { runOptions: item.runOptions } : {}),
  }));

/** 将 document.motion 中首个（或指定）节目转为嵌入式 Program */
export const motionProgramToLegacyProgram = (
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
    items: resolvedToChapterItems(resolveProgramChapterItems(motion, chapter.items), chapter.id),
  }));

  return {
    id: program.id,
    name: program.name,
    note: program.note,
    chapters,
  };
};
