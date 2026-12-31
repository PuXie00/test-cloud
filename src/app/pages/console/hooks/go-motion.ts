import { planningMaxSpeed } from "@/app/pages/console/components/action-builder/timeline/timeline-data";
import { minimumMotionProfile } from "@/app/project/action-sequence/nearest-start-motion";
import { decodeControlType } from "@/app/project/control-type-code";
import { setupObjectToTimelineObject } from "@/app/project/motion-adapters";
import type {
  ControlledObjectConfig,
  MotorConfig,
  VirtualAxisId,
  VirtualAxisValues,
} from "@/app/project/project-document-types";
import {
  isRotaryAxis,
  ROTARY_AXES,
  rotaryDistance,
  rotaryTravel,
  type RotaryApproach,
  type RotaryAxisId,
} from "@/app/project/rotary-travel";

/** 「最快」不超过上限的这个比例（和动作页参考时长一样） */
export const GO_LIMIT_MARGIN = 0.95;

const AXES: readonly VirtualAxisId[] = ["v1", "v2", "v3"];

/** 一个轴搭建里设的默认速度、加速度和上限（单位/秒、单位/秒²） */
export type GoAxisLimits = {
  defaultSpeed?: number;
  defaultAccel?: number;
  maxSpeed?: number;
  maxAccel?: number;
};

/** 算 GO 要知道的物体信息；rotaryAxis 是没有行程尽头的转动轴（无极旋转、多点摆偏转） */
export type GoObjectInfo = {
  axes: Partial<Record<VirtualAxisId, GoAxisLimits>>;
  rotaryAxis?: RotaryAxisId;
};

/** 一个轴下发的速度、加速度、减速度；全 0 = 走搭建里的默认值 */
export type GoAxisVad = { velocity: number; acceleration: number; deceleration: number };

export const ZERO_GO_VAD: GoAxisVad = { velocity: 0, acceleration: 0, deceleration: 0 };

/** GO 的走法：各自默认速度 / 同时到达 / 指定时长 */
export type GoTiming =
  | { kind: "default" }
  | { kind: "sync" }
  | { kind: "duration"; durationMs: number };

const positive = (value: number | undefined): number | undefined =>
  value !== undefined && Number.isFinite(value) && value > 0 ? value : undefined;

/** 一个轴离目标还有多远：线性轴取差的绝对值；转动轴按转得少的那边算，不超过半圈 */
export const goAxisTravel = (
  axis: VirtualAxisId,
  current: number,
  target: number,
  rotaryAxis: RotaryAxisId | undefined,
): number => (axis === rotaryAxis ? rotaryDistance(current, target) : Math.abs(target - current));

/** 默认速度：速度、加减速度取搭建里的默认值，不超过上限 */
const defaultVad = (limits: GoAxisLimits): GoAxisVad | null => {
  const speed = positive(limits.defaultSpeed);
  const accel = positive(limits.defaultAccel);
  if (speed === undefined || accel === undefined) return null;
  const maxSpeed = positive(limits.maxSpeed);
  const maxAccel = positive(limits.maxAccel);
  const velocity = maxSpeed === undefined ? speed : Math.min(speed, maxSpeed);
  const acceleration = maxAccel === undefined ? accel : Math.min(accel, maxAccel);
  return { velocity, acceleration, deceleration: acceleration };
};

/** 最快：速度、加减速度都取上限的 95% */
const fastestVad = (limits: GoAxisLimits): GoAxisVad | null => {
  const maxSpeed = positive(limits.maxSpeed);
  const maxAccel = positive(limits.maxAccel);
  if (maxSpeed === undefined || maxAccel === undefined) return null;
  return {
    velocity: maxSpeed * GO_LIMIT_MARGIN,
    acceleration: maxAccel * GO_LIMIT_MARGIN,
    deceleration: maxAccel * GO_LIMIT_MARGIN,
  };
};

/** 按这组 V/A/D 从静止走到静止要几秒 */
const secondsAt = (travel: number, vad: GoAxisVad): number =>
  minimumMotionProfile(travel, vad.velocity, vad.acceleration, vad.deceleration).time;

/** 整条曲线等比例拉长：时间变成 1/k 倍，速度乘 k，加减速度乘 k² */
const scaled = (vad: GoAxisVad, k: number): GoAxisVad => ({
  velocity: vad.velocity * k,
  acceleration: vad.acceleration * k * k,
  deceleration: vad.deceleration * k * k,
});

