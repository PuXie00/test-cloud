import { describe, expect, it } from "vitest";
import { hoistTravelInputs } from "./hoist-travel-inputs";

const motor = (
  id: number,
  axisType: 0 | 1,
  controlledObjectId: number | null = 10,
  params: Record<string, number | boolean | string> = { axisDirection: 0 },
) => ({
  id,
  axisType,
  controlledObjectId,
  params,
});

const snapshot = (id: number, actualPosition: number | null, live = true, axisStatus = 2, driveAlarmCode = 0) => ({
  id,
  live,
  actualPosition,
  axisStatus,
  driveAlarmCode,
});
const apart = () => false;

describe("hoistTravelInputs", () => {
  it("按电机轴类型区分线性与无极旋转，位置原样传递", () => {
    expect(
      hoistTravelInputs([motor(1, 0), motor(2, 1)], [snapshot(1, 1250.5), snapshot(2, -90)], apart),
    ).toEqual([
      { motorId: "1", axisKind: "linear", direction: "forward", position: 1250.5, state: "idle" },
      { motorId: "2", axisKind: "rotary", direction: "forward", position: -90, state: "idle" },
    ]);
  });

  it("轴方向 1 为反向，缺省或其他值按正向", () => {
    expect(
      hoistTravelInputs(
        [motor(1, 0, 10, { axisDirection: 1 }), motor(2, 1, 10, { axisDirection: "1" }), motor(3, 0, 10, {})],
        [snapshot(1, 5), snapshot(2, 5), snapshot(3, 5)],
        apart,
      ).map((input) => input.direction),
    ).toEqual(["reverse", "reverse", "forward"]);
  });

  it("位置 0 仍显示（原位）", () => {
    expect(hoistTravelInputs([motor(1, 0)], [snapshot(1, 0)], apart)[0]!.position).toBe(0);
  });

  it("状态：在动、报警（轴报错或驱动器有报警码）、其余都算静止", () => {
    const states = [snapshot(1, 0, true, 3), snapshot(2, 0, true, 1), snapshot(3, 0, true, 2, 0x71), snapshot(4, 0, true, 0)];
    expect(
      hoistTravelInputs([1, 2, 3, 4].map((id) => motor(id, 0)), states, apart).map(({ state }) => state),
    ).toEqual(["moving", "alarm", "alarm", "idle"]);
  });

  it("整机画的物体，它的电机只给状态、不给行程", () => {
    expect(
      hoistTravelInputs([motor(1, 0, 10), motor(2, 0, 20)], [snapshot(1, 100, true, 1), snapshot(2, 100)], (id) => id === 10)
        .map(({ position, state }) => [position, state]),
    ).toEqual([[null, "alarm"], [100, "idle"]]);
  });

  it("跳过离线、未绑定和没有快照的电机；在线但没有位置的只给状态", () => {
    expect(
      hoistTravelInputs(
        [motor(1, 0), motor(2, 0), motor(3, 0, null), motor(4, 1)],
        [snapshot(1, 100, false), snapshot(2, null), snapshot(3, 100)],
        apart,
      ).map(({ motorId, position }) => [motorId, position]),
    ).toEqual([["2", null]]);
  });
});
