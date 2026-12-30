import { resolvePreset } from "@/app/project/action-sequence/preset-registry";
import { moveRatesOf, withMoveRates } from "@/app/project/action-sequence/single-frame";
import { transitionDefaultsFor } from "@/app/project/action-sequence/transition-defaults";
import type {
  ActionSequenceConfig,
  DynamicPresetBlock,
  KeyframePose,
  PoseBlock,
  StaticPresetBlock,
  TimelineBlock,
} from "@/app/project/action-sequence/types";
import type { ProjectSetup, VirtualAxisId } from "@/app/project/project-document-types";
import { roundProjectCoordinate } from "@/app/project/project-quantity";
import type { RotaryAxisId } from "@/app/project/rotary-travel";
import { applyTurnChange, type RotaryTurnChange } from "../rotary-turn-control";
import { shiftMarkers } from "./marker-ops";
import { shiftRotaryPoses } from "./rotary-edit";
import { timelineConflict, type SequenceEditError } from "./sequence-ops";
import { blockObjectIds } from "./timeline/timeline-snap";
import { snapTimeMs, TIME_STEP_MS, VIRTUAL_AXIS_IDS } from "./timeline/timeline-data";

/**
 * 一批位姿（和预设）一起改：数值类只改选中的块，时刻类改完看放不放得下。
 * 都是纯函数，运动区间由调用的地方统一收尾；照样再改时换一批 blockIds 再跑一遍。
 */

export type BatchContext = {
  range: (objectId: number, axis: VirtualAxisId) => { min: number; max: number } | undefined;
  /** 升高一毫米虚轴 1 变多少（1 或 −1）；只会转的没有 */
  liftSign: (objectId: number) => 1 | -1 | undefined;
  /** 虚轴 1 为 0 时离台多高（毫米） */
  baseHeight: (objectId: number) => number;
  /** 转动轴数值增大时俯视的方向：1 顺时针，-1 逆时针；这根轴不是转动轴时没有 */
  turnSign?: (objectId: number, axis: VirtualAxisId) => 1 | -1 | undefined;
};

export type BatchRefusal = SequenceEditError | "crosses-neighbor";

export type BatchResult =
  /** clamped：行程不够（或到了速度上限）、停在头上的物体 */
  | { ok: true; sequence: ActionSequenceConfig; clamped: number[] }
  | { ok: false; reason: BatchRefusal };

type PresetBlock = StaticPresetBlock | DynamicPresetBlock;
type EditedPose = { value: number; clamped: boolean };

const done = (sequence: ActionSequenceConfig, clamped: readonly number[] = []): BatchResult => ({
  ok: true,
  sequence,
  clamped: [...new Set(clamped)],
});

export const isPresetBlock = (block: TimelineBlock): block is PresetBlock =>
  block.kind === "static-preset" || block.kind === "dynamic-preset";

export const blockStartMs = (block: TimelineBlock): number =>
  block.kind === "dynamic-preset" ? block.startMs : block.atMs;

/** 预设里表示整体高低、表示高低差的参数 */
const PRESET_BASE_KEYS: Record<string, readonly string[]> = {
  "static-flat": ["v1"],
  "static-slope": ["baseV1"],
  "static-arc": ["baseV1"],
  "static-wave": ["baseV1"],
  "dynamic-level": ["startV1", "targetV1"],
  "dynamic-wave": ["baseV1"],
};
const PRESET_SPREAD_KEYS: Record<string, readonly string[]> = {
  "static-slope": ["stepV1"],
  "static-arc": ["amplitude"],
  "static-wave": ["amplitude"],
  "dynamic-wave": ["amplitude"],
};

const mapParams = <T extends PresetBlock>(
  block: T,
  keys: readonly string[] | undefined,
  next: (value: number) => number,
): T => {
  if (!keys?.length) return block;
  const params = { ...block.params };
  for (const key of keys) {
    const value = params[key];
    if (typeof value === "number") params[key] = roundProjectCoordinate(next(value));
  }
  return { ...block, params };
};

