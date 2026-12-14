import type { AxisMotionProfiles } from "./action-sequence/types";

export const PROGRAM_CHANNEL_COUNT = 12;

/** 仅保存手动编辑的区间。两端是本章的编排条目，同一序列可重复出现。 */
export type ChannelTransitionConfig = {
  channelIndex: number;
  fromEntryId: string;
  toEntryId: string;
  durationMs: number;
  profilesByObject: Record<number, AxisMotionProfiles>;
};

export type ProgramEntryPlacement = {
  channelIndex: number;
  entryId: string;
};

export const createProgramEntryId = (): string => crypto.randomUUID();

export const isProgramChannelIndex = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value < PROGRAM_CHANNEL_COUNT;

export const isProgramEntryId = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

/** 章节条目按通道交错存放，只有同一通道中相邻且方向不变的两项才能沿用过渡。 */
export const channelTransitionMatcher = (items: readonly unknown[]) => {
  const lastByChannel = new Map<number, string>();
  const successors = new Map<string, ProgramEntryPlacement>();
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const { channelIndex, entryId } = item as Partial<ProgramEntryPlacement>;
    if (!isProgramChannelIndex(channelIndex) || !isProgramEntryId(entryId)) continue;
    const previous = lastByChannel.get(channelIndex);
    if (previous !== undefined) successors.set(previous, { channelIndex, entryId });
    lastByChannel.set(channelIndex, entryId);
  }
  return (channelIndex: number, fromEntryId: string, toEntryId: string) => {
    const next = successors.get(fromEntryId);
    return next?.channelIndex === channelIndex && next.entryId === toEntryId;
  };
};

export const reconcileChannelTransitions = <T extends { channelTransitions?: ChannelTransitionConfig[] }>(
  chapter: T,
  items: readonly ProgramEntryPlacement[],
  deletedObjects?: ReadonlySet<number>,
): T => {
  const transitions = chapter.channelTransitions;
  if (!transitions) return chapter;
  const matches = channelTransitionMatcher(items);
  const kept: ChannelTransitionConfig[] = [];
  for (const transition of transitions) {
    if (!matches(transition.channelIndex, transition.fromEntryId, transition.toEntryId)) continue;
    const profiles = transition.profilesByObject;
    if (deletedObjects && Object.keys(profiles).some((key) => deletedObjects.has(Number(key)))) {
      const remaining = { ...profiles };
      for (const id of deletedObjects) delete remaining[id];
      if (Object.keys(remaining).length) kept.push({ ...transition, profilesByObject: remaining });
    } else {
      kept.push(transition);
    }
  }
  if (kept.length && kept.length === transitions.length && kept.every((item, i) => item === transitions[i])) {
    return chapter;
  }
  const next = { ...chapter };
  if (kept.length) next.channelTransitions = kept;
  else delete next.channelTransitions;
  return next;
};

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
