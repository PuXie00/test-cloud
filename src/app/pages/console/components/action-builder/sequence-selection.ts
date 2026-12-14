import type { ResolvedActionSequence, ResolvedMotionSegment } from "@/app/project/action-sequence/resolve-sequence";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import type {
  ActionSequenceConfig,
  TimelineBlock,
  TimelineMarker,
} from "@/app/project/action-sequence/types";
import { blockObjectIds } from "./timeline/timeline-snap";

/** 从运动区间点选进来：属性面板先显示运动区间 */
export type SelectionFocus = "segments";

/**
 * 轨道上点选块时物体选中怎么跟：replace 单击（所属物体没全选中时换成它们），
 * add Ctrl 点、框选（加进去）。曲线视图和程序里改的选中不带这个，物体不跟。
 */
export type ObjectFollow = "replace" | "add";

/** 多行区间共用一对引用块。点区间时记住具体的行，直接选块时仍选中所有行。 */
type ReferenceRow = { fromId: string; toId: string; objectId: number };

/** 时间轴选中的块。点运动区间同时选中它两端的块。 */
export type SequenceSelection =
  | { kind: "block"; blockId: string }
  | { kind: "multi-block"; blockIds: string[]; focus?: SelectionFocus; referenceRows?: ReferenceRow[] }
  /** 时间轴标记；和动作块的选中互不混用 */
  | { kind: "markers"; markerIds: string[] }
  | null;

export type SequenceSelectionLookup =
  | { kind: "block"; block: TimelineBlock }
  | {
      kind: "multi-block";
      blocks: TimelineBlock[];
      /** 两端都选中的运动区间 */
      segments: ResolvedMotionSegment[];
      focus?: SelectionFocus;
    }
  | { kind: "markers"; markers: TimelineMarker[] }
  | null;

/**
 * 轨道上点选块之后物体选中该是什么；不用变时返回 null。
 * 块所属的物体都已选中时不动（选好的一组物体不被拆散）；否则单击换成它们，Ctrl 点、框选加进去。
 * 只取消选中块、或块的选中清空时物体不变。
 */
export const followedObjectIds = (
  sequence: ActionSequenceConfig,
  selection: SequenceSelection,
  follow: ObjectFollow,
  currentObjectIds: readonly number[],
): number[] | null => {
  const ids = new Set(selectionBlockIds(selection));
  const rows = selection?.kind === "multi-block" ? selection.referenceRows : undefined;
  const owners = [
    ...new Set(sequence.blocks.filter((block) => ids.has(block.id)).flatMap((block) => {
      const picked = rows?.filter((row) => row.fromId === block.id || row.toId === block.id);
      return picked?.length ? picked.map((row) => row.objectId) : blockObjectIds(block);
    })),
  ];
  if (owners.length === 0 || owners.every((id) => currentObjectIds.includes(id))) return null;
  return follow === "add" ? [...new Set([...currentObjectIds, ...owners])] : owners;
};

export const findAuthoredBlock = (
  sequence: ActionSequenceConfig,
  blockId: string,
): TimelineBlock | undefined => sequence.blocks.find((block) => block.id === blockId);

export const findAuthoredBlocks = (
  sequence: ActionSequenceConfig,
  blockIds: readonly string[],
): TimelineBlock[] =>
  blockIds.flatMap((blockId) => {
    const block = findAuthoredBlock(sequence, blockId);
    return block === undefined ? [] : [block];
  });

export const selectionBlockIds = (selection: SequenceSelection): string[] => {
  if (selection === null || selection.kind === "markers") return [];
  if (selection.kind === "block") return [selection.blockId];
  return [...selection.blockIds];
};

/** 选中的全是位姿而且在同一时刻：那个时刻（游标跟着跳）；否则 null */
export const selectedPosesTimeMs = (
  sequence: Pick<ActionSequenceConfig, "blocks"> | null,
  selection: SequenceSelection,
): number | null => {
  if (!sequence) return null;
  const ids = new Set(selectionBlockIds(selection));
  if (ids.size === 0) return null;
  const blocks = sequence.blocks.filter((block) => ids.has(block.id));
  const first = blocks[0];
  if (first?.kind !== "pose") return null;
  return blocks.every((block) => block.kind === "pose" && block.atMs === first.atMs) ? first.atMs : null;
};

export const isBlockSelected = (selection: SequenceSelection, blockId: string): boolean => {
  if (selection === null || selection.kind === "markers") return false;
  if (selection.kind === "block") return selection.blockId === blockId;
  return selection.blockIds.includes(blockId);
};

