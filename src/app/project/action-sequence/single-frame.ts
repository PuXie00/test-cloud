import { referencePlan } from "@/app/pages/console/components/action-builder/motion-profile/segment-presets";
import { decodeControlType } from "../control-type-code";
import type { ControlledObjectConfig, MotorConfig, VirtualAxisId } from "../project-document-types";
import { motionAxisIdForVirtualAxis } from "../virtual-axis-mapping";
import { defaultVadFor, maxVadFor } from "./algorithm-models";
import type { AlgorithmModel, Hpy } from "./algorithm-params";
import { axisDelta, axisPeriods } from "./entry-model";
import { AXIS_EPSILON, isAngleAxis, singleFrameAxisNear as near } from "./initial-pose-gate";
import type { NearestStartAxisMove, NearestStartMemberPlan, NearestStartPlan } from "./nearest-start";
import { forcedAxisSeconds } from "./nearest-entry";
import { quantize } from "./nonforced-move";
import { getPresetDefinition, resolvePreset } from "./preset-registry";
import { isSingleFrame } from "./single-frame-shape";
import { withTransitionDefaults } from "./transition-defaults";
import type {
  ActionSequenceConfig,
  AxisMotionProfiles,
  KeyframePose,
  ModelPose,
  MoveRates,
  PoseBlock,
} from "./types";
import {
  validateActionSequence,
  type SequenceIssue,
  type SequenceValidationContext,
} from "./validate-sequence";

/**
 * 单帧动作：每台模型只有起始帧，块的 atMs 是这台的出发时刻，起点是准备那一刻的实机位置。
 * 准备时按实机位置展开成普通的两点动作（停在原位 → 出发 → 到位），再走原来的校验、编译和下发。
 * 起点就是设备现在的位置，接入帧固定是 0、准备时间是 0，不用就近算法，也没有反向、循环和调速。
 */

export { isSingleFrame } from "./single-frame-shape";

const AXES: readonly VirtualAxisId[] = ["v1", "v2", "v3"];

export type SingleFrameTarget = {
  /** 目标写在哪个块里 */
  blockId: string;
  objectId: number;
  /** 出发时刻，从 GO 算起 */
  departMs: number;
  /** 要走到的位置；缺的轴停在原位 */
  pose: KeyframePose;
  rates?: PoseBlock["moveRates"];
};

type SequenceRates = Pick<ActionSequenceConfig, "blocks" | "transitionDefaultsByObject">;

/**
 * 这台走到起始帧用的速度，没设的轴不在里面。虚轴 1 的就是「默认过渡」（从现在的位置走到起始帧），
 * 多帧里是同一个设置；多轴模型的各轴速度「默认过渡」存不下，存在位姿上。
 */
export const moveRatesOf = (
  sequence: Pick<SequenceRates, "transitionDefaultsByObject">, objectId: number, own?: PoseBlock["moveRates"],
): NonNullable<PoseBlock["moveRates"]> => {
  const v1 = sequence.transitionDefaultsByObject?.[objectId];
  return { ...(v1 ? { v1 } : {}), ...own };
};

/** 改一台走到起始帧用的速度，rates 是各轴改完的全部设置 */
export const withMoveRates = (
  sequence: ActionSequenceConfig, blockId: string, rates: NonNullable<PoseBlock["moveRates"]>,
): ActionSequenceConfig => {
  const block = sequence.blocks.find((item): item is PoseBlock => item.kind === "pose" && item.id === blockId);
  if (!block) return sequence;
  const onlyV1 = AXES.every((axis) => (block.pose[axis] !== undefined) === (axis === "v1"));
  const { moveRates: _previous, ...rest } = block;
  const own = onlyV1 || Object.keys(rates).length === 0 ? rest : { ...rest, moveRates: rates };
  return {
    ...withTransitionDefaults(sequence, block.objectId, onlyV1 ? rates.v1 : undefined),
    blocks: sequence.blocks.map((item) => (item === block ? own : item)),
  };
};

