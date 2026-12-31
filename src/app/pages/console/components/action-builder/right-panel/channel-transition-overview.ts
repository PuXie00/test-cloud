import type { ResolvedActionSequence, ResolvedMotionSegment } from "@/app/project/action-sequence/resolve-sequence";
import type { VirtualAxisId } from "@/app/project/project-document-types";
import {
  axisDurationMs,
  axisHasWarning,
  maxAccelerationOf,
  resolveEnabledAxes,
  tryKinematics,
} from "../motion-profile/motion-profile-status";
import { sharedReferencePlan } from "../motion-profile/segment-presets";
import type { SegmentRetimeWrite } from "../sequence-ops";
import type { ControlledObject } from "../timeline/timeline-data";
import { segmentEditContext } from "./segment-editor";
import { segmentRampAxes, type RampAxis } from "./segment-retime";

type ObjectOf = (objectId: number) => ControlledObject | undefined;

/** 总览里的一行：一个模型在这段过渡里最吃紧的轴（峰值速度占上限最多的那一根）。 */
export type TransitionModelRow = {
  objectId: number;
  /** 没有在动的轴时为 undefined（首尾同位） */
  axis?: VirtualAxisId;
  movingAxes: VirtualAxisId[];
  distance: number;
  peakVelocity?: number;
  maxVelocity?: number;
  acceleration?: number;
  maxAcceleration?: number;
  /** 按「最快」（速度和加减速度取上限 95%）这一台最短要多久；没绑电机、没配速度上限或最短加速时间时为 null */
  fastestMs: number | null;
  warning: boolean;
  /** 「最快」时长由它决定：这段过渡不能比它更短 */
  bottleneck: boolean;
};

const rowOf = (segment: ResolvedMotionSegment | undefined, objectId: number, objectOf: ObjectOf): TransitionModelRow => {
  if (!segment) return { objectId, movingAxes: [], distance: 0, fastestMs: null, warning: false, bottleneck: false };
  const object = objectOf(objectId);
  const { profiles, axisContext } = segmentEditContext(segment, object);
  const movingAxes = resolveEnabledAxes(axisContext.enabledAxes)
    .filter((axis) => Math.abs(axisContext.travel[axis] ?? 0) > 0);
  let row: TransitionModelRow = {
    objectId, movingAxes, distance: 0, bottleneck: false,
    fastestMs: object?.motorless
      ? null
      : (sharedReferencePlan(segmentRampAxes(segment, object), "fastest")?.durationMs ?? null),
    warning: movingAxes.some((axis) => axisHasWarning(axis, profiles, axisContext)),
  };
  let worst = Number.NEGATIVE_INFINITY;
  for (const axis of movingAxes) {
    const distance = Math.abs(axisContext.travel[axis] ?? 0);
    const kinematics = tryKinematics(profiles[axis], distance, axisDurationMs(axisContext, axis), axisContext.boundaryByAxis?.[axis]);
    const maxVelocity = axisContext.maxSpeedByAxis?.[axis];
    const load = kinematics && maxVelocity ? kinematics.peakVelocity / maxVelocity : -1;
    if (load <= worst) continue;
    worst = load;
    row = {
      ...row, axis, distance, maxVelocity, maxAcceleration: maxAccelerationOf(axis, axisContext),
      peakVelocity: kinematics?.peakVelocity,
      acceleration: kinematics ? Math.max(kinematics.acceleration, kinematics.deceleration) : undefined,
    };
  }
  return row;
};

/** 这段过渡里有没绑电机的模型在动：不知道它最快能多快，整段不能按「最快」走 */
export const hasMotorlessMotion = (resolved: ResolvedActionSequence, objectOf: ObjectOf): boolean =>
  resolved.segments.some((segment) => {
    const object = objectOf(segment.objectId);
    return object?.motorless === true && segmentRampAxes(segment, object).length > 0;
  });

/** 按模型编号排，同位的模型也列出；共用时长下「最快」最长的那台标为瓶颈，有没绑电机的在动时不知道是谁，不标。 */
export function transitionModelRows(
  resolved: ResolvedActionSequence,
  objectIds: readonly number[],
  objectOf: ObjectOf,
): TransitionModelRow[] {
  const rows = [...new Set(objectIds)].sort((a, b) => a - b)
    .map((objectId) => rowOf(resolved.segments.find((segment) => segment.objectId === objectId), objectId, objectOf));
  if (hasMotorlessMotion(resolved, objectOf)) return rows;
  const slowest = rows.reduce<TransitionModelRow | undefined>((best, row) =>
    row.fastestMs !== null && (!best || row.fastestMs > best.fastestMs!) ? row : best, undefined);
  return rows.map((row) => (row === slowest && rows.filter((item) => item.axis).length > 1 ? { ...row, bottleneck: true } : row));
}

/**
 * 「最快」作用于整段过渡：所有模型共用的最短时长（取各台最快里最长的），
 * 决定时长的那根轴按上限 95% 走，其它轴把各自的最快曲线等比放慢。有模型没绑电机、没配速度上限或最短加速时间时为 null。
 */
export function transitionFastestPlan(
  resolved: ResolvedActionSequence,
  objectOf: ObjectOf,
): { durationMs: number; writes: SegmentRetimeWrite[] } | null {
  if (hasMotorlessMotion(resolved, objectOf)) return null;
  const axes = resolved.segments.flatMap((segment) =>
    segmentRampAxes(segment, objectOf(segment.objectId)).map((axis): RampAxis & { segment: ResolvedMotionSegment } =>
      ({ ...axis, segment })));
  const plan = sharedReferencePlan(axes, "fastest");
  if (!plan) return null;
  return {
    durationMs: plan.durationMs,
    writes: [...plan.profiles].map(([{ segment, axis }, profile]) => ({
      objectId: segment.objectId, fromRef: segment.fromRef, toRef: segment.toRef, axis, profile,
      durationMs: plan.durationMs,
    })),
  };
}
