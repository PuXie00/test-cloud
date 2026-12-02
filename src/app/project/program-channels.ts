import type { ProgramChapterConfig } from "./project-document-types";

export const PROGRAM_CHANNEL_COUNT = 12;

export type ProgramEntryPlacement = {
  channelIndex?: number;
  entryId?: string;
};

/** Old chapters assigned the Nth item on each page to the Nth fader. */
export const programChannelIndex = (item: ProgramEntryPlacement, index: number): number =>
  item.channelIndex ?? (index % PROGRAM_CHANNEL_COUNT);

/** Use the original position, including repeated references to the same sequence. */
export const programEntryId = (item: ProgramEntryPlacement, chapterId: string, index: number): string =>
  item.entryId ?? `legacy:${chapterId}:${index}`;

export const createProgramEntryId = (): string => crypto.randomUUID();

export const programEntryPlacement = (
  item: ProgramEntryPlacement,
  chapterId: string,
  index: number,
): Required<ProgramEntryPlacement> => ({
  entryId: programEntryId(item, chapterId, index),
  channelIndex: programChannelIndex(item, index),
});

/** Freeze legacy positions before any entry is removed or moved. */
export const normalizeProgramChapter = (chapter: ProgramChapterConfig): ProgramChapterConfig => {
  if (chapter.items.every((item) => item.entryId !== undefined && item.channelIndex !== undefined)) {
    return chapter;
  }
  return {
    ...chapter,
    items: chapter.items.map((item, index) => ({
      ...item,
      ...programEntryPlacement(item, chapter.id, index),
    })),
  };
};

export const checkProgramChannelFields = (
  chapterId: string,
  notes: unknown,
  items: readonly unknown[],
  report: (field: string, message: string) => void,
): void => {
  if (notes !== undefined) {
    if (!Array.isArray(notes) || notes.length > PROGRAM_CHANNEL_COUNT) {
      report("channelNotes", `expected up to ${PROGRAM_CHANNEL_COUNT} channel notes`);
    } else {
      for (let index = 0; index < notes.length; index += 1) {
        if (typeof notes[index] !== "string") report(`channelNotes[${index}]`, "expected a string");
      }
    }
  }
  const ids = new Set<string>();
  items.forEach((value, index) => {
    if (!value || typeof value !== "object") return;
    const { channelIndex, entryId } = value as Record<string, unknown>;
    if (channelIndex !== undefined && (
      typeof channelIndex !== "number" || !Number.isInteger(channelIndex) ||
      channelIndex < 0 || channelIndex >= PROGRAM_CHANNEL_COUNT
    )) {
      report(`items[${index}].channelIndex`, `expected an integer between 0 and ${PROGRAM_CHANNEL_COUNT - 1}`);
    }
    if (entryId !== undefined && (typeof entryId !== "string" || !entryId.trim())) {
      report(`items[${index}].entryId`, "expected a non-empty string");
      return;
    }
    const id = programEntryId({ entryId }, chapterId, index);
    if (ids.has(id)) report(`items[${index}].entryId`, "duplicate entry ID in chapter");
    ids.add(id);
  });
};