/** 每台的目标，按出发时刻排。预设不管的轴不算目标 */
export const singleFrameTargets = (sequence: SequenceRates): SingleFrameTarget[] =>
  sequence.blocks
    .flatMap((block): SingleFrameTarget[] => {
      const ratesOf = (objectId: number, own?: PoseBlock["moveRates"]) => {
        const rates = moveRatesOf(sequence, objectId, own);
        return Object.keys(rates).length > 0 ? { rates } : {};
      };
      if (block.kind === "pose") {
        return [{
          blockId: block.id, objectId: block.objectId, departMs: block.atMs, pose: { ...block.pose },
          ...ratesOf(block.objectId, block.moveRates),
        }];
      }
      if (block.kind !== "static-preset") return [];
      const owned = getPresetDefinition(block.presetId)?.ownedAxes ?? AXES;
      return resolvePreset(block).map((point) => ({
        blockId: block.id,
        objectId: point.objectId,
        departMs: block.atMs,
        pose: Object.fromEntries(owned.map((axis) => [axis, point.pose[axis]])),
        ...ratesOf(point.objectId),
      }));
    })
    .sort((left, right) => left.departMs - right.departMs);

/** 出发表的一行：一台模型什么时候走、从哪到哪、什么时候到 */
export type SingleFrameDeparture = {
  objectId: number;
  departMs: number;
  /** 预计到位的时刻；已在位时等于出发时刻 */
  arriveMs: number;
  /** 本次有目标的全部轴，包括准备时已经在容差内的轴。to 保留编排原值。 */
  from: KeyframePose;
  to: KeyframePose;
  /** 与准备时一致的轴单位和周期，仅用于控台复核实位。 */
  controlType: ControlledObjectConfig["controlType"];
  periods: Hpy;
  /** 已在目标上，这次不走 */
  inPlace: boolean;
};

export type SingleFrameRun = {
  /** 按实机位置展开的两点动作，校验、下发、预览都用它 */
  sequence: ActionSequenceConfig;
  departures: SingleFrameDeparture[];
  /** 最后一台到位的时刻 */
  totalMs: number;
  startPlan: NearestStartPlan;
  /** 短弧跨零时，曲线保留连续角。原目标用于 Move 帧表和展开后的行程校验。 */
  moveTargets: ReadonlyMap<number, KeyframePose>;
};

export type SingleFramePlan =
  | { status: "ready"; run: SingleFrameRun }
  /** 全部已在目标上，没有要下发的运动 */
  | { status: "in-place"; departures: SingleFrameDeparture[] }
  | { status: "error"; message: string };

export type SingleFrameInput = {
  sequence: ActionSequenceConfig;
  objects: readonly ControlledObjectConfig[];
  motors: readonly MotorConfig[];
  /** 各模型的实机位置，缺的轴就是没有读数，不能当 0 */
  livePoses: ReadonlyMap<number, KeyframePose>;
  /** 给了就按展开后的动作检查行程、速度、电机超速和角度保护 */
  validation?: SequenceValidationContext;
};

/** 起点是实机读数：角度保护按这个余量放宽，免得停在行程端点时读数差一点就准备不了 */
export const MEASURED_ANGLE_SLACK_DEG = AXIS_EPSILON.v2;

/** 模轴的算法模型类型：转台走 H 的周期，多点摆的偏转走 Y 的周期 */
const MODULO_MODEL_TYPE: Partial<Record<ReturnType<typeof decodeControlType>, number>> = {
  continuousRotation: 4,
  multiPointSwing: 7,
};

const axisParams = (object: ControlledObjectConfig, axis: VirtualAxisId) =>
  object.motionParams[motionAxisIdForVirtualAxis(axis)];

/** 沿用就近算法的周期规则，0 表示非周期轴。 */
const periodsOf = (object: ControlledObjectConfig, forced: boolean): Hpy => {
  const modelType = MODULO_MODEL_TYPE[decodeControlType(object.controlType)];
  if (modelType === undefined) return [0, 0, 0];
  const bound = (key: "minAngle" | "maxAngle") => AXES.map((axis) => axisParams(object, axis)?.[key] ?? 0) as Hpy;
  return axisPeriods({
    model_id: object.id, model_type: modelType,
    min_position_HPY: bound("minAngle"), max_position_HPY: bound("maxAngle"),
  } as AlgorithmModel, forced);
};

/** 读数带圈数时换成行程里的同一姿态；直线轴原样返回 */
const inStroke = (
  object: ControlledObjectConfig, axis: VirtualAxisId, value: number, period: number, keepInRange: boolean,
): number => {
  if (!(period > 0)) return value;
  const params = axisParams(object, axis);
  // 多帧的上下限是两个不同的角度，不能把实位 360° 折成 0°。
  if (keepInRange && params && value >= params.minAngle && value <= params.maxAngle) return value;
  const min = params?.minAngle ?? 0;
  return min + (((value - min) % period) + period) % period;
};

