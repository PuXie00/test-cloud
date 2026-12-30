import type { VirtualAxisId } from "../project-document-types";
import { rotaryDistance, type RotaryAxisId } from "../rotary-travel";
import { resolveActionSequence, type ResolvedActionSequence } from "./resolve-sequence";
import type { ActionSequenceConfig, ModelPose } from "./types";

export const SEQUENCE_LOOP_DISABLED_HINT = "起点与终点位姿不一致，无法循环";

const V1_EPS_MM = 1;
const ANGLE_EPS_DEG = 0.1;
const CLOSED_POSE_SLACK = 1e-9;

const AXES: readonly VirtualAxisId[] = ["v1", "v2", "v3"];

/** 转动轴转过整圈后朝向相同，也算接上 */
export const posesAreClosed = (
  start: ModelPose,
  end: ModelPose,
  rotaryAxes: readonly RotaryAxisId[] = [],
): boolean =>
  AXES.every((axis) => {
    const rotary = (rotaryAxes as readonly VirtualAxisId[]).includes(axis);
    const distance = rotary ? rotaryDistance(start[axis], end[axis]) : Math.abs(start[axis] - end[axis]);
    return distance <= (axis === "v1" ? V1_EPS_MM : ANGLE_EPS_DEG) + CLOSED_POSE_SLACK;
  });

export const sequencePathIsClosed = (resolved: ResolvedActionSequence): boolean => {
  if (resolved.posesByObject.size === 0) return false;
  for (const [objectId, poses] of resolved.posesByObject) {
    const first = poses[0];
    const last = poses[poses.length - 1];
    if (first === undefined || last === undefined) return false;
    if (!posesAreClosed(first.pose, last.pose, resolved.rotaryAxesByObject?.get(objectId))) return false;
  }
  return true;
};

export const actionSequencePathIsClosed = (sequence: ActionSequenceConfig): boolean => {
  try {
    return sequencePathIsClosed(resolveActionSequence(sequence));
  } catch {
    return false;
  }
};

export const isSequenceLooping = (sequence: ActionSequenceConfig): boolean => sequence.loop === true;

/** 首尾位姿对不上时关掉循环 */
export const reconcileSequenceLoop = (sequence: ActionSequenceConfig): ActionSequenceConfig =>
  sequence.loop !== true || actionSequencePathIsClosed(sequence) ? sequence : { ...sequence, loop: false };
