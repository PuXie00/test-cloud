import { describe, expect, it } from "vitest";
import type { ControlType } from "@/app/project/configuration-types";
import { offlineObjectIds } from "./offline-objects";

const snapshot = (id: number, live: boolean) =>
  ({ live, descriptor: { id } }) as Parameters<typeof offlineObjectIds>[0][number];
const object = (id: number, controlType: ControlType = "singlePointMove") => ({ id, controlType });

describe("哪些物体离线", () => {
  it("没有实时数据的算，包括没有吊点的轨道车", () => {
    const snapshots = [snapshot(1, true), snapshot(2, false), snapshot(3, false)];
    expect(offlineObjectIds(snapshots, [object(1), object(2), object(3, "railCar")])).toEqual([2, 3]);
  });

  it("占位物体不连主控，不算离线", () => {
    expect(offlineObjectIds([snapshot(1, false)], [object(1, "staticProp")])).toEqual([]);
  });
});