/** 两种模式的偏转目标都按 PLC 原生周期走。没有偏转目标时，保持指令仍沿用各自的准备规则。 */
const singleFramePeriods = (object: ControlledObjectConfig, pose: KeyframePose, forced: boolean): Hpy =>
  periodsOf(object, forced || pose.v3 !== undefined);

/** 只在把连续曲线上的姿态写回造型时归圈，曲线本身不能在端点跳变。 */
export const singleFrameShapePose = (object: ControlledObjectConfig, pose: ModelPose): ModelPose => {
  const periods = periodsOf(object, true);
  const result = { ...pose };
  for (const [index, axis] of AXES.entries()) {
    result[axis] = inStroke(object, axis, pose[axis], periods[index]!, true);
  }
  return result;
};

/** 只用于准备时的提示，界面上的长度单位不在这里处理 */
const formatPosition = (object: ControlledObjectConfig, axis: VirtualAxisId, value: number): string =>
  `${Math.round(value * 10) / 10}${isAngleAxis(object, axis) ? "°" : " mm"}`;

type AxisTravel = {
  axis: VirtualAxisId;
  /** 起点：实机位置，略超行程端点时收回端点 */
  from: number;
  /** 规划终点。独立单帧的模轴沿短弧展开，引用保留编排角度 */
  to: number;
  /** 目标的原始值 */
  target: number;
  moving: boolean;
};

class SingleFrameError extends Error {}

/** measured：实机位置，模轴已换进行程 */
const axisTravel = (
  object: ControlledObjectConfig, axis: VirtualAxisId, measured: number, target: number,
  period: number,
): AxisTravel => {
  const params = axisParams(object, axis);
  const min = params?.minAngle ?? Number.NEGATIVE_INFINITY;
  const max = params?.maxAngle ?? Number.POSITIVE_INFINITY;
  const subject = `「${object.name}」`;
  if (target < min || target > max) {
    throw new SingleFrameError(`${subject}目标 ${formatPosition(object, axis, target)} 超出行程`);
  }
  if (period > 0) {
    const from = measured;
    // 两种下发方式共用同一条短弧。350° 到 10° 的强制曲线连续走到 370°，Move 仍用 10°。
    const delta = axisDelta(target - from, period);
    const to = delta === target - from ? target : from + delta;
    return { axis, from, to, target, moving: !near(object, axis, delta) };
  }
  const from = Math.min(max, Math.max(min, measured));
  if (!near(object, axis, measured - from)) {
    throw new SingleFrameError(`${subject}当前位置 ${formatPosition(object, axis, measured)} 超出行程`);
  }
  return { axis, from, to: target, target, moving: !near(object, axis, target - from) };
};

const IDLE_PROFILES: AxisMotionProfiles = {
  v1: { kind: "idle" },
  v2: { kind: "idle" },
  v3: { kind: "idle" },
};

type AxisVadTriple = [velocity: number, acceleration: number, deceleration: number];

/** 填了就用填的，不超过当前设备上限；没填用搭建默认值 */
const vadFor = (
  object: ControlledObjectConfig, motors: readonly MotorConfig[], axis: VirtualAxisId, rates?: MoveRates,
): { vad: AxisVadTriple; max: AxisVadTriple } => {
  const max = maxVadFor(object, motors, axis);
  const vad = defaultVadFor(object, axis, max);
  return rates
    ? { max, vad: [Math.min(rates.speed, max[0]), Math.min(rates.acceleration, max[1]), Math.min(rates.acceleration, max[2])] }
    : { max, vad };
};

/** 一台走多久：几根轴同时出发、同时到位，用时由最慢的那根定 */
const travelProfiles = (
  object: ControlledObjectConfig, motors: readonly MotorConfig[], target: SingleFrameTarget,
  moving: readonly AxisTravel[],
): { durationMs: number; profiles: AxisMotionProfiles } => {
  const plan = referencePlan(
    moving.map(({ axis, from, to }) => {
      const { vad, max } = vadFor(object, motors, axis, target.rates?.[axis]);
      return {
        axis,
        distance: Math.abs(to - from),
        durationMs: 0,
        profile: { kind: "idle" as const },
        limits: { defaultSpeed: vad[0], defaultAccel: vad[1], maxSpeed: max[0], maxAccel: max[1] },
      };
    }),
    "default",
  );
  if (!plan) throw new SingleFrameError(`「${object.name}」缺少可用的速度或加减速度`);
  return { durationMs: plan.durationMs, profiles: { ...IDLE_PROFILES, ...Object.fromEntries(plan.profiles) } };
};

