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
