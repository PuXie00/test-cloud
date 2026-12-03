export const PROGRAM_CHANNEL_COUNT = 12;

export type ProgramEntryPlacement = {
  channelIndex: number;
  entryId: string;
};

export const createProgramEntryId = (): string => crypto.randomUUID();

export const isProgramChannelIndex = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value < PROGRAM_CHANNEL_COUNT;

export const isProgramEntryId = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

export const checkProgramChannelFields = (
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
    if (!isProgramChannelIndex(channelIndex)) {
      report(`items[${index}].channelIndex`, `expected an integer between 0 and ${PROGRAM_CHANNEL_COUNT - 1}`);
    }
    if (!isProgramEntryId(entryId)) {
      report(`items[${index}].entryId`, "expected a non-empty string");
      return;
    }
    if (ids.has(entryId)) report(`items[${index}].entryId`, "duplicate entry ID in chapter");
    ids.add(entryId);
  });
};