const clampTo = (value: number, range: { min: number; max: number } | undefined): EditedPose => {
  const wanted = roundProjectCoordinate(value);
  const kept = range ? Math.min(range.max, Math.max(range.min, wanted)) : wanted;
  return { value: kept, clamped: kept !== wanted };
};

/** 逐个改选中的位姿和预设；没变的块原样留着，全没变时返回原来的序列 */
const mapSelected = (
  sequence: ActionSequenceConfig,
  blockIds: readonly string[],
  edit: { pose?: (block: PoseBlock) => PoseBlock; preset?: (block: PresetBlock) => PresetBlock },
): ActionSequenceConfig => {
  const ids = new Set(blockIds);
  let changed = false;
  const blocks = sequence.blocks.map((block): TimelineBlock => {
    if (!ids.has(block.id)) return block;
    const next = block.kind === "pose" ? edit.pose?.(block) : isPresetBlock(block) ? edit.preset?.(block) : block;
    if (!next || next === block) return block;
    changed = true;
    return next;
  });
  return changed ? { ...sequence, blocks } : sequence;
};

/** 改一根轴的值：不设定（经过）的轴跳过，超出行程停在头上 */
const writeAxis = (
  sequence: ActionSequenceConfig,
  blockIds: readonly string[],
  axis: VirtualAxisId,
  context: BatchContext,
  next: (block: PoseBlock, value: number) => number,
  preset?: (block: PresetBlock) => PresetBlock,
): BatchResult => {
  const clamped: number[] = [];
  const edited = mapSelected(sequence, blockIds, {
    pose: (block) => {
      const value = block.pose[axis];
      if (value === undefined) return block;
      const result = clampTo(next(block, value), context.range(block.objectId, axis));
      if (result.clamped) clamped.push(block.objectId);
      return result.value === value ? block : { ...block, pose: { ...block.pose, [axis]: result.value } };
    },
    ...(preset ? { preset } : {}),
  });
  return done(edited, clamped);
};

const presetSign = (block: PresetBlock, context: BatchContext): number =>
  context.liftSign(block.orderedObjectIds[0]!) ?? -1;

/** 升高 upMm（往上为正，负数是降低），方向逐台换算；预设整体平移 */
export const liftBlocks = (
  sequence: ActionSequenceConfig,
  blockIds: readonly string[],
  upMm: number,
  context: BatchContext,
): BatchResult =>
  writeAxis(
    sequence, blockIds, "v1", context,
    (block, value) => value + (context.liftSign(block.objectId) ?? 0) * upMm,
    (block) => mapParams(block, PRESET_BASE_KEYS[block.presetId], (value) => value + presetSign(block, context) * upMm),
  );

/** 一根轴加减同样多（旋转、摆动） */
export const shiftAxis = (
  sequence: ActionSequenceConfig,
  blockIds: readonly string[],
  axis: VirtualAxisId,
  delta: number,
  context: BatchContext,
): BatchResult => writeAxis(sequence, blockIds, axis, context, (_block, value) => value + delta);

const selectedPoses = (sequence: ActionSequenceConfig, blockIds: readonly string[]): PoseBlock[] =>
  sequence.blocks.filter((block): block is PoseBlock => block.kind === "pose" && blockIds.includes(block.id));

/** 转动轴多转、少转这么多度，俯视顺时针为正，方向逐台换算 */
export const turnBlocks = (
  sequence: ActionSequenceConfig,
  blockIds: readonly string[],
  axis: VirtualAxisId,
  clockwise: number,
  context: BatchContext,
): BatchResult =>
  done(shiftRotaryPoses(sequence, new Map(selectedPoses(sequence, blockIds).flatMap((block) => {
    const sign = context.turnSign?.(block.objectId, axis);
    return sign && block.pose[axis] !== undefined ? [[block.id, clockwise * sign] as const] : [];
  }))));

/** 选中的位姿往哪边转过来、多转几圈；角度不变 */
export const setTurnWay = (
  sequence: ActionSequenceConfig,
  blockIds: readonly string[],
  axis: RotaryAxisId,
  change: RotaryTurnChange,
  context: BatchContext,
): BatchResult =>
  done(mapSelected(sequence, blockIds, {
    pose: (block) => {
      const sign = context.turnSign?.(block.objectId, axis);
      if (!sign || block.pose[axis] === undefined) return block;
      const approach = applyTurnChange({ approach: block.approach?.[axis], sign }, change);
      return { ...block, approach: { ...block.approach, [axis]: approach } };
    },
  }));

