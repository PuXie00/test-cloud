import { describe, expect, it } from "vitest";
import { uncoupledObjectIds } from "./uncoupled-objects";

const snapshot = (id: number, modelStatus: number | null, live = true) =>
  ({ live, modelStatus, descriptor: { id } }) as Parameters<typeof uncoupledObjectIds>[0][number];
const object = (id: number, hoists = 1) =>
  ({ id, axes: Array.from({ length: hoists }, (_, index) => ({ key: String(index) })) }) as Parameters<typeof uncoupledObjectIds>[1][number];

describe("哪些物体的电机还分着", () => {
  it("在线并明确报了未耦合才算：未初始化、未耦合、超速解耦、禁用；耦合中和其他状态不算", () => {
    const statuses = [0, 1, 2, 170, 255, 3, 16, 17, 50, 161];
    const ids = uncoupledObjectIds(statuses.map((status) => snapshot(status, status)), statuses.map((id) => object(id)));
    expect(ids).toEqual([0, 1, 2, 170, 255]);
  });

  it("离线、还没报状态的不下结论，没有吊点的物体不算", () => {
    const snapshots = [snapshot(1, 2, false), snapshot(2, null), snapshot(3, 2)];
    expect(uncoupledObjectIds(snapshots, [object(1), object(2), object(3, 0)])).toEqual([]);
  });
});
