import { describe, expect, it } from "vitest";
import { poseFromControlSnapshot, poseFromShadow } from "./pose-from-control-snapshot";

const dims = (count: number) =>
  ["height", "pitch", "yaw"].slice(0, count).map((key) => ({ key, label: key, unit: "mm" }));

describe("poseFromControlSnapshot", () => {
  it("maps live h / p / y to v1 / v2 / v3 for a three-axis object", () => {
    const snapshot = { descriptor: { dimensions: dims(3) }, positions: { h: 42, p: 9, y: 8 } };
    expect(poseFromControlSnapshot(snapshot)).toEqual({ v1: 42, v2: 9, v3: 8 });
  });

  it("leaves axes the object doesn't have at 0", () => {
    const snapshot = { descriptor: { dimensions: dims(1) }, positions: { h: 42, p: 9, y: 8 } };
    expect(poseFromControlSnapshot(snapshot)).toEqual({ v1: 42, v2: 0, v3: 0 });
  });

  it("returns zeros when positions are missing", () => {
    const snapshot = { descriptor: { dimensions: dims(3) }, positions: null };
    expect(poseFromControlSnapshot(snapshot)).toEqual({ v1: 0, v2: 0, v3: 0 });
  });
});

describe("poseFromShadow", () => {
  const offline = (count: number, lastPositions: { h?: number; p?: number; y?: number } | null = null) =>
    ({ descriptor: { dimensions: dims(count) }, positions: null, live: false, lastPositions });

  it("存影子；影子没写的轴用停着的位置，没连上过是 0", () => {
    expect(poseFromShadow(offline(3), { v1: 80, v2: 5 })).toEqual({ v1: 80, v2: 5, v3: 0 });
    expect(poseFromShadow(offline(3, { h: 10, p: 1, y: 2 }), { v1: 80 })).toEqual({ v1: 80, v2: 1, v3: 2 });
    expect(poseFromShadow(offline(3, { h: 10, p: 1, y: 2 }), undefined)).toEqual({ v1: 10, v2: 1, v3: 2 });
  });

  it("物体没有的轴始终是 0", () => {
    expect(poseFromShadow(offline(1, { h: 10, p: 9 }), { v1: 20, v2: 7 })).toEqual({ v1: 20, v2: 0, v3: 0 });
  });
});
