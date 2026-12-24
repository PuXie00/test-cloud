import type { PresetShape, Vec3 } from "../types";
import {
  circleLoop,
  rectangleLoop,
  regularPolygonLoop,
  resolvePresetGeometry,
  type Dimensions,
  type HoleDimensions,
  type Point2D,
} from "./PresetGeometry";

const SPHERE_OUTLINE_SEGMENTS = 64;

/** 虚线里实线占的比例 */
const DASH_RATIO = 0.58;

/** 圆：顶面、底面各一圈，首尾相接 */
const circlePaths = (diameter: number, height: number, segments: number): Vec3[][] => {
  const loop = circleLoop(diameter / 2, segments);
  return [height / 2, -height / 2].map((y) => [...loop, loop[0]!].map(({ x, z }) => ({ x, y, z })));
};

/** 有棱角的柱体：每条棱单独一段，连成折线的话粗线在直角处会变形 */
const prismPaths = (loop: readonly Point2D[], height: number): Vec3[][] => {
  const half = height / 2;
  return loop.flatMap((point, index) => {
    const next = loop[(index + 1) % loop.length]!;
    return [
      [{ ...point, y: half }, { ...next, y: half }],
      [{ ...point, y: -half }, { ...next, y: -half }],
      [{ ...point, y: -half }, { ...point, y: half }],
    ];
  });
};

export const boxOutlinePaths = ({ w, h, d }: Dimensions): Vec3[][] => prismPaths(rectangleLoop(w, d), h);

/** 预设形状的棱线（物体局部坐标，米）。球没有棱，画三个互相垂直的大圆 */
export const presetOutlinePaths = (
  shape: PresetShape,
  dimensions: Dimensions,
  hole?: HoleDimensions,
): Vec3[][] => {
  const descriptor = resolvePresetGeometry(shape, dimensions, hole);
  switch (descriptor.kind) {
    case "box": {
      const { width, height, depth } = descriptor.params;
      return boxOutlinePaths({ w: width, h: height, d: depth });
    }
    case "cylinder": {
      const { diameterTop, height, tessellation } = descriptor.params;
      return circlePaths(diameterTop, height, tessellation);
    }
    case "annulus": {
      const { outerDiameter, innerDiameter, height, segments } = descriptor.params;
      return [
        ...circlePaths(outerDiameter, height, segments),
        ...(innerDiameter > 0 ? circlePaths(innerDiameter, height, segments) : []),
      ];
    }
    case "frame": {
      const { outerWidth, outerDepth, innerWidth, innerDepth, height } = descriptor.params;
      return [
        ...prismPaths(rectangleLoop(outerWidth, outerDepth), height),
        ...(innerWidth > 0 && innerDepth > 0 ? prismPaths(rectangleLoop(innerWidth, innerDepth), height) : []),
      ];
    }
    case "prism": {
      const { acrossFlats, height, sides } = descriptor.params;
      return prismPaths(regularPolygonLoop(acrossFlats, sides), height);
    }
    case "sphere": {
      const [level] = circlePaths(descriptor.params.diameter, 0, SPHERE_OUTLINE_SEGMENTS);
      return [
        level!,
        level!.map(({ x, z }) => ({ x, y: z, z: 0 })),
        level!.map(({ x, z }) => ({ x: 0, y: x, z })),
      ];
    }
  }
};

/** 一段实线加一个空档有多长（米）：跟着物体大小走，大小物体的长棱都能数出几段 */
const dashPeriod = ({ w, h, d }: Dimensions): number => Math.min(0.5, Math.max(0.1, Math.max(w, h, d) / 9));

/** 沿折线从 from 走到 to 的那一截；offsets 是每个点离起点的路程 */
const slicePath = (path: readonly Vec3[], offsets: readonly number[], from: number, to: number): Vec3[] => {
  const pointAt = (distance: number): Vec3 => {
    const found = offsets.findIndex((offset) => offset >= distance);
    const end = found < 0 ? path.length - 1 : Math.max(1, found);
    const [a, b] = [path[end - 1]!, path[end]!];
    const span = offsets[end]! - offsets[end - 1]!;
    const t = span > 0 ? Math.min(1, (distance - offsets[end - 1]!) / span) : 0;
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t };
  };
  // 离两头太近的拐点不要：两点几乎重合时粗线会画坏
  const between = path.filter((_, index) => offsets[index]! > from + 1e-6 && offsets[index]! < to - 1e-6);
  return [pointAt(from), ...between, pointAt(to)];
};

/**
 * 把棱线切成虚线。两个点的是一条棱，两头都落在实线上，拐角才看得清；
 * 多个点的是首尾相接的圈，以空档收尾，接缝处不会连成长长一段。
 */
export const dashedPaths = (paths: readonly Vec3[][], size: Dimensions): Vec3[][] => {
  const wanted = dashPeriod(size);
  return paths.flatMap((path) => {
    const offsets = [0];
    for (const [index, { x, y, z }] of path.slice(1).entries()) {
      const from = path[index]!;
      offsets.push(offsets[index]! + Math.hypot(x - from.x, y - from.y, z - from.z));
    }
    const total = offsets.at(-1)!;
    const closed = path.length > 2;
    const count = Math.max(1, Math.round(total / wanted + (closed ? 0 : 1 - DASH_RATIO)));
    // 段数取整后，把每段微调到正好铺满
    const period = total / (closed ? count : count - 1 + DASH_RATIO);
    return Array.from({ length: count }, (_, index) =>
      slicePath(path, offsets, index * period, (index + DASH_RATIO) * period));
  });
};
