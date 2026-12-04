import { segmentPoseAt } from "@/app/project/action-sequence/evaluate-sequence";
import type {
  ResolvedActionSequence,
  ResolvedMotionSegment,
  ResolvedPosePoint,
} from "@/app/project/action-sequence/resolve-sequence";
import type { ModelPose } from "@/app/project/action-sequence/types";

/** 一条轨迹最多取这么多个样（另加区间起止）：长序列按比例放宽，不低于 100 ms */
const MAX_PATH_SAMPLES = 240;

export const motionPathSampleStepMs = (totalMs: number): number =>
  Math.max(100, Math.ceil(totalMs / MAX_PATH_SAMPLES / 100) * 100);

const lerpPose = (from: ModelPose, to: ModelPose, t: number): ModelPose => ({
  v1: from.v1 + (to.v1 - from.v1) * t,
  v2: from.v2 + (to.v2 - from.v2) * t,
  v3: from.v3 + (to.v3 - from.v3) * t,
});

/**
 * 物体某一刻的样子（同序列预览的算法）。这一段的曲线算不出来（如时长不够加减速）时
 * 按起止直线插值，供估算运动范围和定位告警轮廓使用。
 */
const objectPoseAtSafe = (
  points: readonly Pick<ResolvedPosePoint, "atMs" | "pose">[],
  segments: readonly ResolvedMotionSegment[],
  atMs: number,
): ModelPose | undefined => {
  const first = points[0];
  if (first === undefined) return undefined;
  if (atMs <= first.atMs) return { ...first.pose };
  for (const segment of segments) {
    if (atMs < segment.startMs) return { ...segment.fromPose };
    if (atMs < segment.endMs) {
      try {
        return segmentPoseAt(segment, atMs);
      } catch {
        const t = segment.durationMs > 0 ? (atMs - segment.startMs) / segment.durationMs : 1;
        return lerpPose(segment.fromPose, segment.toPose, Math.min(1, Math.max(0, t)));
      }
    }
  }
  return { ...points[points.length - 1]!.pose };
};

const segmentsByObject = (
  resolved: Pick<ResolvedActionSequence, "segments">,
): Map<number, ResolvedMotionSegment[]> => {
  const result = new Map<number, ResolvedMotionSegment[]>();
  for (const segment of resolved.segments) {
    const list = result.get(segment.objectId);
    if (list) list.push(segment);
    else result.set(segment.objectId, [segment]);
  }
  for (const list of result.values()) list.sort((left, right) => left.startMs - right.startMs);
  return result;
};

/** 这些物体按时间取样（含区间起止），算不出来的段按直线插值 */
export const sampleMotionPaths = (
  resolved: Pick<ResolvedActionSequence, "posesByObject" | "segments" | "totalMs">,
  objectIds: readonly number[],
  stepMs: number,
): Map<number, Array<{ atMs: number; pose: ModelPose }>> => {
  const segments = segmentsByObject(resolved);
  const result = new Map<number, Array<{ atMs: number; pose: ModelPose }>>();
  for (const objectId of objectIds) {
    const points = resolved.posesByObject.get(objectId) ?? [];
    const own = segments.get(objectId) ?? [];
    const times = new Set<number>([0, resolved.totalMs]);
    for (let atMs = 0; atMs < resolved.totalMs; atMs += stepMs) times.add(atMs);
    for (const segment of own) {
      times.add(segment.startMs);
      times.add(segment.endMs);
    }
    const samples: Array<{ atMs: number; pose: ModelPose }> = [];
    for (const atMs of [...times].sort((left, right) => left - right)) {
      const pose = objectPoseAtSafe(points, own, atMs);
      if (pose) samples.push({ atMs, pose });
    }
    result.set(objectId, samples);
  }
  return result;
};

/** 游标处各物体的样子（算不出来的段按直线插值） */
export const posesAtSafe = (
  resolved: Pick<ResolvedActionSequence, "posesByObject" | "segments">,
  atMs: number,
): Map<number, ModelPose> => {
  const segments = segmentsByObject(resolved);
  const result = new Map<number, ModelPose>();
  for (const [objectId, points] of resolved.posesByObject) {
    const pose = objectPoseAtSafe(points, segments.get(objectId) ?? [], atMs);
    if (pose) result.set(objectId, pose);
  }
  return result;
};