/** 一根轴设成同一个值，原来不设定（经过）的也设上；预设不改 */
export const setAxis = (
  sequence: ActionSequenceConfig,
  blockIds: readonly string[],
  axis: VirtualAxisId,
  value: number,
  context: BatchContext,
): BatchResult => {
  const clamped: number[] = [];
  const edited = mapSelected(sequence, blockIds, {
    pose: (block) => {
      const result = clampTo(value, context.range(block.objectId, axis));
      if (result.clamped) clamped.push(block.objectId);
      return result.value === block.pose[axis] ? block : { ...block, pose: { ...block.pose, [axis]: result.value } };
    },
  });
  return done(edited, clamped);
};

const mean = (values: readonly number[]): number =>
  values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;

/** 静态预设按比例改高低差：平均高度不变。行进波浪只改振幅 */
const scalePresetSpread = (block: PresetBlock, factor: number): PresetBlock => {
  const scaled = mapParams(block, PRESET_SPREAD_KEYS[block.presetId], (value) => value * factor);
  if (scaled === block || block.kind !== "static-preset") return scaled;
  const averageOf = (preset: PresetBlock) => mean(resolvePreset(preset).map((point) => point.pose.v1));
  const drift = averageOf(block) - averageOf(scaled);
  return mapParams(scaled, PRESET_BASE_KEYS[block.presetId], (value) => value + drift);
};

/** 高低差按比例：每一下各以自己的平均高度为中心，0 拉平，负数上下翻。moments 是分好的每一下的块 */
export const scaleSpread = (
  sequence: ActionSequenceConfig,
  moments: readonly (readonly string[])[],
  factor: number,
  context: BatchContext,
): BatchResult => {
  const heightOf = (block: PoseBlock) =>
    context.baseHeight(block.objectId) + (context.liftSign(block.objectId) ?? 0) * (block.pose.v1 ?? 0);
  const upById = new Map<string, number>();
  for (const ids of moments) {
    const poses = sequence.blocks.filter(
      (block): block is PoseBlock =>
        block.kind === "pose" && ids.includes(block.id) && block.pose.v1 !== undefined &&
        context.liftSign(block.objectId) !== undefined,
    );
    const average = mean(poses.map(heightOf));
    for (const pose of poses) upById.set(pose.id, (average - heightOf(pose)) * (1 - factor));
  }
  return writeAxis(
    sequence, moments.flat(), "v1", context,
    (block, value) => value + (context.liftSign(block.objectId) ?? 0) * (upById.get(block.id) ?? 0),
    (block) => scalePresetSpread(block, factor),
  );
};

/** 拉造型抓的点：一头（左、后）、中间的拱顶、另一头（右、前） */
export type ShapeHandle = "start" | "middle" | "end";

/** 拉起来以后各处跟着升多少（0–1）：拉一头成斜，另一头不动；拉中间成拱，两头不动，peak 是拱顶在哪 */
export const shapeWeight = (handle: ShapeHandle, share: number, peak = 0.5): number => {
  if (handle === "start") return 1 - share;
  if (handle === "end") return share;
  const rise = share <= peak ? share / Math.max(peak, 0.001) : (1 - share) / Math.max(1 - peak, 0.001);
  return Math.sin((Math.PI / 2) * Math.min(1, rise));
};

/** 这批能抓哪几个点：位姿都能；弧形只能拉中间，斜面只能拉两头，别的预设不能 */
export const shapeHandlesOf = (blocks: readonly TimelineBlock[]): ShapeHandle[] => {
  const presets = blocks.filter(isPresetBlock);
  if (presets.length === 0) return ["start", "middle", "end"];
  if (blocks.length > 1) return [];
  if (presets[0]!.presetId === "static-arc") return ["middle"];
  return presets[0]!.presetId === "static-slope" ? ["start", "end"] : [];
};

