import { decodeControlType } from "../control-type-code";
import type { ProjectDocument } from "../project-document-types";
import {
  isRotaryAxis,
  ROTARY_AXES,
  SHORTEST,
  wrapTurn,
  type RotaryAxisId,
} from "../rotary-travel";
import { reconcileSegmentConfigs, resolveActionSequence } from "./resolve-sequence";
import type { ActionSequenceConfig, PoseBlock, TimelineBlock } from "./types";

/** 按物体 id 取它的转动轴；不是转动的模型不在里面 */
export type RotaryAxesByObject = ReadonlyMap<number, RotaryAxisId>;

type Setup = Pick<ProjectDocument["setup"], "controlledObjects">;

const rotaryAxesCache = new WeakMap<Setup["controlledObjects"], RotaryAxesByObject>();

export const rotaryAxesOfSetup = ({ controlledObjects }: Setup): RotaryAxesByObject => {
  const cached = rotaryAxesCache.get(controlledObjects);
  if (cached) return cached;
  const result = new Map<number, RotaryAxisId>();
  for (const object of controlledObjects) {
    const controlType = decodeControlType(object.controlType);
    const axis = ROTARY_AXES.find((item) => isRotaryAxis(controlType, item));
    if (axis) result.set(object.id, axis);
  }
  rotaryAxesCache.set(controlledObjects, result);
  return result;
};

const withPoseApproach = (block: PoseBlock, axis: RotaryAxisId | undefined): PoseBlock => {
  const value = axis && block.pose[axis];
  if (axis === undefined || value === undefined) {
    if (!block.approach) return block;
    const { approach: _removed, ...rest } = block;
    return rest;
  }
  const wrapped = wrapTurn(value);
  const approach = block.approach?.[axis];
  if (wrapped === value && approach && Object.keys(block.approach!).length === 1) return block;
  return {
    ...block,
    pose: wrapped === value ? block.pose : { ...block.pose, [axis]: wrapped },
    approach: { [axis]: approach ?? SHORTEST },
  };
};

const withBlockApproaches = (blocks: TimelineBlock[], axes: RotaryAxesByObject): TimelineBlock[] => {
  let changed = false;
  const next = blocks.map((block): TimelineBlock => {
    let updated: TimelineBlock = block;
    if (block.kind === "pose") {
      updated = withPoseApproach(block, axes.get(block.objectId));
    } else if (block.kind === "sequence-ref") {
      const inner = withBlockApproaches(block.content.blocks, axes);
      if (inner !== block.content.blocks) updated = { ...block, content: { ...block.content, blocks: inner } };
    }
    if (updated !== block) changed = true;
    return updated;
  });
  return changed ? next : blocks;
};

/**
 * 转动轴的位姿都带上“怎么转过来”，角度收进 0–360°；不是转动轴的去掉这一项。
 * 新加的位姿、改了模型类型、AI 写进来的都经过这里，解析时才认得出转动轴。没有要改的原样返回。
 */
export const withRotaryApproaches = (
  sequence: ActionSequenceConfig,
  axes: RotaryAxesByObject,
): ActionSequenceConfig => {
  const blocks = withBlockApproaches(sequence.blocks, axes);
  if (blocks === sequence.blocks) return sequence;
  const next = { ...sequence, blocks };
  try {
    // 转角跟着变了，原来在动的区间可能不动了（或反过来），已有的曲线设置要对上
    const saved = new Set(sequence.segments.map((segment) => `${segment.fromRef}=>${segment.toRef}`));
    const segments = reconcileSegmentConfigs(resolveActionSequence(next).segments, sequence.segments)
      .filter((segment) => saved.has(`${segment.fromRef}=>${segment.toRef}`));
    return { ...next, segments };
  } catch {
    return next;
  }
};

/** 整个工程的动作都补上；没有要改的返回同一个对象 */
export const documentWithRotaryApproaches = <T extends Pick<ProjectDocument, "setup" | "motion">>(document: T): T => {
  const axes = rotaryAxesOfSetup(document.setup);
  let changed = false;
  const actionSequences = document.motion.actionSequences.map((sequence) => {
    const next = withRotaryApproaches(sequence, axes);
    if (next !== sequence) changed = true;
    return next;
  });
  return changed ? { ...document, motion: { ...document.motion, actionSequences } } : document;
};
