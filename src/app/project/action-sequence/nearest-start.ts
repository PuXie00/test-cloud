import type { ActionStartMode } from "@shared/csocket/action-data-save";
import type {
  ControlledObjectConfig,
  MotorConfig,
  VirtualAxisId,
} from "../project-document-types";
import { ALGORITHM_SETTINGS, buildAlgorithmModels, withAlgorithmModelType } from "./algorithm-models";
import {
  AXIS_NAMES, pythonMod, type AlgorithmModel, type Hpy, type NearestParameters, type RuntimeModelState,
} from "./algorithm-params";
import { axisDelta, axisPeriods } from "./entry-model";
import { axisMoveCommands } from "./move-commands";
import { calculateNearestEntry, forcedAxisSeconds, type NearestEntryResult } from "./nearest-entry";
import { pointToPointPositionAt, type AxisVad, type HpyPose } from "./nearest-start-motion";
import {
  calculateNonforcedEntry,
  entryMovePositionAt,
  type EntryMove,
  type NonforcedEntryResult,
  type NonforcedPlannedResult,
} from "./nonforced-entry";
import { MAX_MOVE_RATE, quantize, stagesOf, type Stages } from "./nonforced-move";
import { objectAxisMotions, type ResolvedActionSequence } from "./resolve-sequence";
import { canSetTransitionDefaults, transitionLimits } from "./transition-defaults";
import type { ActionSequenceConfig, ModelPose } from "./types";

/**
 * 启动接入：选出接入帧，并算出各成员的准备 Move 与共同准备时间。
 * 强制各轴独立到位等待，非强制同时下发一次 Move、按整数毫秒接回原表。
 * 转台 H、多点摆 Y 的预览和选帧使用同一虚轴行程周期。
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
   * 参考帧（ms，算法的 stopped_time_ms），先在停下时的公共动作段内选帧，无解再沿运行方向找。
   * 任务卡的继续 / 反向回传入停下时的 runTime。
   */
  referenceFrameMs?: number;
  /**
   * 指定接入帧（ms，算法的 use_specified_time）优先于就近和参考帧，接不上时禁止换帧。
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
  /** 线上停车目标已取模，预览从原始读数按最短路回放。 */
  period?: number;
  /** 多级升降过点配置，仅用于准备预览。 */
  stages?: Stages;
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

/** 实时位置（按物体 id）：无极旋转的预览从实时读数出发，不用算法归一后的姿态 */
const livePositionsOf = (runtime: readonly RuntimeModelState[]): Map<number, Hpy> =>
  new Map(runtime.map((state) => [state.model_id, state.position_HPY]));

/** 周期上离 from 最近的像（算法的 _rotation_delta：正好半周期时取正向） */
export const nearestImage = (from: number, value: number, period: number): number =>
  from + axisDelta(value - from, period);

