import type { ActionStartMode } from "@shared/csocket/action-data-save";
import type {
  ControlledObjectConfig,
  MotorConfig,
  VirtualAxisId,
} from "../project-document-types";
import { motionAxisIdForVirtualAxis } from "../virtual-axis-mapping";
import { ALGORITHM_SETTINGS, buildAlgorithmModels, withAlgorithmModelType } from "./algorithm-models";
import { pythonMod, type AlgorithmModel, type Hpy, type RuntimeModelState } from "./algorithm-params";
import { calculateNearestEntry, type NearestEntryResult } from "./nearest-entry";
import { pointToPointPositionAt, type AxisVad, type HpyPose } from "./nearest-start-motion";
import {
  calculateNonforcedEntry,
  entryMovePositionAt,
  type EntryMove,
  type NonforcedEntryResult,
  type NonforcedPlannedResult,
} from "./nonforced-entry";
import type { ResolvedActionSequence } from "./resolve-sequence";
import { canSetTransitionDefaults, transitionLimits } from "./transition-defaults";
import type { ActionSequenceConfig, ModelPose } from "./types";

/**
 * 启动接入：选出接入帧，并算出各成员的准备 Move 与共同准备时间。
 * - 强制：python/强制就近算法 的停稳同步准备（nearest-entry），准备参数按 modelForStart 取值。
 *   传入前改成算法类型：2 单点、3 多级升降、4 无极旋转、
 *   7 多点摆、9 XY 多点。
 * - 非强制：python/非强制就近接入.py（nonforced-entry，五模型实轴核对）。每台设备 H/P/Y 各一条准备 Move，
 *   GO 时一起下发，接入帧时位置和速度都接上帧表。模型类型与强制相同。
 * 无极旋转的 H 目标按周期取模，PLC 走最短路；预览的过渡段也按最短路转（目标换成离当前最近的像）。
 */

export type { AxisVad } from "./nearest-start-motion";

export type NearestStartInput = {
  resolved: ResolvedActionSequence;
  objects: readonly ControlledObjectConfig[];
  motors: readonly MotorConfig[];
  telemetryByObjectId: ReadonlyMap<number, HpyPose>;
  forced: boolean;
  nearest: boolean;
  /** 由接入入口决定是否使用，开了就近后手动从头开始也可以传入。 */
  transitionDefaultsByObject?: ActionSequenceConfig["transitionDefaultsByObject"];
  reverse: boolean;
  /** PLC 循环配置：0 一直循环，1 播一次 */
  loopCount: number;
  /**
   * 参考帧（ms，算法的 stopped_time_ms），只在开启就近时生效：正向只在 [参考帧, 末帧]、
   * 反向只在 [首帧, 参考帧] 里找位置最近的接入帧，结果不一定是参考帧本身。
   * 任务卡的继续 / 反向回传入停下时的 runTime。
   */
  referenceFrameMs?: number;
  /**
   * 指定接入帧（ms，算法的 use_specified_time），优先于就近和参考帧：强制正好从这一帧接入；
   * 非强制只把它当搜索起点，沿运行方向取位置最近的原关键帧，实际接入帧看结果的 targetFrameMs。
   */
  specifiedFrameMs?: number;
};

export type NearestStartAxisMove = AxisVad & {
  axis: VirtualAxisId;
  from: number;
  /** 准备结束时的位置：强制为停稳的目标；非强制为接入帧时曲线上的位置（不一定是停车点） */
  to: number;
  durationSec: number;
  /** 非强制：接入帧时这一轴的速度（有符号，单位/秒）；不为 0 时要助跑，位置没差也算要动 */
  joinVelocity?: number;
  /** 非强制：GO 时下发的准备 Move，原样给 C++；pos 是停车目标，不是接入点；设备没有的轴速度为 0（不下发） */
  entryMove?: EntryMove;
  /** 无极旋转的 H：周期（workingStroke）。entryMove.pos 是取模后的线上目标，预览按最短路回放 */
  period?: number;
};

export type NearestStartMemberPlan = {
  objectId: number;
  from: ModelPose;
  target: ModelPose;
  /** 要移动的轴；不在里面的轴准备时不动，1006 下发 0 */
  axes: NearestStartAxisMove[];
  arrivalSec: number;
  waitSec: number;
};

