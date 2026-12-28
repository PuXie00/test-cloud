import { decodeControlType } from "../control-type-code";
import type {
  ControlledObjectConfig,
  MotorConfig,
  VirtualAxisId,
} from "@/app/project/project-document-types";
import type { ActionSequenceConfig, ModelPose } from "./types";
import type { Hpy } from "./algorithm-params";
import { axisDelta } from "./entry-model";
import { isSequenceLooping } from "./sequence-loop";
import { entryFramesOf, planNearestStart, type NearestStartPlan } from "./nearest-start";
import type { HpyPose } from "./nearest-start-motion";
import { resolveActionSequence, type ResolvedActionSequence } from "./resolve-sequence";

export type { HpyPose } from "./nearest-start-motion";

export const AXIS_EPSILON: Record<VirtualAxisId, number> = {
  v1: 1,
  v2: 0.1,
  v3: 0.1,
};

type AxisObject = Pick<ControlledObjectConfig, "controlType">;

export const isAngleAxis = (object: AxisObject, axis: VirtualAxisId): boolean => {
  const type = decodeControlType(object.controlType);
  return axis !== "v1" || type === "continuousRotation" || type === "singlePointRotation";
};

const CLOSED_POSE_SLACK = 1e-9;

/** 单帧的规划、GO 复核和到位确认共用 1 mm / 0.1° 容差。 */
export const singleFrameAxisNear = (object: AxisObject, axis: VirtualAxisId, distance: number): boolean =>
  Math.abs(distance) <= (isAngleAxis(object, axis) ? AXIS_EPSILON.v2 : AXIS_EPSILON.v1) + CLOSED_POSE_SLACK;

export const hpyFromPositions = (
  positions: { h?: number; p?: number; y?: number } | null | undefined,
): HpyPose => ({
  h: positions?.h ?? 0,
  p: positions?.p ?? 0,
  y: positions?.y ?? 0,
});

const poseFromHpy = (pose: HpyPose): ModelPose => ({ v1: pose.h, v2: pose.p, v3: pose.y });

export type PreparedPoses = Record<number, HpyPose & { periods?: Hpy }>;

export const capturePreparedPoses = (
  objectIds: Iterable<number>,
  telemetryByObjectId: ReadonlyMap<number, HpyPose>,
  departures?: readonly { objectId: number; periods: Hpy }[],
): PreparedPoses => {
  const poses: PreparedPoses = {};
  for (const objectId of objectIds) {
    const pose = telemetryByObjectId.get(objectId) ?? { h: 0, p: 0, y: 0 };
    poses[objectId] = { h: pose.h, p: pose.p, y: pose.y };
  }
  // GO 复核和结束时的到位判定都沿用本次单帧准备的周期。
  for (const { objectId, periods } of departures ?? []) {
    const pose = poses[objectId];
    if (pose && periods.some(period => period > 0)) pose.periods = periods;
  }
  return poses;
};

export const preparedPosesMatchTelemetry = (
  prepared: PreparedPoses,
  objects: readonly (AxisObject & { id: number; enabledVirtualAxes: readonly VirtualAxisId[] })[],
  telemetryByObjectId: ReadonlyMap<number, HpyPose>,
  singleFrame = false,
): boolean => {
  for (const [idText, preparedPose] of Object.entries(prepared)) {
    const objectId = Number(idText);
    const object = objects.find((item) => item.id === objectId);
    const current = telemetryByObjectId.get(objectId) ?? { h: 0, p: 0, y: 0 };
    const enabled = object?.enabledVirtualAxes ?? (["v1", "v2", "v3"] as const);
    if (!enabledAxesMatchStart(enabled, current, poseFromHpy(preparedPose), singleFrame ? object : undefined, preparedPose.periods)) return false;
  }
  return true;
};

