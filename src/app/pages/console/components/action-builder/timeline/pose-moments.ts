import type { ActionSequenceConfig, TimelineBlock, TimelineMarker } from "@/app/project/action-sequence/types";
import { blockObjectIds, blockSpanMs } from "./timeline-snap";

/** 前后相隔不超过这么久的位姿算同一下（错峰到达） */
export const MOMENT_GAP_MS = 1000;
/** 逐台到达时，前后两台最多隔这么久 */
const ROUND_GAP_MS = 3000;
/** 两轮的先后次序差在一格以内算一致 */
const LAG_TOLERANCE_MS = 100;

export type MomentBlock = { id: string; atMs: number; objectIds: number[] };

/** 一下：差不多同时到的一批位姿（含静态预设），每台最多一个 */
export type PoseMoment = {
  startMs: number;
  endMs: number;
  /** 从早到晚 */
  blocks: MomentBlock[];
  /** 落在这一下的标记名 */
  name?: string;
};

type MomentSource = Pick<ActionSequenceConfig, "blocks" | "markers">;
type PointBlock = Extract<TimelineBlock, { kind: "pose" | "static-preset" }>;

const isPoint = (block: TimelineBlock): block is PointBlock =>
  block.kind === "pose" || block.kind === "static-preset";

const toMoment = (blocks: readonly PointBlock[]): PoseMoment => {
  const sorted = [...blocks].sort((a, b) => a.atMs - b.atMs);
  return {
    startMs: sorted[0]!.atMs,
    endMs: sorted.at(-1)!.atMs,
    blocks: sorted.map((block) => ({ id: block.id, atMs: block.atMs, objectIds: blockObjectIds(block) })),
  };
};

/**
 * 按“每台的第几个位姿”归：每台的位姿数一样，而且每一轮要么和前后两轮分得很开，要么先后次序和邻近一轮一致。
 * 逐台晚 2 秒、前后重叠的波浪都能归；各走各的归不出来，返回 null。points 已按时间排好。
 */
const byOrder = (points: readonly PointBlock[], objectIds: readonly number[]): PoseMoment[] | null => {
  const byId = new Map<number, PointBlock[]>(objectIds.map((id) => [id, []]));
  for (const block of points) for (const id of blockObjectIds(block)) byId.get(id)?.push(block);
  const rows = [...byId.values()].filter((row) => row.length > 0);
  const count = rows[0]?.length ?? 0;
  if (rows.length < 2 || rows.some((row) => row.length !== count)) return null;
  const rounds = Array.from({ length: count }, (_, k) => rows.map((row) => row[k]!));
  const lags = rounds.map((round) => {
    const first = Math.min(...round.map((block) => block.atMs));
    return round.map((block) => block.atMs - first);
  });
  const sameLag = (a: number, b: number) =>
    lags[b] !== undefined && lags[a]!.every((lag, i) => Math.abs(lag - lags[b]![i]!) <= LAG_TOLERANCE_MS);
  const clear = rounds.every((_, k) => {
    const times = [...lags[k]!].sort((a, b) => a - b);
    const spread = times.at(-1)!;
    if (spread === 0) return true;
    // 前后两台隔得太久，就不是同一下
    if (times.some((time, i) => i > 0 && time - times[i - 1]! > ROUND_GAP_MS)) return false;
    const gaps = rows.flatMap((row) => [
      k > 0 ? row[k]!.atMs - row[k - 1]!.atMs : Infinity,
      k + 1 < count ? row[k + 1]!.atMs - row[k]!.atMs : Infinity,
    ]);
    return spread * 2 <= Math.min(...gaps) || sameLag(k, k - 1) || sameLag(k, k + 1);
  });
  return clear ? rounds.map((round) => toMoment([...new Set(round)])) : null;
};

/**
 * 一串里有的模型出现不止一次：步子一样的模型按第几下拆开，只出现一次的按时刻，
 * 再从早到晚合并，同一台不重复，同一刻的放在一起。
 */
