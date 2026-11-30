import type { VirtualAxisId } from "../project-document-types";
import { axisMotionShape } from "./axis-motion";
import { boundaryTrapezoidKinematics, calculateMotionProfileKinematics, hasMotionBoundary, validateMotionProfile } from "./motion-profile";
import { objectAxisMotions, uncontrolledAxesOf, type ResolvedActionSequence, type ResolvedMotionSegment } from "./resolve-sequence";

export const MOTION_METRICS = ["min", "max", "speed", "accel", "decel"] as const;
export type MotionMetric = (typeof MOTION_METRICS)[number];
export type MotionOccurrence = { startMs: number; endMs: number; sourceId: string | null };
export type MetricExtremum = { value: number | null; times: MotionOccurrence[] };
export type AxisExtrema = {
  status: "ok" | "uncontrolled" | "no-data" | "single-pose" | "incomplete";
  metrics: Record<MotionMetric, MetricExtremum>;
  faults: MotionOccurrence[];
};

const emptyMetric = (): MetricExtremum => ({ value: null, times: [] });

function record(result: MetricExtremum, value: number, when: MotionOccurrence, minimum = false) {
  const delta = result.value === null ? 0 : value - result.value;
  const tolerance = Number.EPSILON * 16 * Math.max(1, Math.abs(value), Math.abs(result.value ?? 0));
  if (result.value === null || (minimum ? -delta : delta) > tolerance) {
    result.value = value;
    result.times = [{ ...when }];
    return;
  }
  if (Math.abs(delta) > tolerance) return;
  const previous = result.times.at(-1);
  if (previous && previous.endMs >= when.startMs) {
    previous.endMs = Math.max(previous.endMs, when.endMs);
  } else {
    result.times.push({ ...when });
  }
}

/** Each interval uses the parent sequence clock. Its source opens the pose, segment or owning preset/reference. */
export function collectAxisExtrema(
  resolved: ResolvedActionSequence,
  objectId: number,
  axis: VirtualAxisId,
  segments = resolved.segments.filter(segment => segment.objectId === objectId),
): AxisExtrema {
  const metrics = { min: emptyMetric(), max: emptyMetric(), speed: emptyMetric(), accel: emptyMetric(), decel: emptyMetric() };
  const result: AxisExtrema = { status: "ok", metrics, faults: [] };
  const points = resolved.posesByObject.get(objectId);
  if (!points?.length) return { ...result, status: "no-data" };
  if (uncontrolledAxesOf(resolved, objectId).includes(axis)) return { ...result, status: "uncontrolled" };
  const first = points[0]!;
  const last = points[points.length - 1]!;
  const position = (value: number, when: MotionOccurrence) => {
    record(metrics.min, value, when, true);
    record(metrics.max, value, when);
  };
  const hold = (value: number, when: MotionOccurrence) => {
    position(value, when);
    if (when.endMs > when.startMs) {
      for (const metric of [metrics.speed, metrics.accel, metrics.decel]) record(metric, 0, when);
    }
  };
  if (!segments.length) {
    position(first.pose[axis], { startMs: 0, endMs: resolved.totalMs, sourceId: first.sourceBlockId });
    return { ...result, status: "single-pose" };
  }
  hold(first.pose[axis], { startMs: 0, endMs: first.atMs, sourceId: first.sourceBlockId });
  const byKey = new Map(segments.map(segment => [segment.key, segment]));
  for (const motion of objectAxisMotions(segments, axis)) {
    const { startMs, endMs, from, to, profile } = motion;
    const parts = motion.segmentKeys.map(key => byKey.get(key)).filter((part): part is ResolvedMotionSegment => !!part);
    const interval = (start: number, end = start): MotionOccurrence => {
      const part = parts.find(segment => start < segment.endMs) ?? parts.at(-1);
      return { startMs: start, endMs: end, sourceId: part?.ownerPresetBlockId ?? part?.key ?? null };
    };
    if (endMs <= startMs || ![from, to, startMs, endMs].every(Number.isFinite)) {
      result.faults.push(interval(startMs, endMs));
      continue;
    }
    if (from === to) {
      hold(from, interval(startMs, endMs));
      continue;
    }
    const shape = profile.kind === "trapezoid" && !validateMotionProfile(profile).length &&
      profile.params.accelMs + profile.params.decelMs < motion.durationMs ? axisMotionShape(motion) : null;
    if (!shape) {
      result.faults.push(interval(startMs, endMs));
      continue;
    }
    position(from, interval(startMs));
    position(to, interval(endMs));
    const cruiseStart = startMs + shape.accelSec * 1000;
    const cruiseEnd = endMs - shape.decelSec * 1000;
    const through = hasMotionBoundary(motion);
    const kinematics = through ? boundaryTrapezoidKinematics(shape) :
      calculateMotionProfileKinematics(profile, to - from, motion.durationMs);
    const cruiseSpeed = through ? shape.cruiseSpeed : kinematics.peakVelocity;
    // Through-speed can exceed cruise speed; flat entry/exit extends the plateau to the boundary.
    record(metrics.speed, shape.startSpeed, interval(startMs, shape.startSpeed === cruiseSpeed ? cruiseStart : startMs));
    record(metrics.speed, cruiseSpeed, interval(cruiseStart, cruiseEnd));
    record(metrics.speed, shape.endSpeed, interval(shape.endSpeed === cruiseSpeed ? cruiseEnd : endMs, endMs));
    record(metrics.accel, kinematics.acceleration, interval(startMs, kinematics.acceleration === 0 ? endMs : cruiseStart));
    record(metrics.decel, kinematics.deceleration, interval(kinematics.deceleration === 0 ? startMs : cruiseEnd, endMs));
  }
  hold(last.pose[axis], { startMs: last.atMs, endMs: resolved.totalMs, sourceId: last.sourceBlockId });
  if (result.faults.length) result.status = "incomplete";
  return result;
}