export type NearestStartPlan = {
  forced: boolean;
  nearest: boolean;
  direction: 1 | -1;
  startMode: ActionStartMode;
  targetFrameMs: number;
  /** 共同准备时间（GO 到接入帧），秒 */
  transitionSec: number;
  /** 1006 prepareTimeMs：共同准备时间向上取整到毫秒 */
  prepareTimeMs: number;
  /** 实际循环配置：强制轨迹曲线首尾不闭合时算法回退为 1 */
  loopCount: number;
  motorLimitScale: number | null;
  members: NearestStartMemberPlan[];
};

const AXES: readonly VirtualAxisId[] = ["v1", "v2", "v3"];

const poseOf = (values: Hpy): ModelPose => ({ v1: values[0], v2: values[1], v3: values[2] });

/** 无极旋转的 H 周期（workingStroke），按物体 id */
const rotationPeriodsOf = (models: readonly AlgorithmModel[]): Map<number, number> =>
  new Map(
    models.flatMap((model) =>
      model.model_type === 4 && model.workingStroke !== undefined ? [[model.model_id, model.workingStroke]] : [],
    ),
  );

/** 实时位置（按物体 id）：无极旋转的预览从实时读数出发，不用算法归一后的姿态 */
const livePositionsOf = (runtime: readonly RuntimeModelState[]): Map<number, Hpy> =>
  new Map(runtime.map((state) => [state.model_id, state.position_HPY]));

/** 周期上离 from 最近的像（算法的 _rotation_delta：正好半周期时取正向） */
export const nearestImage = (from: number, value: number, period: number): number => {
  let delta = pythonMod(value - from, period);
  if (delta > period / 2) delta -= period;
  return from + delta;
};

export const toNearestStartPlan = (
  result: NearestEntryResult,
  options: {
    forced: boolean;
    nearest: boolean;
    rotationPeriods?: ReadonlyMap<number, number>;
    livePositions?: ReadonlyMap<number, Hpy>;
  },
): NearestStartPlan => {
  const transitionSec = result.prepare_time_ms / 1000;
  const members = result.devices.flatMap((group) =>
    group.models.map((model): NearestStartMemberPlan => {
      const from = poseOf(model.current_HPY);
      const target = poseOf(model.target_HPY);
      // 无极旋转：算法把当前和目标按纯姿态归一（725° 记作 5°）。预览从实时读数出发，
      // 目标按算法的最短路换成离它最近的像，才不会跳变或绕远
      const period = options.rotationPeriods?.get(model.model_id);
      if (period !== undefined) {
        from.v1 = options.livePositions?.get(model.model_id)?.[0] ?? from.v1;
        target.v1 = nearestImage(from.v1, target.v1, period);
      }
      const axes = AXES.flatMap((axis, index): NearestStartAxisMove[] =>
        model.execute_HPY[index]
          ? [
              {
                axis,
                from: from[axis],
                to: target[axis],
                velocity: model.velocity_HPY[index]!,
                acceleration: model.acceleration_HPY[index]!,
                deceleration: model.deceleration_HPY[index]!,
                durationSec: transitionSec,
              },
            ]
          : [],
      );
      const moving = axes.length > 0;
      return {
        objectId: model.model_id,
        from,
        target,
        axes,
        arrivalSec: moving ? transitionSec : 0,
        waitSec: moving ? 0 : transitionSec,
      };
    }),
  );
  return {
    forced: options.forced,
    nearest: options.nearest,
    direction: result.reverse ? -1 : 1,
    startMode: options.nearest ? "nearest" : "boundary",
    targetFrameMs: result.selected_curve_time_ms,
    transitionSec,
    prepareTimeMs: result.prepare_time_ms_ceil,
    loopCount: result.effective_loop_count,
    motorLimitScale: result.motor_limit_scale,
    members,
  };
};

const firstFrameOf = (models: readonly AlgorithmModel[]): number =>
  Math.min(...models.map((model) => model.segments[0]!.start_frame));

const lastFrameOf = (models: readonly AlgorithmModel[]): number =>
  Math.max(...models.map((model) => model.segments[model.segments.length - 1]!.end_frame));

/**
 * 算法只收动作首末帧范围内的整数毫秒，超出就拒绝。PLC 上报的 runTime 可能早于第一段运动
 * （还没动就停了）或因取整略超末帧，取整后收进范围：早于首帧就从首帧起找，超出末帧按末帧。
 */
