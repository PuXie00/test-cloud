import { panel } from "@/app/panel/panel-events";

export type SelectionMode = "replace" | "toggle" | "range";

type ModifierKeys = {
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
};

export const hasAdditiveSelectionModifier = (event: ModifierKeys): boolean =>
  Boolean(event.ctrlKey || event.metaKey || panel.isSelectHeld());

/** Shift range selection takes precedence over additive selection. */
export const resolveSelectionMode = (event: ModifierKeys): SelectionMode => {
  if (event.shiftKey) return "range";
  if (hasAdditiveSelectionModifier(event)) return "toggle";
  return "replace";
};

export const toggleSelectionId = (ids: readonly number[], id: number): number[] =>
  ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id];

/** Inclusive slice between anchor and target in orderedIds; missing anchor → [target]. */
export const idsInRange = (
  orderedIds: readonly number[],
  anchorId: number | null | undefined,
  targetId: number,
): number[] => {
  if (!anchorId) return [targetId];
  const anchorIndex = orderedIds.indexOf(anchorId);
  const targetIndex = orderedIds.indexOf(targetId);
  if (anchorIndex < 0 || targetIndex < 0) return [targetId];
  const start = Math.min(anchorIndex, targetIndex);
  const end = Math.max(anchorIndex, targetIndex);
  return orderedIds.slice(start, end + 1);
};