/** 非强制 GO 时原地保持的 Move，和已在起点的多帧动作发的一样；设备没有的轴不下发 */
const holdMove = (
  object: ControlledObjectConfig, motors: readonly MotorConfig[], axis: VirtualAxisId, position: number,
): NearestStartAxisMove => {
  const exists = object.enabledVirtualAxes.includes(axis);
  const { vad } = vadFor(object, motors, axis);
  const entryMove = exists
    ? { pos: quantize(position), vel: quantize(vad[0]), accVel: quantize(vad[1]), decVel: quantize(vad[2]) }
    : { pos: position, vel: 0, accVel: 0, decVel: 0 };
  return {
    axis, from: position, to: position, durationSec: 0, joinVelocity: 0, entryMove,
    velocity: entryMove.vel, acceleration: entryMove.accVel, deceleration: entryMove.decVel,
  };
};

/**
 * 强制：曲线从实机位置开始，准备时不动。只有起点收回行程端点的那一点差要 PLC 先走完
 * （准备 Move 的 V/A 用搭建默认值），否则 GO 时位置指令会跳一下。
 */
const correctionMove = (
  object: ControlledObjectConfig, motors: readonly MotorConfig[], axis: VirtualAxisId, from: number, to: number,
): NearestStartAxisMove[] => {
  if (Math.abs(to - from) <= 1e-5) return [];
  const { vad } = vadFor(object, motors, axis);
  return [{
    axis, from, to, velocity: vad[0], acceleration: vad[1], deceleration: vad[2],
    durationSec: forcedAxisSeconds(Math.abs(to - from), vad[0], vad[1]),
  }];
};

/** 校验问题转成操作员看得懂的话；速度和变速时间都按上限排好，正常只会剩超速和角度保护 */
const issueMessage = (issue: SequenceIssue, objects: readonly ControlledObjectConfig[]): string => {
  const name = objects.find((object) => object.id === issue.objectId)?.name;
  const subject = name ? `「${name}」` : "";
  if (issue.code === "motor-overspeed" || issue.code === "angle-protection") return `${subject}${issue.message}`;
  if (issue.code === "limit-exceeded") return `${subject}超出行程`;
  return `${subject}动作校验失败，无法准备`;
};

/**
 * 以实机位置为起点算出这次怎么走。准备、预览共用。
 * 有一台算不出来就整条不准备，不能只走一部分。
 */