/** 一个物体这次 GO：各轴下发的 V/A/D、按这个走法要几秒（算不出时 null） */
export type GoObjectPlan = {
  objectId: string;
  axes: Partial<Record<VirtualAxisId, GoAxisVad>>;
  /** 按默认速度要几秒；没有要动的轴为 0，没配默认速度为 null */
  defaultSeconds: number | null;
  /** 按上限 95% 最快几秒 */
  fastestSeconds: number | null;
  /** 按这次的走法要几秒 */
  seconds: number | null;
};

export type GoPlan = {
  objects: GoObjectPlan[];
  /** 全部到位要几秒；有物体算不出时 null */
  totalSeconds: number | null;
  /** 最慢的那台 */
  slowestId?: string;
  /** 同时到达 / 指定时长做不到的原因；有它时不能 GO */
  error?: string;
  /** 指定时长时最短能多快（秒） */
  shortestSeconds?: number;
};

export type GoPlanEntry = {
  objectId: string;
  target: VirtualAxisValues;
  current: VirtualAxisValues;
  approach?: RotaryApproach;
};

type AxisWork = { axis: VirtualAxisId; travel: number; limits: GoAxisLimits };

const axisWorkOf = (entry: GoPlanEntry, info: GoObjectInfo | null): AxisWork[] =>
  AXES.flatMap((axis) => {
    const target = entry.target[axis];
    const current = entry.current[axis];
    if (target === undefined || current === undefined) return [];
    const travel = axis === info?.rotaryAxis
      ? Math.abs(rotaryTravel(current, target, entry.approach))
      : Math.abs(target - current);
    return travel > 1e-9 ? [{ axis, travel, limits: info?.axes[axis] ?? {} }] : [];
  });

/** 一个轴这次怎么走：从哪到哪，按下发的或搭建默认的 V/A/D；没配速度时 vad 为 null */
export type GoAxisMove = {
  axis: VirtualAxisId;
  to: number;
  travel: number;
  vad: GoAxisVad | null;
};

/** 要动的轴各自怎么走；planned 是 planGo 给的 V/A/D，默认速度时为空 */
export const goAxisMoves = (
  entry: GoPlanEntry,
  info: GoObjectInfo | null,
  planned: GoObjectPlan["axes"] = {},
): GoAxisMove[] =>
  axisWorkOf(entry, info).map(({ axis, travel, limits }) => ({
    axis,
    to: entry.target[axis]!,
    travel,
    vad: planned[axis] ?? defaultVad(limits),
  }));

/** 全程 travel、还剩 left 时，按这组 V/A/D 到停稳还要几秒。由实际位置推算，停在半路就不会往下减 */
export const goSecondsLeft = (travel: number, left: number, vad: GoAxisVad): number => {
  const { peak, time } = minimumMotionProfile(travel, vad.velocity, vad.acceleration, vad.deceleration);
  if (left >= travel) return time;
  const braking = (peak * peak) / (2 * vad.deceleration);
  if (left <= braking) return Math.sqrt((2 * Math.max(0, left)) / vad.deceleration);
  const done = travel - left;
  if (done < (peak * peak) / (2 * vad.acceleration)) return time - Math.sqrt((2 * done) / vad.acceleration);
  return (left - braking) / peak + peak / vad.deceleration;
};

const maxOf = (values: ReadonlyArray<number | null>): number | null =>
  values.some((value) => value === null) ? null : Math.max(0, ...(values as number[]));

/**
 * 这次 GO 怎么走：各轴按走法算 V/A/D 和用时。
 * - 各自默认速度：V/A/D 下发 0（C++ 走搭建里的默认值），用时按默认值算；
 * - 同时到达：用时 = 最慢那台的默认用时，各轴把默认曲线等比例拉长到这个时间；
 * - 指定时长：比默认慢就拉长默认曲线，比默认快就拉长上限 95% 的曲线，比最快还短做不到。
 */