const splitRun = (run: readonly PointBlock[]): PoseMoment[] => {
  const byId = new Map<number, PointBlock[]>();
  for (const block of run) {
    for (const id of blockObjectIds(block)) byId.set(id, [...(byId.get(id) ?? []), block]);
  }
  const units = new Map<string, Set<PointBlock>>();
  for (const blocks of byId.values()) {
    const steps = blocks
      .slice(1)
      .map((block, i) => Math.round((block.atMs - blocks[i]!.atMs) / LAG_TOLERANCE_MS))
      .join(",");
    blocks.forEach((block, k) => {
      const key = blocks.length === 1 ? `at:${block.atMs}` : `${steps}#${k}`;
      units.set(key, (units.get(key) ?? new Set()).add(block));
    });
  }
  const byStart = new Map<number, PointBlock[]>();
  for (const unit of units.values()) {
    const startMs = Math.min(...[...unit].map((block) => block.atMs));
    byStart.set(startMs, [...(byStart.get(startMs) ?? []), ...unit]);
  }
  const chains: Set<PointBlock>[] = [];
  for (const [, together] of [...byStart].sort(([a], [b]) => a - b)) {
    const last = chains.at(-1);
    const taken = new Set([...(last ?? [])].flatMap(blockObjectIds));
    if (last && !together.flatMap(blockObjectIds).some((id) => taken.has(id))) {
      together.forEach((block) => last.add(block));
    } else {
      chains.push(new Set(together));
    }
  }
  return chains.map((chain) => toMoment([...chain]));
};

/** 按间隔归：相隔不超过 MOMENT_GAP_MS 的连成一串，一串里同一台出现两次再拆。points 已按时间排好 */
const byGap = (points: readonly PointBlock[]): PoseMoment[] => {
  const runs: PointBlock[][] = [];
  for (const block of points) {
    const run = runs.at(-1);
    if (run && block.atMs - run.at(-1)!.atMs <= MOMENT_GAP_MS) run.push(block);
    else runs.push([block]);
  }
  return runs.flatMap((run) => {
    const ids = run.flatMap(blockObjectIds);
    return new Set(ids).size === ids.length ? [toMoment(run)] : splitRun(run);
  });
};

const sortedPoints = (blocks: readonly TimelineBlock[]): PointBlock[] =>
  blocks.filter(isPoint).sort((a, b) => a.atMs - b.atMs);

const wholeCache = new WeakMap<object, { markers: readonly TimelineMarker[] | undefined; moments: PoseMoment[] }>();

/** 整条标尺的时刻：只按时间归，不分组；标记名写在它落进的那一下上。每个组行都要用它的名字，同一份序列只算一次 */
export const rulerMoments = (sequence: MomentSource): PoseMoment[] => {
  const cached = wholeCache.get(sequence.blocks);
  if (cached && cached.markers === sequence.markers) return cached.moments;
  const moments = byGap(sortedPoints(sequence.blocks));
  for (const marker of sequence.markers ?? []) {
    const near = moments.find(
      (moment) => marker.atMs >= moment.startMs - MOMENT_GAP_MS && marker.atMs <= moment.endMs + MOMENT_GAP_MS,
    );
    if (near && near.name === undefined) near.name = marker.name;
  }
  wholeCache.set(sequence.blocks, { markers: sequence.markers, moments });
  return moments;
};

/**
 * 这些物体的位姿归成一下一下的：先按第几个位姿归，不行再按间隔。
 * 只看其中几台时沿用整条标尺上的名字：后排比前排晚到 1.5 秒，也还是「花开」。
 * byTime：选着整组时标尺仍只按时间归，依次出场的才能点到其中一批。
 */
export const poseMoments = (
  sequence: MomentSource,
  objectIds: readonly number[],
  { byTime = false }: { byTime?: boolean } = {},
): PoseMoment[] => {
  const who = new Set(objectIds);
  const points = sortedPoints(sequence.blocks).filter((block) => blockObjectIds(block).some((id) => who.has(id)));
  const moments = (!byTime && byOrder(points, objectIds)) || byGap(points);
  const nameById = new Map(
    rulerMoments(sequence).flatMap(({ name, blocks }) =>
      name === undefined ? [] : blocks.map((block) => [block.id, name] as const),
    ),
  );
  for (const moment of moments) {
    const name = moment.blocks.map((block) => nameById.get(block.id)).find((item) => item !== undefined);
    if (name !== undefined) moment.name = name;
  }
  return moments;
};

