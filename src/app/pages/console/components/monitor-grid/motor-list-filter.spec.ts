import { describe, expect, it } from "vitest";
import type { MotorMonitorRow } from "./motor-monitor-rows";
import { MOTOR_FILTER_OPTIONS, motorPassesFilter, type MotorFilter } from "./motor-list-filter";

const row = (fields: Partial<MotorMonitorRow>) =>
  ({ live: true, axisStatus: 2, driveAlarmCode: 0, loadHigh: false, ...fields }) as MotorMonitorRow;

describe("电机列表的状态筛选", () => {
  it("选项的叫法和列表里的状态一致", () => {
    expect(MOTOR_FILTER_OPTIONS.map(({ label }) => label))
      .toEqual(["全部状态", "仅选中", "负载偏高", "断电", "报警", "静止", "运动"]);
  });

  it("按列表里显示的状态筛：有报警码的算报警，离线的算断电", () => {
    const rows = {
      idle: row({}), moving: row({ axisStatus: 3 }), axisError: row({ axisStatus: 1 }),
      driveAlarm: row({ axisStatus: 2, driveAlarmCode: 9 }), offline: row({ live: false, axisStatus: null }),
    };
    const passing = (filter: MotorFilter) =>
      Object.entries(rows).filter(([, motor]) => motorPassesFilter(motor, filter, false)).map(([key]) => key);
    expect(passing("error")).toEqual(["axisError", "driveAlarm"]);
    expect(passing("idle")).toEqual(["idle"]);
    expect(passing("moving")).toEqual(["moving"]);
    expect(passing("powerOff")).toEqual(["offline"]);
    expect(passing("all")).toHaveLength(5);
  });

  it("仅选中、负载偏高不看状态", () => {
    expect([true, false].map((selected) => motorPassesFilter(row({}), "selected", selected))).toEqual([true, false]);
    expect([true, false].map((loadHigh) => motorPassesFilter(row({ loadHigh }), "loadHigh", false))).toEqual([true, false]);
  });
});