export const planGo = (
  entries: readonly GoPlanEntry[],
  infoOf: (objectId: string) => GoObjectInfo | null,
  timing: GoTiming,
): GoPlan => {
  const prepared = entries.map((entry) => {
    const work = axisWorkOf(entry, infoOf(entry.objectId));
    const timeOf = (pick: (limits: GoAxisLimits) => GoAxisVad | null) =>
      maxOf(
        work.map((item) => {
          const vad = pick(item.limits);
          return vad ? secondsAt(item.travel, vad) : null;
        }),
      );
    return {
      entry,
      work,
      defaultSeconds: timeOf(defaultVad),
      fastestSeconds: timeOf(fastestVad),
    };
  });

  const slowest = (key: "defaultSeconds" | "fastestSeconds") => {
    let best: (typeof prepared)[number] | undefined;
    for (const item of prepared) {
      if (item[key] !== null && (best === undefined || item[key]! > best[key]!)) best = item;
    }
    return best;
  };

  if (timing.kind === "default") {
    const objects = prepared.map((item) => ({
      objectId: item.entry.objectId,
      axes: {},
      defaultSeconds: item.defaultSeconds,
      fastestSeconds: item.fastestSeconds,
      seconds: item.defaultSeconds,
    }));
    return {
      objects,
      totalSeconds: maxOf(prepared.map((item) => item.defaultSeconds)),
      slowestId: slowest("defaultSeconds")?.entry.objectId,
    };
  }

  const missing = prepared.find((item) => item.defaultSeconds === null || item.fastestSeconds === null);
  const fastestTotal = maxOf(prepared.map((item) => item.fastestSeconds));
  const defaultTotal = maxOf(prepared.map((item) => item.defaultSeconds)) ?? 0;
  const totalSeconds = timing.kind === "sync" ? defaultTotal : timing.durationMs / 1000;
  const base = {
    totalSeconds,
    slowestId: slowest("defaultSeconds")?.entry.objectId,
    shortestSeconds: fastestTotal ?? undefined,
  };
  const noMotion = (item: (typeof prepared)[number]) => ({
    objectId: item.entry.objectId,
    axes: {},
    defaultSeconds: item.defaultSeconds,
    fastestSeconds: item.fastestSeconds,
    seconds: item.defaultSeconds,
  });
  if (missing) {
    return {
      ...base,
      objects: prepared.map(noMotion),
      error: "有物体没设默认速度或上限，只能按各自默认速度走",
    };
  }
  if (fastestTotal !== null && totalSeconds < fastestTotal - 1e-9) {
    return {
      ...base,
      objects: prepared.map(noMotion),
      error: `太短了，最短 ${(Math.ceil(fastestTotal * 10) / 10).toFixed(1)} s`,
    };
  }

  const objects = prepared.map((item) => {
    const axes: Partial<Record<VirtualAxisId, GoAxisVad>> = {};
    for (const { axis, travel, limits } of item.work) {
      const normal = defaultVad(limits)!;
      const normalSeconds = secondsAt(travel, normal);
      if (totalSeconds >= normalSeconds - 1e-9) {
        axes[axis] = scaled(normal, normalSeconds / totalSeconds);
        continue;
      }
      const fast = fastestVad(limits)!;
      axes[axis] = scaled(fast, Math.min(1, secondsAt(travel, fast) / totalSeconds));
    }
    return {
      objectId: item.entry.objectId,
      axes,
      defaultSeconds: item.defaultSeconds,
      fastestSeconds: item.fastestSeconds,
      seconds: item.work.length > 0 ? totalSeconds : 0,
    };
  });
  return { ...base, objects };
};

/** 从工程配置得到 GO 要的物体信息：默认速度、加速度、上限（同时间轴物体），哪根是转动轴 */
export const goObjectInfoFromSetup = (
  object: ControlledObjectConfig,
  motors: readonly MotorConfig[],
): GoObjectInfo => {
  const timeline = setupObjectToTimelineObject(object, motors);
  const axes: Partial<Record<VirtualAxisId, GoAxisLimits>> = {};
  for (const axis of timeline.enabledAxes ?? []) {
    const maxSpeed = planningMaxSpeed(timeline, axis);
    const minAccelTime = timeline.minAccelTimeByAxis?.[axis];
    axes[axis] = {
      defaultSpeed: timeline.defaultSpeedByAxis?.[axis],
      defaultAccel: timeline.defaultAccelByAxis?.[axis],
      maxSpeed,
      maxAccel:
        maxSpeed !== undefined && minAccelTime !== undefined && minAccelTime > 0
          ? maxSpeed / minAccelTime
          : undefined,
    };
  }
  const controlType = decodeControlType(object.controlType);
  const rotaryAxis = ROTARY_AXES.find((axis) => isRotaryAxis(controlType, axis));
  return { axes, ...(rotaryAxis ? { rotaryAxis } : {}) };
};
