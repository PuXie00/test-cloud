import type { ExecCard } from "../../hooks/use-exec-cards";
import type { FaderSlotState } from "../../hooks/use-executor-slots";

export function resolveChannelCardOwners(
  cards: readonly ExecCard[],
  visible: readonly FaderSlotState[],
  slotForProgramItem: (key: string) => FaderSlotState | undefined,
) {
  return cards.map((card) => {
    const source = card.source;
    const slot = source.kind === "fader"
      ? visible.find((entry) => entry.itemKey === source.itemKey) ?? slotForProgramItem(source.itemKey)
      : undefined;
    return { card, slot: slot?.sequence && slot.sequence.id === card.sequenceId ? slot : undefined };
  });
}
