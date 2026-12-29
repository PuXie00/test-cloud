import { describe, expect, it } from "vitest";
import { axisRowsOf } from "./virtual-axis-edit";

describe("按动作种类分行", () => {
  it("升降和旋转都在虚轴 1，各占一行；摆动 Y 和偏转也分开", () => {
    const rows = axisRowsOf([
      { objectId: 1, enabledAxes: ["v1"], controlType: "singlePointMove", liftSign: -1 },
      { objectId: 2, enabledAxes: ["v1"], controlType: "singlePointRotation" },
      { objectId: 3, enabledAxes: ["v1", "v2", "v3"], controlType: "dualTiltFourPointSwing", liftSign: 1 },
      { objectId: 4, enabledAxes: ["v1", "v3"], controlType: "multiPointSwing", liftSign: -1 },
      { objectId: 1, enabledAxes: ["v1"], controlType: "singlePointMove", liftSign: -1 },
    ]);
    expect(rows.map(({ axis, label, unit, objectIds, lifts }) => [axis, label, unit, objectIds, lifts])).toEqual([
      ["v1", "升降", "mm", [1, 3, 4], true],
      ["v1", "旋转", "°", [2], false],
      ["v2", "摆动 X", "°", [3], false],
      ["v3", "摆动 Y", "°", [3], false],
      ["v3", "偏转", "°", [4], false],
    ]);
  });

  it("有一台不知道往哪边升高时，这一行不按往上为正", () => {
    expect(axisRowsOf([
      { objectId: 1, enabledAxes: ["v1"], controlType: "singlePointMove", liftSign: -1 },
      { objectId: 2, enabledAxes: ["v1"] },
    ])[0]!.lifts).toBe(false);
  });
});