export const enabledAxesMatchStart = (
  enabledAxes: readonly VirtualAxisId[],
  current: HpyPose,
  target: ModelPose,
  singleFrameObject?: AxisObject,
  periods?: Hpy,
): boolean => {
  const currentPose = poseFromHpy(current);
  return enabledAxes.every((axis) => {
    const distance = currentPose[axis] - target[axis];
    if (!singleFrameObject) return Math.abs(distance) <= AXIS_EPSILON[axis] + CLOSED_POSE_SLACK;
    const period = periods?.[axis === "v1" ? 0 : axis === "v2" ? 1 : 2];
    return singleFrameAxisNear(singleFrameObject, axis, axisDelta(distance, period));
  });
};

/**
 * 位移超过 1mm / 0.1° 的准备 Move 才算真的要动；非强制带速接入（接入时速度不为 0）
 * 要先助跑，位置差再小也算要动。
 */
export const isSignificantMove = (move: {
  axis: VirtualAxisId;
  from: number;
  to: number;
  joinVelocity?: number;
}): boolean =>
  Math.abs(move.to - move.from) > AXIS_EPSILON[move.axis] + CLOSED_POSE_SLACK ||
  Math.abs(move.joinVelocity ?? 0) > 0;

/** 就近算法算出的每个准备 Move 都在 1mm / 0.1° 以内：已在接入点，不用确认过渡 */
export const planIsAtStart = (plan: NearestStartPlan): boolean =>
  plan.members.every((member) => !member.axes.some(isSignificantMove));

export type StartGateOptions = {
  nearest: boolean;
  reverse: boolean;
  /** 就近先在参考帧所在的公共段找可接入帧（任务卡继续 / 反向回传入停下时的 runTime） */
  referenceFrameMs?: number;
  /** 操作者指定的接入帧，优先于就近和参考帧；强制、非强制都正好从这一帧接入（接不上就报错） */
  specifiedFrameMs?: number;
};

export type StartGateInput = StartGateOptions & {
  /** 弹窗选择接入点会改变算法的 nearest，过渡参数仍按这次打开弹窗前的就近开关。 */
  nearestEnabled?: boolean;
  sequence: ActionSequenceConfig;
  objects: readonly ControlledObjectConfig[];
  motors: readonly MotorConfig[];
  telemetryByObjectId: ReadonlyMap<number, HpyPose>;
};

export type StartGateTiming = {
  plan: NearestStartPlan;
  transitionSeconds: number;
  programSeconds: number;
  totalSeconds: number;
};

export type StartGateResult =
  /** midCurve：不用过渡，但不是从运行方向的起点开始（就近、参考帧或指定帧落在曲线中间） */
  | { status: "at-start"; plan: NearestStartPlan; midCurve: boolean; programSeconds: number }
  | ({ status: "transition" } & StartGateTiming)
  | { status: "error"; message: string };

const errorMessage = (error: unknown, fallback: string): string =>
  error instanceof Error ? error.message : fallback;

/** 过渡结束后剩余的编程时长：正向从目标帧走到末尾，反向从目标帧倒回 0。 */
export const remainingProgramMs = (plan: NearestStartPlan, totalMs: number): number =>
  plan.direction > 0 ? Math.max(0, totalMs - plan.targetFrameMs) : Math.max(0, plan.targetFrameMs);

/** C++ / PLC 循环配置：0 一直循环，1 播一次 */
export const sequenceLoopCount = (sequence: ActionSequenceConfig): 0 | 1 =>
  isSequenceLooping(sequence) ? 0 : 1;

/**
 * 不论在不在起点都跑就近算法：它给出接入帧、准备 V/A 与共同准备时间。
 * 先按回起点算，所有准备 Move 都在容差内就是已在起点；不在起点且开了就近，再按就近算
 * （没有参考帧时就近会搜索整条动作，曲线中途回到起点位姿时可能选中中途）。
 * 在容差内的计划标为 at-start，仍保留算法的准备 Move 供下发。
 * 给了参考帧时直接从参考帧就近：曲线中途回到起点位姿时，先按回起点算会被当成从头开始。
 */