const referenceFrameIn = (models: readonly AlgorithmModel[], frameMs: number): number =>
  Math.min(Math.max(firstFrameOf(models), Math.round(frameMs)), lastFrameOf(models));

export type EntryFrames = {
  /** 正向的起点帧（算法的首帧） */
  firstMs: number;
  /** 反向的起点帧（算法的末帧，不超过序列总时长） */
  lastMs: number;
  /** 原动作段边界（各成员关键帧的并集），升序；时间轴上画刻度、点选时吸附用 */
  keyframesMs: number[];
};

/** 算法看到的接入帧范围与原关键帧，和 planNearestStart 用同一套模型 */
export const entryFramesOf = (
  input: Pick<NearestStartInput, "resolved" | "objects" | "motors" | "telemetryByObjectId">,
): EntryFrames => {
  const totalMs = Math.max(0, input.resolved.totalMs);
  const { models } = buildAlgorithmModels(input);
  if (models.length === 0) return { firstMs: 0, lastMs: totalMs, keyframesMs: [] };
  const frames = new Set<number>();
  for (const model of models) {
    for (const segment of model.segments) {
      frames.add(Math.min(segment.start_frame, totalMs));
      frames.add(Math.min(segment.end_frame, totalMs));
    }
  }
  return {
    firstMs: Math.min(firstFrameOf(models), totalMs),
    lastMs: Math.min(lastFrameOf(models), totalMs),
    keyframesMs: [...frames].sort((left, right) => left - right),
  };
};

/** 协议能表示的位置范围（int32 × 0.1）：没有行程参数的轴用它 */
const PROTOCOL_POSITION_LIMIT = 214748364.7;

/**
 * 非强制传给算法的行程：启用轴取物体运动参数的最小 / 最大位置，其它轴取协议范围。
 * 当前位置略超行程（编码器噪声、手动越位）时把这一侧放宽到当前位置，不因此拒绝准备；
 * 准备 Move 的目标和接入后的整段动作仍按行程检查。
 */
const withStroke = (
  model: AlgorithmModel,
  objects: readonly ControlledObjectConfig[],
  current: Hpy,
): AlgorithmModel => {
  const object = objects.find((item) => item.id === model.model_id);
  const lower: Hpy = [-PROTOCOL_POSITION_LIMIT, -PROTOCOL_POSITION_LIMIT, -PROTOCOL_POSITION_LIMIT];
  const upper: Hpy = [PROTOCOL_POSITION_LIMIT, PROTOCOL_POSITION_LIMIT, PROTOCOL_POSITION_LIMIT];
  AXES.forEach((axis, index) => {
    if (model.model_type === 4 && index === 0 && model.min_position_HPY && model.max_position_HPY) {
      // 无极旋转 H 是纯姿态：沿用模型的软行程，算法自己按周期把实时读数（如 725°）归一；
      // 拿原始读数放宽行程会把部分行程误当成整圈
      lower[0] = model.min_position_HPY[0];
      upper[0] = model.max_position_HPY[0];
      return;
    }
    const params = object?.enabledVirtualAxes.includes(axis)
      ? object.motionParams[motionAxisIdForVirtualAxis(axis)]
      : undefined;
    if (params && Number.isFinite(params.minAngle) && Number.isFinite(params.maxAngle)) {
      lower[index] = params.minAngle;
      upper[index] = params.maxAngle;
    }
    lower[index] = Math.min(lower[index]!, current[index]!);
    upper[index] = Math.max(upper[index]!, current[index]!);
  });
  return { ...model, min_position_HPY: lower, max_position_HPY: upper };
};

/** 算法没给出方案时的报错：说明之外附上逐轴原因（指定帧、回起点的说明里已带原因） */
const nonforcedFailure = (result: NonforcedEntryResult): Error => {
  const reasons = "reasons" in result ? result.reasons.filter((reason) => !result.message.includes(reason)) : [];
  return new Error(reasons.length > 0 ? `${result.message}：${reasons.join("；")}` : result.message);
};