/** 前后重叠的几下上下错开画：每一下在上半（0）、下半（1）还是占满（null） */
export const momentLanes = (
  moments: readonly { startMs: number; endMs: number }[],
  padMs: number,
): (0 | 1 | null)[] => {
  const overlaps = (a: number, b: number): boolean => {
    const left = moments[a];
    const right = moments[b];
    if (!left || !right) return false;
    // 都是一个点时画成并排的两个，不错开
    if (left.endMs === left.startMs && right.endMs === right.startMs) return false;
    return Math.max(left.startMs, right.startMs) - Math.min(left.endMs, right.endMs) < padMs;
  };
  const lanes: (0 | 1 | null)[] = [];
  moments.forEach((_, i) => {
    if (overlaps(i - 1, i)) lanes.push(lanes[i - 1] === 0 ? 1 : 0);
    else lanes.push(overlaps(i, i + 1) ? 0 : null);
  });
  return lanes;
};

export type TimeSpan = { startMs: number; endMs: number };

/**
 * 现在是哪一下：选着的位姿落在标尺的哪一下，就是那一下（后排 17.5 秒到，前排 16 秒到，是同一下）；
 * 没选、或游标已经挪开，看游标落在哪一下里；哪一下都不是，就只是游标这一刻。
 */
export const currentSpan = (sequence: MomentSource, blockIds: readonly string[], cursorMs: number): TimeSpan => {
  const ids = new Set(blockIds);
  const times = sequence.blocks.filter(isPoint).flatMap((block) => (ids.has(block.id) ? [block.atMs] : []));
  const onSelected = times.length > 0 && cursorMs >= Math.min(...times) && cursorMs <= Math.max(...times);
  const hits = rulerMoments(sequence).filter((moment) =>
    onSelected
      ? moment.blocks.some((block) => ids.has(block.id))
      : cursorMs >= moment.startMs && cursorMs <= moment.endMs,
  );
  if (hits.length === 0) return { startMs: cursorMs, endMs: cursorMs };
  return {
    startMs: Math.min(...hits.map((moment) => moment.startMs)),
    endMs: Math.max(...hits.map((moment) => moment.endMs)),
  };
};

/**
 * 这些物体在这段时间里的位姿，每台一个：已经选着的优先，有好几个时取离 nearMs 最近的。
 * 这段时间没有位姿、但正走在动态预设或引用里的，取那个块。
 */
export const blockIdsInSpan = (
  sequence: Pick<ActionSequenceConfig, "blocks">,
  objectIds: readonly number[],
  span: TimeSpan,
  { nearMs = span.endMs, prefer = [] }: { nearMs?: number; prefer?: readonly string[] } = {},
): string[] => {
  const who = new Set(objectIds);
  const preferred = new Set(prefer);
  const best = new Map<number, { id: string; distance: number }>();
  for (const block of sequence.blocks) {
    if (!isPoint(block) || block.atMs < span.startMs || block.atMs > span.endMs) continue;
    const distance = preferred.has(block.id) ? -1 : Math.abs(block.atMs - nearMs);
    for (const id of blockObjectIds(block)) {
      const current = best.get(id);
      if (who.has(id) && (!current || distance < current.distance)) best.set(id, { id: block.id, distance });
    }
  }
  const covering = sequence.blocks.flatMap((block) => {
    if (block.kind !== "dynamic-preset" && block.kind !== "sequence-ref") return [];
    const startMs = block.kind === "dynamic-preset" ? block.startMs : block.atMs;
    const endMs = block.kind === "dynamic-preset" ? block.endMs : block.atMs + block.durationMs;
    const inside = startMs <= span.endMs && endMs >= span.startMs;
    return inside && block.orderedObjectIds.some((id) => who.has(id) && !best.has(id)) ? [block.id] : [];
  });
  return [...new Set([...[...best.values()].map((item) => item.id), ...covering])];
};