export const planStartTransition = (input: StartGateInput & { resolved: ResolvedActionSequence }): NearestStartPlan => {
  const defaults = (input.nearestEnabled ?? input.nearest) ? input.sequence.transitionDefaultsByObject : undefined;
  const planWith = (nearest: boolean, { useDefaults = true } = {}) =>
    planNearestStart({
      resolved: input.resolved,
      objects: input.objects,
      motors: input.motors,
      telemetryByObjectId: input.telemetryByObjectId,
      forced: input.sequence.trajectoryMode === true,
      nearest,
      reverse: input.reverse,
      loopCount: sequenceLoopCount(input.sequence),
      ...(useDefaults && defaults ? { transitionDefaultsByObject: defaults } : {}),
      ...(nearest && input.referenceFrameMs !== undefined
        ? { referenceFrameMs: input.referenceFrameMs }
        : {}),
      ...(input.specifiedFrameMs !== undefined ? { specifiedFrameMs: input.specifiedFrameMs } : {}),
    });
  const atStart = (plan: NearestStartPlan): NearestStartPlan => ({
    ...plan,
    nearest: input.nearest,
    startMode: "at-start",
  });

  // 指定帧不经过回起点判断：接在哪一帧由操作者定，不在起点也不改从头开始
  if (input.specifiedFrameMs !== undefined) {
    const specified = { ...planWith(true), nearest: true };
    return planIsAtStart(specified) ? { ...specified, startMode: "at-start" } : specified;
  }

  if (input.nearest && input.referenceFrameMs !== undefined) {
    const fromReference = planWith(true);
    return planIsAtStart(fromReference) ? atStart(fromReference) : fromReference;
  }

  let boundary: NearestStartPlan;
  try {
    // 先用原参数判断是否已在运行方向的起点，容差内的小位移也沿用原计划。
    boundary = planWith(false, { useDefaults: false });
  } catch (error) {
    // 回起点算不出来时，开了就近仍可以接到别的帧
    if (!input.nearest) throw error;
    const nearest = planWith(true);
    return planIsAtStart(nearest) ? atStart(nearest) : nearest;
  }
  if (planIsAtStart(boundary)) return atStart(boundary);
  if (!input.nearest) return defaults ? planWith(false) : boundary;
  const nearest = planWith(true);
  return planIsAtStart(nearest) ? atStart(nearest) : nearest;
};

/** 接入帧不是运行方向的起点（正向首帧、反向末帧）；算不出起点帧时按序列的 0 / 总时长比 */
const startsMidCurve = (
  input: StartGateInput,
  resolved: ResolvedActionSequence,
  plan: NearestStartPlan,
): boolean => {
  let startFrameMs = plan.direction > 0 ? 0 : resolved.totalMs;
  try {
    const frames = entryFramesOf({ ...input, resolved });
    startFrameMs = plan.direction > 0 ? frames.firstMs : frames.lastMs;
  } catch {
    // 模型建不起来时 plan 也算不出来，这里只是兜底
  }
  return Math.abs(plan.targetFrameMs - startFrameMs) > 0.5;
};

export const evaluateStartGate = (input: StartGateInput): StartGateResult => {
  let resolved: ResolvedActionSequence;
  try {
    resolved = resolveActionSequence(input.sequence);
  } catch (error) {
    return { status: "error", message: errorMessage(error, "动作序列无法解析") };
  }

  let plan: NearestStartPlan;
  try {
    plan = planStartTransition({ ...input, resolved });
  } catch (error) {
    return { status: "error", message: errorMessage(error, "起始位姿过渡计算失败") };
  }
  if (plan.startMode === "at-start") {
    return {
      status: "at-start",
      plan,
      midCurve: startsMidCurve(input, resolved, plan),
      programSeconds: resolved.totalMs / 1000,
    };
  }

  return {
    status: "transition",
    plan,
    transitionSeconds: plan.transitionSec,
    programSeconds: resolved.totalMs / 1000,
    totalSeconds: plan.transitionSec + remainingProgramMs(plan, resolved.totalMs) / 1000,
  };
};
