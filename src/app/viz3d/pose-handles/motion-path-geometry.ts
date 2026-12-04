import type { Matrix } from "@babylonjs/core/Maths/math.vector";
import type { SceneObjectConfig, Vec3 } from "../types";
import {
  poseWorldMatrix,
  toFullAxisValues,
  transformPoint,
  type PoseKinematics,
} from "./pose-handle-kinematics";
import type { MotionPathSample } from "./motion-path-types";

/** 父物体运动枢轴的世界矩阵：给了时刻按父物体那一刻的姿态，null 取父物体现在的样子 */
export type ParentFrameAt = (atMs: number | null) => Matrix | null;

/** 尺寸盒 8 个角：下标按位 x(1)、y(2)、z(4) 取正负 */
export const boxCornersOf = (input: PoseKinematics): Vec3[] => {
  const frame = poseWorldMatrix(input);
  const { w, h, d } = input.config.dimensions;
  return Array.from({ length: 8 }, (_, index) =>
    transformPoint(frame, {
      x: ((index & 1 ? 1 : -1) * w) / 2,
      y: ((index & 2 ? 1 : -1) * h) / 2,
      z: ((index & 4 ? 1 : -1) * d) / 2,
    }),
  );
};

/** 尺寸盒的 12 条棱（角的下标对） */
export const BOX_EDGES: ReadonlyArray<readonly [number, number]> = (() => {
  const edges: Array<[number, number]> = [];
  for (let index = 0; index < 8; index += 1) {
    for (const bit of [1, 2, 4]) {
      const other = index ^ bit;
      if (index < other) edges.push([index, other]);
    }
  }
  return edges;
})();

/** 世界包围盒（米） */
export type MotionRangeBounds = { min: Vec3; max: Vec3 };

/** 一台物体按这些取样的姿态扫过的范围：每个取样时尺寸盒 8 个角的包围盒 */
export const motionRangeOf = (
  samples: readonly MotionPathSample[],
  config: SceneObjectConfig,
  parentFrameAt: ParentFrameAt,
): MotionRangeBounds | null => {
  if (!config.kinematics || samples.length === 0) return null;
  const min = { x: Infinity, y: Infinity, z: Infinity };
  const max = { x: -Infinity, y: -Infinity, z: -Infinity };
  for (const sample of samples) {
    const corners = boxCornersOf({
      config,
      values: toFullAxisValues(sample.values),
      parentWorld: parentFrameAt(sample.atMs),
    });
    for (const corner of corners) {
      min.x = Math.min(min.x, corner.x);
      min.y = Math.min(min.y, corner.y);
      min.z = Math.min(min.z, corner.z);
      max.x = Math.max(max.x, corner.x);
      max.y = Math.max(max.y, corner.y);
      max.z = Math.max(max.z, corner.z);
    }
  }
  return Number.isFinite(min.x) ? { min, max } : null;
};