const toNonforcedStartPlan = (
  result: NonforcedPlannedResult,
  options: {
    nearest: boolean;
    loopCount: number;
    objects: readonly ControlledObjectConfig[];
    rotationPeriods: ReadonlyMap<number, number>;
    livePositions?: ReadonlyMap<number, Hpy>;
  },
): NearestStartPlan => {
  const transitionSec = result.entry_lead_ms / 1000;
  const members = result.devices.map((row): NearestStartMemberPlan => {
    const from = poseOf(row.current_HPY as Hpy);
    const rotationPeriod = options.rotationPeriods.get(row.model_id);
    // 无极旋转：算法的 current_HPY 已按纯姿态归一，预览从实时读数出发
    if (rotationPeriod !== undefined) from.v1 = options.livePositions?.get(row.model_id)?.[0] ?? from.v1;
    const target = { ...from };
    const object = options.objects.find((item) => item.id === row.model_id);
    const axes = AXES.flatMap((axis, index): NearestStartAxisMove[] => {
      const move = result.entry_moves.find((item) => item.model_id === row.model_id && item.axisIndex === index);
      if (!move) return [];
      // 无极旋转：接入位置已取模，换成准备 Move 最短路上离当前最近的像
      const period = index === 0 ? rotationPeriod : undefined;
      const join = row.join_HPY[index];
      const to = join === null || join === undefined ? from[axis] : period !== undefined ? nearestImage(from[axis], join, period) : join;
      target[axis] = to;
      // 设备没有的轴：pos 填实时值，速度、加减速度填 0，C++ 不下发（算法内部为了核对给的是 0.1）
      const exists = object === undefined || object.enabledVirtualAxes.includes(axis);
      const entryMove = exists
        ? { pos: move.pos, vel: move.vel, accVel: move.accVel, decVel: move.decVel }
        : { pos: move.pos, vel: 0, accVel: 0, decVel: 0 };
      return [
        {
          axis,
          from: from[axis],
          to,
          velocity: entryMove.vel,
          acceleration: entryMove.accVel,
          deceleration: entryMove.decVel,
          durationSec: transitionSec,
          joinVelocity: row.join_velocity_HPY[index] ?? 0,
          entryMove,
          ...(period !== undefined ? { period } : {}),
        },
      ];
    });
    const moving = row.axes.some((axis) => axis.kind !== "in_place");
    return {
      objectId: row.model_id,
      from,
      target,
      axes,
      arrivalSec: moving ? transitionSec : 0,
      waitSec: moving ? 0 : transitionSec,
    };
  });
  return {
    forced: false,
    nearest: options.nearest,
    direction: result.reverse ? -1 : 1,
    startMode: options.nearest ? "nearest" : "boundary",
    targetFrameMs: result.selected_curve_time_ms,
    transitionSec,
    prepareTimeMs: Math.ceil(result.entry_lead_ms),
    loopCount: options.loopCount,
    motorLimitScale: null,
    members,
  };
};

/**
 * 只构造本次准备的参数副本。强制准备用 max_* 作为规划参数，非强制准备读 default_*，
 * 仍以 max_* 核对原帧表。未配置的模型沿用原来的准备参数（强制默认速度，其余最大值）。
 */
const modelForStart = (model: AlgorithmModel, input: NearestStartInput): AlgorithmModel => {
  const configured = input.transitionDefaultsByObject?.[model.model_id];
  const object = configured && input.objects.find((item) => item.id === model.model_id);
  if (!configured || !object || !canSetTransitionDefaults(input.resolved, object)) {
    if (input.forced) return { ...model, max_velocity_HPY: model.default_velocity_HPY };
    if (!input.transitionDefaultsByObject) return model;
    return {
      ...model,
      default_velocity_HPY: model.max_velocity_HPY,
      default_acceleration_HPY: model.max_acceleration_HPY,
      default_deceleration_HPY: model.max_deceleration_HPY,
    };
  }
  // 搭建参数可能在序列保存之后调低，接入时按当前能力取值。
  const limits = transitionLimits(model.max_velocity_HPY[0], model.max_acceleration_HPY[0]);
  const speed = Math.min(configured.speed, limits.speed);
  const acceleration = Math.min(configured.acceleration, limits.acceleration);
  const withH = (values: Hpy, h: number): Hpy => [h, values[1], values[2]];
  const velocity = withH(input.forced ? model.default_velocity_HPY : model.max_velocity_HPY, speed);
  const accel = withH(model.max_acceleration_HPY, acceleration);
  const decel = withH(model.max_deceleration_HPY, acceleration);
  return {
    ...model,
    default_velocity_HPY: velocity,
    default_acceleration_HPY: accel,
    default_deceleration_HPY: decel,
    ...(input.forced && {
      max_velocity_HPY: velocity,
      max_acceleration_HPY: accel,
      max_deceleration_HPY: decel,
    }),
  };
};

