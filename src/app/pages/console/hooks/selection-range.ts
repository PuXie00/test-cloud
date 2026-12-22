import { panel } from "@/app/panel/panel-events";

export type SelectionMode = "replace" | "toggle" | "range";

type ModifierKeys = {
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
};

export const hasAdditiveSelectionModifier = (event: ModifierKeys): boolean =>
  Boolean(event.ctrlKey || event.metaKey || panel.isSelectHeld());

/**
 * 有先后顺序的列表：Shift 或面板「选择」键连选，优先于 Ctrl / ⌘ 逐个增减。
 * 3D 视图和时间轴没有连选，「选择」键在那里仍按 hasAdditiveSelectionModifier 逐个增减。
 */
export const resolveSelectionMode = (event: ModifierKeys): SelectionMode => {
  if (event.shiftKey || panel.isSelectHeld()) return "range";
  if (event.ctrlKey || event.metaKey) return "toggle";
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