export const selectionMarkerIds = (selection: SequenceSelection): string[] =>
  selection?.kind === "markers" ? [...selection.markerIds] : [];

export const selectionFromMarkerIds = (markerIds: readonly string[]): SequenceSelection => {
  const unique = [...new Set(markerIds)];
  return unique.length === 0 ? null : { kind: "markers", markerIds: unique };
};

/** Ctrl/⌘ 单击标记：加选或减选；从动作块的选中切过来时重新开始 */
export const toggleMarkerSelection = (
  selection: SequenceSelection,
  markerId: string,
): SequenceSelection => {
  const ids = selectionMarkerIds(selection);
  return selectionFromMarkerIds(
    ids.includes(markerId) ? ids.filter((id) => id !== markerId) : [...ids, markerId],
  );
};

export const selectionFromBlockIds = (
  blockIds: readonly string[],
  focus?: SelectionFocus,
  referenceRows?: ReferenceRow[],
): SequenceSelection => {
  const unique = [...new Set(blockIds)];
  if (unique.length === 0) return null;
  if (unique.length === 1) {
    const blockId = unique[0];
    return blockId === undefined ? null : { kind: "block", blockId };
  }
  const rows = referenceRows?.filter((row) => unique.includes(row.fromId) && unique.includes(row.toId));
  return {
    kind: "multi-block",
    blockIds: unique,
    ...(focus && { focus }),
    ...(rows?.length && { referenceRows: rows }),
  };
};

/** 运动区间两端所在的块：位姿块，或生成这个关键点的预设、引用块 */
export const segmentEndpointBlockIds = (
  resolved: Pick<ResolvedActionSequence, "poses">,
  segment: Pick<ResolvedMotionSegment, "fromRef" | "toRef">,
): string[] => {
  const blockOf = (ref: string) =>
    resolved.poses.find((point) => point.sourceRef === ref)?.sourceBlockId ?? null;
  const from = blockOf(segment.fromRef);
  const to = blockOf(segment.toRef);
  if (from === null || to === null) return [];
  return from === to ? [from] : [from, to];
};

/** 两端的块都选中了的可配置运动区间，引用之间按点选的行过滤。 */
export const selectedSegmentsOf = (
  resolved: Pick<ResolvedActionSequence, "poses" | "segments">,
  selection: SequenceSelection,
): ResolvedMotionSegment[] => {
  if (selection?.kind !== "multi-block") return [];
  const selected = new Set(selection.blockIds);
  const blockByRef = new Map(resolved.poses.map((point) => [point.sourceRef, point.sourceBlockId]));
  return resolved.segments.filter((segment) => {
    if (!segment.configurable) return false;
    const from = blockByRef.get(segment.fromRef);
    const to = blockByRef.get(segment.toRef);
    if (from == null || to == null || !selected.has(from) || !selected.has(to)) return false;
    const rows = selection.referenceRows?.filter((row) => row.fromId === from && row.toId === to);
    return !rows?.length || rows.some((row) => row.objectId === segment.objectId);
  });
};

const referenceRow = (
  resolved: Pick<ResolvedActionSequence, "poses">,
  segment: Pick<ResolvedMotionSegment, "fromRef" | "toRef">,
): ReferenceRow | null => {
  const from = resolved.poses.find((point) => point.sourceRef === segment.fromRef);
  const to = resolved.poses.find((point) => point.sourceRef === segment.toRef);
  if (from?.sourceKind !== "sequence-ref" || to?.sourceKind !== "sequence-ref" ||
    !from.sourceBlockId || !to.sourceBlockId || from.sourceBlockId === to.sourceBlockId) return null;
  return { fromId: from.sourceBlockId, toId: to.sourceBlockId, objectId: from.objectId };
};

/** 单击运动区间：只选中它两端的块 */
export const segmentSelection = (
  resolved: Pick<ResolvedActionSequence, "poses">,
  segment: Pick<ResolvedMotionSegment, "fromRef" | "toRef">,
): SequenceSelection => {
  const row = referenceRow(resolved, segment);
  return selectionFromBlockIds(segmentEndpointBlockIds(resolved, segment), "segments", row ? [row] : undefined);
};

/** Ctrl/⌘ 单击块：在选中里加上或去掉它 */
export const toggleBlockSelection = (
  selection: SequenceSelection,
  blockId: string,
): SequenceSelection => {
  const ids = selectionBlockIds(selection);
  return selectionFromBlockIds(
    ids.includes(blockId) ? ids.filter((id) => id !== blockId) : [...ids, blockId],
    undefined,
    selection?.kind === "multi-block" ? selection.referenceRows : undefined,
  );
};