const planNonforcedStart = (
  input: NearestStartInput,
  models: AlgorithmModel[],
  runtime: RuntimeModelState[],
): NearestStartPlan => {
  const specified = input.specifiedFrameMs;
  const result = calculateNonforcedEntry({
    command: {
      trajectory_run: false,
      reverse: input.reverse,
      nearest_start: input.nearest || specified !== undefined,
      use_specified_time: specified !== undefined,
      ...(specified !== undefined ? { specified_time_ms: referenceFrameIn(models, specified) } : {}),
      stopped_time_ms:
        input.referenceFrameMs === undefined ? null : referenceFrameIn(models, input.referenceFrameMs),
      loop_count: input.loopCount,
    },
    settings: input.transitionDefaultsByObject
      ? { ...ALGORITHM_SETTINGS, entry_acceleration_source: "default" }
      : ALGORITHM_SETTINGS,
    models: models.map((model) =>
      withAlgorithmModelType(
        withStroke(model, input.objects, runtime.find((state) => state.model_id === model.model_id)!.position_HPY),
        input.objects,
      ),
    ),
    runtime: { models: runtime },
  });
  if (result.status !== "planned") throw nonforcedFailure(result);
  return toNonforcedStartPlan(result, {
    ...input,
    rotationPeriods: rotationPeriodsOf(models),
    livePositions: livePositionsOf(runtime),
  });
};

export const planNearestStart = (input: NearestStartInput): NearestStartPlan => {
  const { models, runtime } = buildAlgorithmModels(input);
  if (models.length === 0) {
    // 没有要动的成员（只有指令块）：不需要准备，从第一帧（反向末帧）开始
    return {
      forced: input.forced,
      nearest: input.nearest,
      direction: input.reverse ? -1 : 1,
      startMode: input.nearest ? "nearest" : "boundary",
      targetFrameMs: input.reverse ? input.resolved.totalMs : 0,
      transitionSec: 0,
      prepareTimeMs: 0,
      loopCount: input.loopCount,
      motorLimitScale: null,
      members: [],
    };
  }
  const startModels = models.map((model) => modelForStart(model, input));
  let plan: NearestStartPlan;
  if (!input.forced) {
    plan = planNonforcedStart(input, startModels, runtime);
  } else {
    const specified = input.specifiedFrameMs;
    const result = calculateNearestEntry({
      command: {
        trajectory_run: true,
        reverse: input.reverse,
        nearest_start: input.nearest || specified !== undefined,
        use_specified_time: specified !== undefined,
        ...(specified !== undefined ? { specified_time_ms: referenceFrameIn(models, specified) } : {}),
        stopped_time_ms:
          input.referenceFrameMs === undefined ? null : referenceFrameIn(models, input.referenceFrameMs),
        loop_count: input.loopCount,
      },
      settings: ALGORITHM_SETTINGS,
      models: startModels.map((model) => withAlgorithmModelType(model, input.objects)),
      runtime: { models: runtime },
    });
    plan = toNearestStartPlan(result, {
      ...input,
      rotationPeriods: rotationPeriodsOf(models),
      livePositions: livePositionsOf(runtime),
    });
  }
  // 整条序列只有一刻时模型向后补了 1ms，接入帧不超过序列总时长
  return { ...plan, targetFrameMs: Math.min(plan.targetFrameMs, Math.max(0, input.resolved.totalMs)) };
};

/**
 * 准备开始后 elapsedMs 时各成员的位姿。强制：所有移动轴同时停到目标；
 * 非强制：按实际下发的准备 Move 回放，到接入帧时正好接上曲线（可能还在运动）。
 */
export const nearestStartPosesAt = (
  plan: NearestStartPlan,
  elapsedMs: number,
): Map<number, ModelPose> => {
  const tSec = Math.max(0, elapsedMs) / 1000;
  const poses = new Map<number, ModelPose>();
  for (const member of plan.members) {
    const pose = { ...member.from };
    for (const move of member.axes) {
      pose[move.axis] = move.entryMove
        ? entryMovePositionAt(move.from, move.entryMove, tSec, move.period)
        : pointToPointPositionAt(move.from, move.to, move, tSec);
    }
    poses.set(member.objectId, pose);
  }
  return poses;
};
