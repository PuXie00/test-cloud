import { describe, expect, it } from "vitest";
import type { Vec3 } from "../types";
import type { Dimensions, HoleDimensions } from "./PresetGeometry";
import { boxOutlinePaths, dashedPaths, presetOutlinePaths } from "./preset-outline";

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

describe("离线物体的虚线", () => {
  const distance = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  const lengthOf = (path: readonly Vec3[]) =>
    path.slice(1).reduce((sum, point, index) => sum + distance(path[index]!, point), 0);

  it("一条棱切成等长的几段，两头都落在实线上，拐角看得清", () => {
    const edge: Vec3[] = [{ x: -2, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }];
    const dashes = dashedPaths([edge], DIMS);
    expect(dashes).toHaveLength(9);
    expect(dashes[0]![0]).toEqual(edge[0]);
    expect(distance(dashes.at(-1)!.at(-1)!, edge[1]!)).toBeCloseTo(0);
    for (const dash of dashes) expect(lengthOf(dash)).toBeCloseTo(lengthOf(dashes[0]!));
    for (const [index, dash] of dashes.slice(1).entries()) {
      expect(dash[0]!.x).toBeGreaterThan(dashes[index]!.at(-1)!.x);
    }
  });

  it("放不下一个空档的短棱整条画实", () => {
    const edge: Vec3[] = [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0.1, z: 0 }];
    expect(dashedPaths([edge], DIMS)).toEqual([edge]);
  });

  it("圈上的每一段都贴着圆，接缝处留着空档，不连成长长一段", () => {
    const [top] = presetOutlinePaths("cyl", ROUND);
    const dashes = dashedPaths([top!], ROUND);
    expect(dashes.length).toBeGreaterThan(20);
    for (const { x, z } of dashes.flat()) {
      const radius = Math.hypot(x, z);
      expect(radius).toBeGreaterThan(1.98);
      expect(radius).toBeLessThan(2.001);
    }
    const seam = distance(dashes.at(-1)!.at(-1)!, dashes[0]![0]!);
    expect(seam).toBeCloseTo(distance(dashes[0]!.at(-1)!, dashes[1]![0]!), 1);
    expect(seam).toBeGreaterThan(0.1);
  });

  it("段长跟着物体大小走：放大一倍，段数不变", () => {
    const small: Dimensions = { w: 2, h: 1, d: 1 };
    const large: Dimensions = { w: 4, h: 2, d: 2 };
    expect(dashedPaths(boxOutlinePaths(large), large)).toHaveLength(dashedPaths(boxOutlinePaths(small), small).length);
  });
});
