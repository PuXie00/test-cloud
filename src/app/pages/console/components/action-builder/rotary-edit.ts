import {
  resolveActionSequence,
  type ResolvedActionSequence,
  type ResolvedPosePoint,
} from "@/app/project/action-sequence/resolve-sequence";
import type { ActionSequenceConfig, PoseBlock } from "@/app/project/action-sequence/types";
import { roundProjectCoordinate } from "@/app/project/project-quantity";
import { rotaryDistance, rotaryTravel, splitTravel, wrapTurn, type RotaryAxisId } from "@/app/project/rotary-travel";

/**
 * 动作页改转动轴的位姿：加减角度、3D 里拖着转，改的是“从上一个位姿一共转多少”，
 * 转过半圈、整圈时方向和圈数跟着变，不会跳回短弧。
 */

const resolveOrNull = (sequence: ActionSequenceConfig): ResolvedActionSequence | null => {
  try {
    return resolveActionSequence(sequence);
  } catch {
    return null;
  }
};

/** 这台物体转动轴上设了值的点，按时间排 */
const turnPoints = (resolved: ResolvedActionSequence, objectId: number, axis: RotaryAxisId): ResolvedPosePoint[] =>
  (resolved.posesByObject.get(objectId) ?? []).filter((point) => !point.unsetAxes?.includes(axis));

const axisOf = (block: PoseBlock): RotaryAxisId | undefined =>
  (Object.keys(block.approach ?? {}) as RotaryAxisId[]).find((axis) => block.pose[axis] !== undefined);

const withTurn = (block: PoseBlock, axis: RotaryAxisId, from: number, travel: number): PoseBlock => {
  const { target, approach } = splitTravel(from, travel);
  return {
    ...block,
    pose: { ...block.pose, [axis]: wrapTurn(roundProjectCoordinate(target)) },
    approach: { ...block.approach, [axis]: approach },
  };
};

/** 选中的转动位姿从哪转来：上一个设了角度的点；第一个没有。cumulative 是曲线上的累计角度 */
export const turnOriginOf = (
  resolved: ResolvedActionSequence,
  block: PoseBlock,
): { axis: RotaryAxisId; from: number; travel: number; durationMs: number } | null => {
  const axis = axisOf(block);
  if (!axis) return null;
  const points = turnPoints(resolved, block.objectId, axis);
  const index = points.findIndex((point) => point.sourceBlockId === block.id);
  if (index <= 0) return null;
  const [previous, own] = [points[index - 1]!, points[index]!];
  return {
    axis,
    from: wrapTurn(previous.pose[axis]),
    travel: own.pose[axis] - previous.pose[axis],
    durationMs: own.atMs - previous.atMs,
  };
};

/**
 * 各位姿转动轴加这么多度（带正负，按数值）。前一个位姿也在加的，两边一起走，中间转多少不变。
 * 不是转动轴的块不动。
 */
export const shiftRotaryPoses = (
  sequence: ActionSequenceConfig,
  deltas: ReadonlyMap<string, number>,
): ActionSequenceConfig => {
  if (deltas.size === 0) return sequence;
  const resolved = resolveOrNull(sequence);
  if (!resolved) return sequence;
  const deltaOf = (id: string | null | undefined) => (id ? deltas.get(id) ?? 0 : 0);
  let changed = false;
  const blocks = sequence.blocks.map((block) => {
    const delta = deltaOf(block.id);
    if (block.kind !== "pose" || delta === 0) return block;
    const axis = axisOf(block);
    if (!axis) return block;
    const points = turnPoints(resolved, block.objectId, axis);
    const index = points.findIndex((point) => point.sourceBlockId === block.id);
    changed = true;
    const target = { ...block, pose: { ...block.pose, [axis]: wrapTurn(roundProjectCoordinate(block.pose[axis]! + delta)) } };
    if (index <= 0) return target;
    const previous = points[index - 1]!;
    const before = deltaOf(previous.sourceBlockId);
    if (before === delta) return target;
    const travel = points[index]!.pose[axis] - previous.pose[axis] + delta - before;
    return withTurn(block, axis, previous.pose[axis] + before, travel);
  });
  return changed ? { ...sequence, blocks } : sequence;
};

/** 差这么点当作还在原来的曲线上 */
const ON_CURVE_DEGREES = 0.1;

/**
 * 在一段转动的中间加了位姿：原来一共转多少，拆到前后两段，路线不变。
 * before 是加之前的动作；新位姿的角度不在原来曲线上（比如取了当前位置）的不管，走短弧过去。
 */
export const splitTurnAtPose = (
  before: ActionSequenceConfig,
  after: ActionSequenceConfig,
  blockId: string,
  /** 原曲线在这一刻的累计角度 */
  valueAt: (resolved: ResolvedActionSequence, objectId: number, axis: RotaryAxisId, atMs: number) => number | undefined,
): ActionSequenceConfig => {
  const resolved = resolveOrNull(before);
  const added = after.blocks.find((block): block is PoseBlock => block.kind === "pose" && block.id === blockId);
  const axis = added && (["v1", "v3"] as const).find((item) =>
    resolved?.rotaryAxesByObject?.get(added.objectId)?.includes(item) && added.pose[item] !== undefined);
  if (!resolved || !added || !axis) return after;
  const points = turnPoints(resolved, added.objectId, axis);
  const nextIndex = points.findIndex((point) => point.atMs > added.atMs);
  if (nextIndex <= 0) return after;
  const [previous, next] = [points[nextIndex - 1]!, points[nextIndex]!];
  const value = valueAt(resolved, added.objectId, axis, added.atMs);
  if (value === undefined || rotaryDistance(value, added.pose[axis]!) > ON_CURVE_DEGREES) return after;
  const first = value - previous.pose[axis];
  const rest = next.pose[axis] - value;
  return {
    ...after,
    blocks: after.blocks.map((block) => {
      if (block.kind !== "pose") return block;
      if (block.id === blockId) return withTurn(block, axis, previous.pose[axis], first);
      if (block.id === next.sourceBlockId) {
        const kept = block.approach?.[axis];
        // 剩下的正好还是原来的写法就不动
        if (Math.abs(rotaryTravel(value, next.pose[axis], kept) - rest) < ON_CURVE_DEGREES) return block;
        return { ...block, approach: { ...block.approach, [axis]: splitTravel(value, rest).approach } };
      }
      return block;
    }),
  };
};