/** 拉造型：抓的点升高 upMm，其余按 shapeWeight 跟着。shares 是每台沿左右（前后）的位置，0–1 */
export const bendShape = (
  sequence: ActionSequenceConfig,
  blockIds: readonly string[],
  shares: ReadonlyMap<number, number>,
  { handle, upMm, peak = 0.5 }: { handle: ShapeHandle; upMm: number; peak?: number },
  context: BatchContext,
): BatchResult =>
  writeAxis(
    sequence, blockIds, "v1", context,
    (block, value) =>
      value + (context.liftSign(block.objectId) ?? 0) * Math.round(upMm * shapeWeight(handle, shares.get(block.objectId) ?? 0.5, peak)),
    (block) => {
      const amount = presetSign(block, context) * upMm;
      if (block.presetId === "static-arc" && handle === "middle") {
        return mapParams(block, ["amplitude"], (value) => value + amount);
      }
      if (block.presetId !== "static-slope" || handle === "middle") return block;
      // 斜面按排列方向从第一台算起：抓的是第一台那头时，起点升高、另一头不动
      const step = amount / Math.max(1, block.orderedObjectIds.length - 1);
      const firstAtStart = (shares.get(block.orderedObjectIds[0]!) ?? 0) < 0.5;
      if (firstAtStart !== (handle === "start")) return mapParams(block, ["stepV1"], (value) => value + step);
      return mapParams(mapParams(block, ["baseV1"], (value) => value + amount), ["stepV1"], (value) => value - step);
    },
  );

/** 照另一批值改：每台换成 valuesOf 给的那几根轴，原来不设定（经过）的轴仍不设定，时刻不变 */
export const applyPoseValues = (
  sequence: ActionSequenceConfig,
  blockIds: readonly string[],
  valuesOf: (block: PoseBlock) => KeyframePose | undefined,
  context: BatchContext,
): BatchResult => {
  const clamped: number[] = [];
  const edited = mapSelected(sequence, blockIds, {
    pose: (block) => {
      const values = valuesOf(block);
      if (!values) return block;
      const pose = { ...block.pose };
      let changed = false;
      for (const axis of VIRTUAL_AXIS_IDS) {
        const value = values[axis];
        if (value === undefined || pose[axis] === undefined) continue;
        const result = clampTo(value, context.range(block.objectId, axis));
        if (result.clamped) clamped.push(block.objectId);
        if (result.value === pose[axis]) continue;
        pose[axis] = result.value;
        changed = true;
      }
      return changed ? { ...block, pose } : block;
    },
  });
  return done(edited, clamped);
};

/** 对调、照一边：takes 的每台换成对面那台在同一下的值；mirrored 把对面的值换成照镜子后的 */
export const mirrorPoses = (
  sequence: ActionSequenceConfig,
  moments: readonly (readonly string[])[],
  partners: ReadonlyMap<number, number>,
  takes: (objectId: number) => boolean,
  mirrored: (pose: KeyframePose, fromId: number, toId: number) => KeyframePose,
  context: BatchContext,
): BatchResult => {
  const poseById = new Map(
    sequence.blocks.flatMap((block) => (block.kind === "pose" ? [[block.id, block] as const] : [])),
  );
  const values = new Map<string, KeyframePose>();
  const approaches = new Map<string, PoseBlock["approach"]>();
  for (const ids of moments) {
    const byObject = new Map(
      ids.flatMap((id) => {
        const pose = poseById.get(id);
        return pose ? [[pose.objectId, pose] as const] : [];
      }),
    );
    for (const [objectId, pose] of byObject) {
      const partner = byObject.get(partners.get(objectId) ?? NaN);
      if (!partner || !takes(objectId)) continue;
      values.set(pose.id, mirrored(partner.pose, partner.objectId, objectId));
      if (partner.approach) approaches.set(pose.id, mirroredApproach(partner.approach));
    }
  }
  const result = applyPoseValues(sequence, [...values.keys()], (block) => values.get(block.id), context);
  if (!result.ok || approaches.size === 0) return result;
  return {
    ...result,
    sequence: mapSelected(result.sequence, [...approaches.keys()], {
      pose: (block) => (block.approach ? { ...block, approach: approaches.get(block.id) } : block),
    }),
  };
};