/**
 * Ctrl/⌘ 单击运动区间：没选中就加上两端；选中了就去掉两端，
 * 但别的选中区间还要用的端点留着（两端都被别的区间用着时只能一起去掉）。
 */
export const toggleSegmentSelection = (
  resolved: Pick<ResolvedActionSequence, "poses" | "segments">,
  selection: SequenceSelection,
  segment: Pick<ResolvedMotionSegment, "key" | "fromRef" | "toRef">,
): SequenceSelection => {
  const ids = selectionBlockIds(selection);
  const endpoints = segmentEndpointBlockIds(resolved, segment);
  if (endpoints.length === 0) return selection;
  const rows = selection?.kind === "multi-block" ? selection.referenceRows ?? [] : [];
  const row = referenceRow(resolved, segment);
  const picked = selectedSegmentsOf(resolved, selection);
  if (!picked.some((item) => item.key === segment.key)) {
    return selectionFromBlockIds([...ids, ...endpoints], "segments", row ? [...rows, row] : rows);
  }
  // 同一对引用还有别的行选中：只取消本行，保留整对引用块。
  if (row) {
    const byRef = new Map(resolved.poses.map((point) => [point.sourceRef, point.sourceBlockId]));
    const siblings = picked.filter((item) =>
      item.key !== segment.key && byRef.get(item.fromRef) === row.fromId && byRef.get(item.toRef) === row.toId);
    if (siblings.length) {
      const others = rows.filter((item) => item.fromId !== row.fromId || item.toId !== row.toId);
      return selectionFromBlockIds(ids, "segments", [
        ...others,
        ...siblings.map((item) => ({ ...row, objectId: item.objectId })),
      ]);
    }
  }
  const stillNeeded = new Set(
    picked
      .filter((other) => other.key !== segment.key)
      .flatMap((other) => segmentEndpointBlockIds(resolved, other)),
  );
  const releasable = endpoints.filter((id) => !stillNeeded.has(id));
  const removed = new Set(releasable.length > 0 ? releasable : endpoints);
  return selectionFromBlockIds(ids.filter((id) => !removed.has(id)), "segments", rows);
};

export const lookupSequenceSelection = (
  sequence: ActionSequenceConfig,
  selection: SequenceSelection,
  resolved?: ResolvedActionSequence,
): SequenceSelectionLookup => {
  if (selection === null) return null;
  if (selection.kind === "block") {
    const block = findAuthoredBlock(sequence, selection.blockId);
    if (block === undefined) return null;
    return { kind: "block", block };
  }
  if (selection.kind === "markers") {
    const markers = (sequence.markers ?? []).filter((marker) =>
      selection.markerIds.includes(marker.id),
    );
    return markers.length === 0 ? null : { kind: "markers", markers };
  }
  const blocks = findAuthoredBlocks(sequence, selection.blockIds);
  if (blocks.length === 0) return null;
  let segments: ResolvedMotionSegment[] = [];
  try {
    segments = selectedSegmentsOf(resolved ?? resolveActionSequence(sequence), selection);
  } catch {
    segments = [];
  }
  return selection.focus
    ? { kind: "multi-block", blocks, segments, focus: selection.focus }
    : { kind: "multi-block", blocks, segments };
};

const sequenceHasBlock = (sequences: ActionSequenceConfig[], blockId: string): boolean =>
  sequences.some((sequence) => sequence.blocks.some((block) => block.id === blockId));

export const pruneSequenceSelection = (
  sequences: ActionSequenceConfig[],
  selection: SequenceSelection,
): SequenceSelection => {
  if (selection === null) return null;
  if (selection.kind === "block") {
    return sequenceHasBlock(sequences, selection.blockId) ? selection : null;
  }
  if (selection.kind === "markers") {
    const markerIds = selection.markerIds.filter((markerId) =>
      sequences.some((sequence) => sequence.markers?.some((marker) => marker.id === markerId)),
    );
    if (markerIds.length === selection.markerIds.length) return selection;
    return selectionFromMarkerIds(markerIds);
  }
  const blockIds = selection.blockIds.filter((blockId) => sequenceHasBlock(sequences, blockId));
  if (blockIds.length === selection.blockIds.length) return selection;
  return selectionFromBlockIds(blockIds, selection.focus, selection.referenceRows);
};