/** 这些物体从头到尾的全部块；和别的模型共用的（预设、引用）不算进来，另外报个数 */
export const wholeRunOf = (
  sequence: Pick<ActionSequenceConfig, "blocks">,
  objectIds: readonly number[],
): { blockIds: string[]; sharedCount: number } => {
  const who = new Set(objectIds);
  const blockIds: string[] = [];
  let sharedCount = 0;
  for (const block of sequence.blocks) {
    const owners = blockObjectIds(block);
    if (owners.every((id) => who.has(id))) blockIds.push(block.id);
    else if (owners.some((id) => who.has(id))) sharedCount += 1;
  }
  return { blockIds, sharedCount };
};

/**
 * 换人不换时刻：原来选着哪几下，这几台就选哪几下；原来选着从头到尾，这几台也从头到尾。
 * 没选着时按游标。
 */
export const sameMomentsFor = (
  sequence: MomentSource,
  selectedIds: readonly string[],
  cursorMs: number,
  objectIds: readonly number[],
): string[] => {
  if (objectIds.length === 0) return [];
  const selected = new Set(selectedIds);
  const owners = sequence.blocks
    .filter((block) => selected.has(block.id))
    .filter(isPoint)
    .flatMap(blockObjectIds);
  if (new Set(owners).size === owners.length) {
    const span = currentSpan(sequence, selectedIds, cursorMs);
    return blockIdsInSpan(sequence, objectIds, span, { nearMs: cursorMs, prefer: selectedIds });
  }
  const who = [...new Set(owners)];
  if (wholeRunOf(sequence, who).blockIds.every((id) => selected.has(id))) return wholeRunOf(sequence, objectIds).blockIds;
  const picked = poseMoments(sequence, who).flatMap((moment) => {
    const ids = moment.blocks.flatMap((block) => (selected.has(block.id) ? [block.id] : []));
    if (ids.length === 0) return [];
    const span = currentSpan(sequence, ids, Math.max(...moment.blocks.flatMap((block) => (ids.includes(block.id) ? [block.atMs] : []))));
    return blockIdsInSpan(sequence, objectIds, span, { prefer: ids });
  });
  return [...new Set(picked)];
};

/**
 * 看哪一段：选着一下时从前一下放到它；选着前后几下、一段运动、预设或引用时，从头放到尾。
 * 选着的没有时刻可看（只有指令，或什么都没选）时为 null。
 */
export const reviewSpan = (
  sequence: MomentSource,
  objectIds: readonly number[],
  selectedIds: readonly string[],
): TimeSpan | null => {
  const selected = new Set(selectedIds);
  const blocks = sequence.blocks.filter((block) => selected.has(block.id) && block.kind !== "instruction");
  if (blocks.length === 0) return null;
  const spans = blocks.map(blockSpanMs);
  const startMs = Math.min(...spans.map((span) => span.startMs));
  const endMs = Math.max(...spans.map((span) => span.endMs));
  const owners = blocks.flatMap(blockObjectIds);
  const oneMoment = blocks.every(isPoint) && new Set(owners).size === owners.length;
  if (!oneMoment) return { startMs, endMs };
  const moments = poseMoments(sequence, objectIds.length > 0 ? objectIds : owners);
  const index = moments.findIndex((moment) => moment.blocks.some((block) => selected.has(block.id)));
  return { startMs: Math.min(startMs, moments[index - 1]?.endMs ?? 0), endMs };
};

/** 往前（-1）、往后（1）的那一下：选着某一下就从它数，前后重叠的也不跳过；没选着就按游标 */
export const momentBeside = (
  moments: readonly PoseMoment[],
  selectedIds: readonly string[],
  cursorMs: number,
  direction: -1 | 1,
): PoseMoment | undefined => {
  const selected = new Set(selectedIds);
  const at = moments.flatMap((moment, index) => (moment.blocks.some((block) => selected.has(block.id)) ? [index] : []));
  if (at.length > 0) return moments[direction < 0 ? at[0]! - 1 : at.at(-1)! + 1];
  return direction < 0
    ? moments.findLast((moment) => moment.endMs < cursorMs)
    : moments.find((moment) => moment.startMs > cursorMs);
};