/** 照镜子：旋转照搬；偏转的角度照过去以后，转的方向也反过来，圈数不变 */
const mirroredApproach = (approach: NonNullable<PoseBlock["approach"]>): PoseBlock["approach"] => ({
  ...approach,
  ...(approach.v3 ? { v3: { ...approach.v3, direction: (-approach.v3.direction || 0) as 0 | 1 | -1 } } : {}),
});

/** 单帧：走到位的速度和加减速度一起按比例改，到上限的停在上限 */
export const scaleRates = (
  sequence: ActionSequenceConfig,
  blockIds: readonly string[],
  factor: number,
  setup: Pick<ProjectSetup, "controlledObjects" | "motors">,
): BatchResult => {
  const clamped: number[] = [];
  const scale = (value: number, limit: number) =>
    Math.max(0.1, Math.min(limit, Math.round(value * factor * 10) / 10));
  let next = sequence;
  for (const id of blockIds) {
    const block = next.blocks.find((item): item is PoseBlock => item.id === id && item.kind === "pose");
    const object = block && setup.controlledObjects.find((item) => item.id === block.objectId);
    if (!block || !object) continue;
    const rates = { ...moveRatesOf(next, block.objectId, block.moveRates) };
    for (const axis of object.enabledVirtualAxes) {
      if (block.pose[axis] === undefined) continue;
      const { defaults, limits } = transitionDefaultsFor(object, setup.motors, axis);
      const now = rates[axis] ?? defaults;
      if (now.speed * factor > limits.speed + 0.05) clamped.push(block.objectId);
      rates[axis] = { speed: scale(now.speed, limits.speed), acceleration: scale(now.acceleration, limits.acceleration) };
    }
    next = withMoveRates(next, id, rates);
  }
  return done(next, clamped);
};

// ---- 时刻 ----

const withTimes = (sequence: ActionSequenceConfig, atMsOf: ReadonlyMap<string, number>): ActionSequenceConfig => ({
  ...sequence,
  blocks: sequence.blocks.map((block): TimelineBlock => {
    const atMs = atMsOf.get(block.id);
    if (atMs === undefined || atMs === blockStartMs(block)) return block;
    return block.kind === "dynamic-preset"
      ? { ...block, startMs: atMs, endMs: block.endMs + (atMs - block.startMs) }
      : { ...block, atMs };
  }),
});

/** 各台自己的块前后次序没变：没有越过前一个或后一个 */
const keepsOrder = (before: ActionSequenceConfig, after: ActionSequenceConfig): boolean => {
  const sequenceOf = (sequence: ActionSequenceConfig) => {
    const rows = new Map<number, { id: string; atMs: number }[]>();
    for (const block of sequence.blocks) {
      if (block.kind === "instruction") continue;
      for (const id of blockObjectIds(block)) {
        rows.set(id, [...(rows.get(id) ?? []), { id: block.id, atMs: blockStartMs(block) }]);
      }
    }
    return new Map([...rows].map(([id, row]) => [id, row.sort((a, b) => a.atMs - b.atMs).map((item) => item.id).join()]));
  };
  const orders = sequenceOf(before);
  return [...sequenceOf(after)].every(([id, order]) => orders.get(id) === order);
};

const commitTimes = (sequence: ActionSequenceConfig, atMsOf: ReadonlyMap<string, number>): BatchResult => {
  const next = withTimes(sequence, atMsOf);
  if (next.blocks.every((block, i) => block === sequence.blocks[i])) return done(sequence);
  const reason = timelineConflict(sequence, next);
  if (reason) return { ok: false, reason };
  return keepsOrder(sequence, next) ? done(next) : { ok: false, reason: "crosses-neighbor" };
};

/** 挪时间时后面的跟不跟：不跟、只带这几台自己后面的、所有模型后面的和标记一起 */
export type Followers = "none" | "own" | "all";

