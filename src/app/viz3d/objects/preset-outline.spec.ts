import { describe, expect, it } from "vitest";
import type { Vec3 } from "../types";
import type { Dimensions, HoleDimensions } from "./PresetGeometry";
import { boxOutlinePaths, presetOutlinePaths } from "./preset-outline";

const extent = (paths: readonly Vec3[][]) => {
  const points = paths.flat();
  const size = (key: "x" | "y" | "z") =>
    Math.max(...points.map((point) => point[key])) - Math.min(...points.map((point) => point[key]));
  return { w: size("x"), h: size("y"), d: size("z") };
};

const expectExtent = (paths: readonly Vec3[][], { w, h, d }: Dimensions) => {
  const actual = extent(paths);
  expect([actual.w, actual.h, actual.d].map((value) => value.toFixed(3))).toEqual([w, h, d].map((value) => value.toFixed(3)));
};

const DIMS: Dimensions = { w: 4, h: 0.5, d: 2 };
const ROUND: Dimensions = { w: 4, h: 0.5, d: 4 };
const HOLE: HoleDimensions = { w: 1, d: 1 };

describe("未耦合物体的棱线", () => {
  it("方块 12 条棱，每条单独一段，围起来就是物体尺寸", () => {
    const paths = presetOutlinePaths("cube", DIMS);
    expect(paths).toHaveLength(12);
    expect(paths.every((path) => path.length === 2)).toBe(true);
    expectExtent(paths, DIMS);
    expect(boxOutlinePaths(DIMS)).toEqual(paths);
  });

  it("圆柱画顶底两圈，首尾相接", () => {
    const paths = presetOutlinePaths("cyl", ROUND);
    expect(paths).toHaveLength(2);
    for (const path of paths) expect(path.at(-1)).toEqual(path[0]);
    expectExtent(paths, ROUND);
  });

  it("中空的形状把内圈也画出来，没有洞时只画外圈", () => {
    expect(presetOutlinePaths("ring", ROUND, HOLE)).toHaveLength(4);
    expect(presetOutlinePaths("ring", ROUND, { w: 0, d: 0 })).toHaveLength(2);
    expect(presetOutlinePaths("sqRing", DIMS, HOLE)).toHaveLength(24);
    expectExtent(presetOutlinePaths("sqRing", DIMS, HOLE), DIMS);
  });

  it("六棱柱两头各六条棱、六条竖棱", () => {
    expect(presetOutlinePaths("prism6", ROUND)).toHaveLength(18);
  });

  it("球画三个互相垂直的大圆", () => {
    const ball: Dimensions = { w: 2, h: 2, d: 2 };
    const paths = presetOutlinePaths("sphere", ball);
    expect(paths).toHaveLength(3);
    expectExtent(paths, ball);
  });
});