export const planSingleFrame = (
  input: SingleFrameInput,
  /** 展开引用时按父动作的原角度计算。前段未设定的轴才读实位。 */
  reference?: { priorPoses: ReadonlyMap<number, KeyframePose> },
): SingleFramePlan => {
  const { sequence, objects, motors, livePoses, validation } = input;
  const forced = sequence.trajectoryMode === true;
  if (!isSingleFrame(sequence)) return { status: "error", message: "不是单帧动作" };

  const blocks: PoseBlock[] = [];
  const segments: ActionSequenceConfig["segments"] = [];
  const departures: SingleFrameDeparture[] = [];
  const members: NearestStartMemberPlan[] = [];
  const moveTargets = new Map<number, KeyframePose>();
  /** 校验用：没设定的轴也按实机位置算进去，角度保护要看真实的倾角 */
  const actualAxes = new Map<number, KeyframePose>();
  let prepareSec = 0;

  try {
    for (const target of singleFrameTargets(sequence)) {
      const object = objects.find((item) => item.id === target.objectId);
      if (!object) throw new SingleFrameError(`找不到模型 ${target.objectId}`);
      const live = livePoses.get(target.objectId);
      const prior = reference?.priorPoses.get(target.objectId);
      const periods = reference ? periodsOf(object, forced) : singleFramePeriods(object, target.pose, forced);
      const measured = {} as Record<VirtualAxisId, number>;
      for (const axis of object.enabledVirtualAxes) {
        const authored = prior?.[axis];
        const value = authored ?? live?.[axis];
        if (value === undefined || !Number.isFinite(value)) {
          throw new SingleFrameError(`「${object.name}」没有实时位置，无法准备`);
        }
        measured[axis] = authored ?? inStroke(object, axis, value, periods[AXES.indexOf(axis)]!, !!reference);
      }
      const travels = object.enabledVirtualAxes.flatMap((axis) => {
        const value = target.pose[axis];
        const period = reference ? 0 : periods[AXES.indexOf(axis)]!;
        return value === undefined ? [] : [axisTravel(object, axis, measured[axis], value, period)];
      });
      const moving = travels.filter((travel) => travel.moving);
      const start: KeyframePose = Object.fromEntries(travels.map(({ axis, from }) => [axis, from]));
      actualAxes.set(object.id, { ...measured, ...start });
      const departure = {
        objectId: object.id, departMs: target.departMs, controlType: object.controlType, periods,
        from: start, to: Object.fromEntries(travels.map(({ axis, target: value }) => [axis, value])),
      };

      const ref = `${target.blockId}/${object.id}`;
      const pose = (id: string, atMs: number, value: KeyframePose): PoseBlock =>
        ({ id: `${ref}@${id}`, kind: "pose", objectId: object.id, atMs, pose: value });
      if (moving.length === 0) {
        blocks.push(pose("from", 0, start));
        departures.push({ ...departure, arriveMs: target.departMs, inPlace: true });
      } else {
        const { durationMs, profiles } = travelProfiles(object, motors, target, moving);
        const arriveMs = target.departMs + durationMs;
        if (target.departMs > 0) blocks.push(pose("hold", 0, start));
        blocks.push(
          pose("from", target.departMs, start),
          pose("to", arriveMs, { ...start, ...Object.fromEntries(moving.map(({ axis, to }) => [axis, to])) }),
        );
        segments.push({ fromRef: `${ref}@from`, toRef: `${ref}@to`, settings: { profiles } });
        departures.push({ ...departure, arriveMs, inPlace: false });
        const wrapped = moving.filter(({ to, target: value }) => to !== value);
        if (wrapped.length) moveTargets.set(object.id, Object.fromEntries(wrapped.map(({ axis, target: value }) => [axis, value])));
      }

      const at = (axis: VirtualAxisId): number => start[axis] ?? measured[axis] ?? 0;
      const axes = forced
        ? travels.flatMap(({ axis, from }) => correctionMove(object, motors, axis, measured[axis], from))
        : AXES.map((axis) => holdMove(object, motors, axis, at(axis)));
      const arrivalSec = forced ? Math.max(0, ...axes.map((axis) => axis.durationSec)) : 0;
      prepareSec = Math.max(prepareSec, arrivalSec);
      const position = { v1: at("v1"), v2: at("v2"), v3: at("v3") };
      members.push({ objectId: object.id, from: position, target: position, axes, arrivalSec, waitSec: 0 });
    }
  } catch (error) {
    return { status: "error", message: error instanceof SingleFrameError ? error.message : "单帧动作无法计算，请检查设备参数" };
  }

  if (departures.every((departure) => departure.inPlace)) return { status: "in-place", departures };

  const { transitionDefaultsByObject: _defaults, markers: _markers, ...rest } = sequence;
  const expanded: ActionSequenceConfig = { ...rest, loop: false, blocks, segments };
  if (validation) {
    const pinned = {
      ...expanded,
      blocks: blocks.map((block) => ({ ...block, pose: { ...actualAxes.get(block.objectId), ...block.pose } })),
    };
    const issue = validateActionSequence(pinned, singleFrameContext(validation, moveTargets))
      .find((entry) => entry.severity === "error");
    if (issue) return { status: "error", message: issueMessage(issue, objects) };
  }
  members.sort((left, right) => left.objectId - right.objectId);

  return {
    status: "ready",
    run: {
      sequence: expanded,
      departures,
      totalMs: Math.max(...departures.map((departure) => (departure.inPlace ? 0 : departure.arriveMs))),
      startPlan: {
        forced, nearest: false, direction: 1, startMode: "at-start", targetFrameMs: 0,
        transitionSec: prepareSec, prepareTimeMs: Math.ceil(prepareSec * 1000),
        loopCount: 1, motorLimitScale: null, members,
      },
      moveTargets,
    },
  };
};

/**
 * 展开后的动作用的校验条件：角度保护放宽一点读数误差；走短弧跨过行程端点的轴，
 * 目标的原始角度已经核对过行程，展开后的等价角度允许超出一个行程。
 */
export const singleFrameContext = <T extends SequenceValidationContext>(
  context: T,
  moveTargets: SingleFrameRun["moveTargets"],
): T => ({
  ...context,
  angleSlackDeg: MEASURED_ANGLE_SLACK_DEG,
  objects: context.objects.map((object) => {
    const wrapped = moveTargets.get(object.id);
    if (!wrapped) return object;
    const limits = { ...object.limits };
    for (const axis of AXES) {
      const limit = limits[axis];
      if (wrapped[axis] === undefined || !limit) continue;
      const span = limit.max - limit.min;
      limits[axis] = { ...limit, min: limit.min - span, max: limit.max + span };
    }
    return { ...object, limits };
  }),
});