/** 挪时间实际会动哪些块和标记 */
export const blocksToMove = (
  sequence: Pick<ActionSequenceConfig, "blocks" | "markers">,
  blockIds: readonly string[],
  followers: Followers,
): { blockIds: string[]; markerIds: string[] } => {
  const selected = new Set(blockIds);
  const blocks = sequence.blocks.filter((block) => selected.has(block.id));
  if (followers === "none" || blocks.length === 0) return { blockIds: blocks.map((block) => block.id), markerIds: [] };
  if (followers === "all") {
    const fromMs = Math.min(...blocks.map(blockStartMs));
    return {
      blockIds: sequence.blocks.filter((block) => blockStartMs(block) >= fromMs).map((block) => block.id),
      markerIds: (sequence.markers ?? []).filter((marker) => marker.atMs >= fromMs).map((marker) => marker.id),
    };
  }
  const fromOf = new Map<number, number>();
  for (const block of blocks) {
    for (const id of blockObjectIds(block)) {
      fromOf.set(id, Math.min(fromOf.get(id) ?? Infinity, blockStartMs(block)));
    }
  }
  const follows = (block: TimelineBlock) =>
    blockObjectIds(block).some((id) => blockStartMs(block) >= (fromOf.get(id) ?? Infinity));
  return {
    blockIds: sequence.blocks.filter((block) => selected.has(block.id) || follows(block)).map((block) => block.id),
    markerIds: [],
  };
};

/** 早一点、晚一点；最早的那个落在 0.1 秒的格子上，往前最多到 0 秒 */
export const moveBlocks = (
  sequence: ActionSequenceConfig,
  blockIds: readonly string[],
  deltaMs: number,
  followers: Followers = "none",
): BatchResult => {
  const { blockIds: moving, markerIds } = blocksToMove(sequence, blockIds, followers);
  const blocks = sequence.blocks.filter((block) => moving.includes(block.id));
  if (blocks.length === 0) return { ok: false, reason: "missing-block" };
  const firstMs = Math.min(...blocks.map(blockStartMs));
  const delta = snapTimeMs(firstMs + deltaMs) - firstMs;
  if (delta === 0) return done(sequence);
  const next = withTimes(sequence, new Map(blocks.map((block) => [block.id, blockStartMs(block) + delta])));
  const reason = timelineConflict(sequence, next);
  if (reason) return { ok: false, reason };
  return done(markerIds.length > 0 ? shiftMarkers(next, markerIds, delta) : next);
};

/** 分几批、各在什么时刻，从早到晚 */
export const batchTimes = (
  sequence: Pick<ActionSequenceConfig, "blocks">,
  blockIds: readonly string[],
): number[] =>
  [...new Set(sequence.blocks.filter((block) => blockIds.includes(block.id)).map(blockStartMs))].sort((a, b) => a - b);

/** 错峰拉开或收拢：第一批不动，其余按比例挪，总共错开 spanMs */
export const stretchBlocks = (
  sequence: ActionSequenceConfig,
  blockIds: readonly string[],
  spanMs: number,
): BatchResult => {
  const blocks = sequence.blocks.filter((block) => blockIds.includes(block.id));
  const times = blocks.map(blockStartMs);
  const fromMs = Math.min(...times);
  const oldMs = Math.max(...times) - fromMs;
  if (!(oldMs > 0)) return done(sequence);
  const scale = Math.max(0, spanMs) / oldMs;
  return commitTimes(
    sequence,
    new Map(blocks.map((block) => [block.id, snapTimeMs(fromMs + (blockStartMs(block) - fromMs) * scale)])),
  );
};