export const toNearestStartPlan = (
  result: NearestEntryResult,
  options: {
    forced: boolean;
    nearest: boolean;
    rotationPeriods?: ReadonlyMap<number, Hpy>;
    livePositions?: ReadonlyMap<number, Hpy>;
  },
): NearestStartPlan => {
  const transitionSec = result.prepare_time_ms / 1000;
  const members = result.devices.flatMap((group) =>
    group.models.map((model): NearestStartMemberPlan => {
      const from = poseOf(options.livePositions?.get(model.model_id) ?? model.current_HPY);
      const target = poseOf(model.target_HPY);
      const periods = options.rotationPeriods?.get(model.model_id);
      const axes = AXES.flatMap((axis, index): NearestStartAxisMove[] => {
        const period = periods?.[index];
        if (period) target[axis] = nearestImage(from[axis], target[axis], period);
        if (!model.execute_HPY[index]) return [];
        const velocity = model.velocity_HPY[index]!;
        const acceleration = model.acceleration_HPY[index]!;
        return [{
          axis, from: from[axis], to: target[axis], velocity, acceleration,
          deceleration: model.deceleration_HPY[index]!,
          durationSec: forcedAxisSeconds(Math.abs(target[axis] - from[axis]), velocity, acceleration),
          ...(period ? { period } : {}),
        }];
      });
      const arrivalSec = Math.max(0, ...axes.map((axis) => axis.durationSec));
      return {
        objectId: model.model_id,
        from,
        target,
        axes,
        arrivalSec,
        waitSec: Math.max(0, transitionSec - arrivalSec),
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

/** 无解时保留具体的启动方式，供准备弹窗提示操作员。 */
const nonforcedFailure = (result: NonforcedEntryResult): Error => {
  if (result.status !== "infeasible") return new Error(result.message);
  const prefix = result.frame_selection_mode === "specified_frame" ? "指定帧无法接入"
    : result.frame_selection_mode === "action_boundary" ? "起点无法接入" : "沿运行方向及起点均无可执行接入方案";
  return new Error(`${prefix}：${result.message}`);
};

const toNonforcedStartPlan = (
  result: NonforcedPlannedResult,
  options: {
    nearest: boolean;
    loopCount: number;
    objects: readonly ControlledObjectConfig[];
    models: AlgorithmModel[];
  },
): NearestStartPlan => {
  const transitionSec = result.entry_lead_ms / 1000;
  const moves = new Map(result.entry_moves.map((move) => [`${move.model_id}:${move.axisIndex}`, move]));
  const members = result.devices.map((row): NearestStartMemberPlan => {
    const from = poseOf(row.current_HPY);
    const model = options.models.find((m) => m.model_id === row.model_id)!;
    const periods = axisPeriods(model, false);
    const stages = stagesOf(model);
    const target = { ...from };
    const object = options.objects.find((item) => item.id === row.model_id);
    const axes = AXES.flatMap((axis, index): NearestStartAxisMove[] => {
      const move = moves.get(`${row.model_id}:${index}`);
      if (!move) throw new Error(`模型${row.model_id}的${axis}缺少准备 Move`);
      const period = periods[index];
      const join = row.join_HPY[index]!;
      const to = period ? nearestImage(from[axis], join, period) : join;
      target[axis] = to;
      // 设备没有的轴：pos 填实时值，速度、加减速度填 0，C++ 不下发（算法内部为了核对给的是 0.1）
      const exists = object?.enabledVirtualAxes.includes(axis);
      const entryMove = exists
        ? {
            pos: move.pos, ...(move.dir === undefined ? {} : { dir: move.dir }),
            vel: move.vel, accVel: move.accVel, decVel: move.decVel,
          }
        : { pos: from[axis], vel: 0, accVel: 0, decVel: 0 };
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
          ...(period ? { period } : {}),
          ...(stages && index === 0 ? { stages } : {}),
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
    prepareTimeMs: result.entry_lead_ms,
    loopCount: options.loopCount,
    motorLimitScale: null,
    members,
  };
};

/**
 * 只修改本次准备的副本。强制选帧沿用原先的 max_velocity_HPY 口径，序列过渡优先，
 * 未配置时按搭建默认速度。非强制带速接入用最大能力，回起点用默认参数。
 */
const modelForStart = (
  model: AlgorithmModel,
  forced: boolean,
  defaults: NearestStartInput["transitionDefaultsByObject"],
): AlgorithmModel => {
  const configured = defaults?.[model.model_id];
  if (!configured) {
    if (forced) return { ...model, max_velocity_HPY: model.default_velocity_HPY };
    if (!defaults) return model;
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
  const velocity = withH(forced ? model.default_velocity_HPY : model.max_velocity_HPY, speed);
  const accel = withH(model.max_acceleration_HPY, acceleration);
  const decel = withH(model.max_deceleration_HPY, acceleration);
  return {
    ...model,
    default_velocity_HPY: velocity,
    default_acceleration_HPY: accel,
    default_deceleration_HPY: decel,
    max_velocity_HPY: velocity,
    max_acceleration_HPY: accel,
    max_deceleration_HPY: decel,
  };
};

// 过渡配置只在物体仍然只控制 H 时有效，失效配置也不应改变同组其它物体的准备参数。
const activeDefaults = (input: NearestStartInput): NearestStartInput["transitionDefaultsByObject"] => {
  if (!input.transitionDefaultsByObject) return undefined;
  const defaults: NonNullable<NearestStartInput["transitionDefaultsByObject"]> = {};
  for (const object of input.objects) {
    const configured = input.transitionDefaultsByObject[object.id];
    if (configured && canSetTransitionDefaults(input.resolved, object)) defaults[object.id] = configured;
  }
  return Object.keys(defaults).length ? defaults : undefined;
};

/** Python 只规划准备 Move。接回原表后仍按实际下发方向和设备能力校验后续指令。 */
const checkRemainingMoves = (
  input: NearestStartInput, models: AlgorithmModel[], result: NonforcedPlannedResult,
) => {
  const label = result.frame_selection_mode === "specified_frame" ? "指定帧"
    : result.frame_selection_mode === "action_boundary" ? "起点" : "就近帧";
  for (const model of models) {
    const segments = input.resolved.segments.filter((s) => s.objectId === model.model_id);
    for (const [i, axis] of AXES.entries()) {
      if (!model.follow_axes?.includes(AXIS_NAMES[i]!)) continue;
      const motions = objectAxisMotions(segments, axis);
      for (const move of axisMoveCommands(motions, { reverse: input.reverse })) {
        const before = input.reverse ? move.atMs > result.selected_curve_time_ms : move.atMs < result.selected_curve_time_ms;
        if (input.loopCount === 1 && before) continue;
        const message = `${label}无法接入：模型${model.model_id} ${AXIS_NAMES[i]}原帧表${move.atMs}ms处Move的`;
        const target = quantize(move.target);
        if (!(target >= -214748364.8 && target <= 214748364.7)) throw new Error(`${message}目标${target}超出协议范围`);
        const lower = model.min_position_HPY![i]!;
        const upper = model.max_position_HPY![i]!;
        // 转动轴的目标是累计角度，没有行程可超
        const rotary = (input.resolved.rotaryAxesByObject?.get(model.model_id) as readonly VirtualAxisId[] | undefined)?.includes(axis);
        // 没标成转动轴的转台曲线也允许连续跨零，按 0–360° 的姿态检查
        const position = model.model_type === 4 && i === 0 && model.workingStroke
          ? lower + pythonMod(target - lower, model.workingStroke)
          : target;
        if (!rotary && (position < lower - 1e-8 || position > upper + 1e-8)) {
          throw new Error(`${message}目标${target}超出行程`);
        }
        const fields = [
          ["vel", move.velocity, model.max_velocity_HPY[i]!],
          ["accVel", move.acceleration, model.max_acceleration_HPY[i]!],
          ["decVel", move.deceleration, model.max_deceleration_HPY[i]!],
        ] as const;
        for (const [key, value, maximum] of fields) {
          const rate = quantize(value);
          if (!(rate >= 0 && rate <= MAX_MOVE_RATE)) throw new Error(`${message}${key}=${rate}超出协议范围`);
          if (rate > maximum + 1e-8) throw new Error(`${message}${key}=${rate}超过最大能力${maximum}`);
        }
      }
    }
  }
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
  const defaults = activeDefaults(input);
  const startModels = models.map((model) => withAlgorithmModelType(modelForStart(model, input.forced, defaults), input.objects));
  const specified = input.specifiedFrameMs;
  const parameters: NearestParameters = {
    command: {
      trajectory_run: input.forced,
      reverse: input.reverse,
      nearest_start: input.nearest || specified !== undefined,
      use_specified_time: specified !== undefined,
      ...(specified !== undefined ? { specified_time_ms: referenceFrameIn(models, specified) } : {}),
      stopped_time_ms: input.referenceFrameMs === undefined ? null : referenceFrameIn(models, input.referenceFrameMs),
      loop_count: input.loopCount,
    },
    settings: ALGORITHM_SETTINGS,
    models: startModels,
    runtime: { models: runtime },
  };
  let plan: NearestStartPlan;
  if (input.forced) {
    plan = toNearestStartPlan(calculateNearestEntry(parameters), {
      ...input,
      rotationPeriods: new Map(startModels.map((model) => [model.model_id, axisPeriods(model, true)])),
      livePositions: livePositionsOf(runtime),
    });
  } else {
    const result = calculateNonforcedEntry(parameters);
    if (result.status !== "planned") throw nonforcedFailure(result);
    checkRemainingMoves(input, models, result);
    plan = toNonforcedStartPlan(result, { ...input, models: startModels });
  }
  // 整条序列只有一刻时模型向后补了 1ms，接入帧不超过序列总时长
  return { ...plan, targetFrameMs: Math.min(plan.targetFrameMs, Math.max(0, input.resolved.totalMs)) };
};

/**
 * 准备开始后 elapsedMs 时各成员的位姿。强制：早到的轴保持在目标；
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
        ? entryMovePositionAt(move.from, move.entryMove, tSec, move.period, move.stages)
        : pointToPointPositionAt(move.from, move.to, move, tSec);
    }
    poses.set(member.objectId, pose);
  }
  return poses;
};