/** 一起到（单帧是一起走）；带上后面的时，各台后面的块跟着挪同样多 */
export const alignBlocks = (
  sequence: ActionSequenceConfig,
  blockIds: readonly string[],
  targetMs: number,
  followers: boolean,
): BatchResult => {
  const atMs = snapTimeMs(Math.max(0, targetMs));
  const selected = sequence.blocks.filter((block) => blockIds.includes(block.id));
  const shiftOf = new Map(
    selected.flatMap((block) =>
      blockObjectIds(block).map((id) => [id, { fromMs: blockStartMs(block), deltaMs: atMs - blockStartMs(block) }] as const),
    ),
  );
  const times = new Map(selected.map((block) => [block.id, atMs]));
  if (followers) {
    for (const block of sequence.blocks) {
      if (times.has(block.id)) continue;
      const shifts = new Set(
        blockObjectIds(block).flatMap((id) => {
          const shift = shiftOf.get(id);
          return shift && blockStartMs(block) > shift.fromMs ? [shift.deltaMs] : [];
        }),
      );
      // 几台共用的块要挪的量不一样：挪不了
      if (shifts.size > 1) return { ok: false, reason: "crosses-neighbor" };
      const [deltaMs = 0] = shifts;
      if (deltaMs !== 0) times.set(block.id, blockStartMs(block) + deltaMs);
    }
  }
  return commitTimes(sequence, times);
};

/** 每批默认隔多久、最多一共错开多久、离这台后一个动作至少留多久 */
const DEFAULT_BATCH_GAP_MS = 500;
const MAX_DEFAULT_SPAN_MS = 3000;
const NEXT_ACTION_ROOM_MS = 500;

/** 排先后时一共错开多久：原来错开就不变，原来一起到就按每批隔半秒，后面排不下时收短到整零点几秒 */
export const orderSpanMs = (
  sequence: ActionSequenceConfig,
  blockIds: readonly string[],
  batches: number,
): number => {
  const blocks = sequence.blocks.filter((block) => blockIds.includes(block.id));
  const times = blocks.map(blockStartMs);
  const fromMs = Math.min(...times);
  const spanMs = Math.max(...times) - fromMs;
  if (spanMs > 0 || batches < 2) return spanMs;
  const owners = new Set(blocks.flatMap(blockObjectIds));
  const nextMs = Math.min(
    ...sequence.blocks.flatMap((block) =>
      block.kind !== "instruction" && blockStartMs(block) > fromMs && blockObjectIds(block).some((id) => owners.has(id))
        ? [blockStartMs(block)]
        : [],
    ),
  );
  const room = Math.min(MAX_DEFAULT_SPAN_MS, nextMs - fromMs - NEXT_ACTION_ROOM_MS);
  const gapMs = Math.floor(room / (batches - 1) / TIME_STEP_MS) * TIME_STEP_MS;
  return Math.max(TIME_STEP_MS, Math.min(DEFAULT_BATCH_GAP_MS, gapMs)) * (batches - 1);
};

/** 谁先到：第一批的时刻不动，其余按 shares（0–1）排到 spanMs 里 */
export const orderBlocks = (
  sequence: ActionSequenceConfig,
  blockIds: readonly string[],
  shares: ReadonlyMap<number, number>,
  spanMs: number,
): BatchResult => {
  const poses = sequence.blocks.filter(
    (block): block is PoseBlock => block.kind === "pose" && blockIds.includes(block.id) && shares.has(block.objectId),
  );
  if (poses.length === 0) return done(sequence);
  const fromMs = Math.min(...poses.map((block) => block.atMs));
  return commitTimes(
    sequence,
    new Map(poses.map((block) => [block.id, snapTimeMs(fromMs + shares.get(block.objectId)! * spanMs)])),
  );
};

/** 行进波浪有自己的先后：换成按 shares 从小到大走。angleDeg 是排列方向（扫过去时才有） */
export const orderWave = (
  sequence: ActionSequenceConfig,
  blockId: string,
  shares: ReadonlyMap<number, number>,
  angleDeg = 0,
): BatchResult =>
  done(
    mapSelected(sequence, [blockId], {
      preset: (block) => {
        if (block.presetId !== "dynamic-wave") return block;
        const shareOf = (id: number) => shares.get(id) ?? 0;
        const orderedObjectIds = [...block.orderedObjectIds].sort((a, b) => shareOf(a) - shareOf(b));
        const last = orderedObjectIds.length - 1;
        const offsets = orderedObjectIds.map((id) => Math.round(shareOf(id) * last * 10000) / 10000);
        return { ...block, orderedObjectIds, layout: { angleDeg, offsets }, params: { ...block.params, direction: 1 } };
      },
    }),
  );
