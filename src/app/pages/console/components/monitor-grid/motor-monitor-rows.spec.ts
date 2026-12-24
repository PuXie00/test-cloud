import { describe, expect, it } from "vitest";
import type { MotorMonitorSnapshot } from "./monitor-data";
import { buildMotorMonitorRows, groupUncoupledMotors, isMotorLoadHigh, motorRowMatches } from "./motor-monitor-rows";

const snapshot = (id: number, actualLoadRate: number | null = null): MotorMonitorSnapshot => ({
  id, displayName: `500KG 数控葫芦轴-C-${id}`, productModel: "hoist", live: true, status: "ready", axisStatus: 2,
  actualPosition: null, actualSpeed: null, actualLoadRate, actualTemperature: null,
  actualTorque: null, actualWeight: null, driveAlarmCode: null, extras: {},
});
const axes = (...keys: string[]) => keys.map(key => ({ key, custom: false, mount: { x: 0, z: 0 } }));
const motor = (id: number, controlledObjectId: number | null, axisKey: string | null, params: Record<string, number> = {}) =>
  ({ id, axisType: 0 as const, controlledObjectId, axisKey, params });
const NONE: ReadonlySet<number> = new Set();

describe("电机监控表的行", () => {
  it("按物体和吊点的顺序排，同一物体的电机挨着，没绑定物体的排最后", () => {
    const objects = [
      { id: 100, name: "多点摆1", color: "#2286ee", axes: axes("a", "b") },
      { id: 101, name: "灯架A", color: "#d0bd03", axes: axes("a") },
    ];
    const motors = [motor(1, null, null), motor(2, 101, "a"), motor(3, 100, "b"), motor(4, null, null), motor(5, 100, "a")];
    const rows = buildMotorMonitorRows([1, 2, 3, 4, 5].map(id => snapshot(id)), objects, motors, NONE);
    expect(rows.map(row => [row.id, row.objectName, row.hoistLabel])).toEqual([
      [5, "多点摆1", "吊1"], [3, "多点摆1", "吊2"], [2, "灯架A", "吊1"], [1, null, null], [4, null, null],
    ]);
  });

  it("带上所属物体的颜色和是否未耦合，未耦合的归到各自物体下数台数、收集有读数的位置", () => {
    const objects = [
      { id: 100, name: "多点摆1", color: "#2286ee", axes: axes("a", "b", "c") },
      { id: 101, name: "灯架A", color: "#d0bd03", axes: axes("a") },
    ];
    const motors = [motor(1, 100, "a"), motor(2, 100, "b"), motor(3, 100, "c"), motor(4, 101, "a"), motor(5, null, null)];
    const positions = [120, null, 80, 300, 400];
    const snapshots = positions.map((actualPosition, index) => ({ ...snapshot(index + 1), actualPosition }));
    const uncoupledIds = new Set([100]);
    const rows = buildMotorMonitorRows(snapshots, objects, motors, uncoupledIds);
    expect(rows.map(row => [row.id, row.objectId, row.objectColor, row.uncoupled])).toEqual([
      [1, 100, "#2286ee", true], [2, 100, "#2286ee", true], [3, 100, "#2286ee", true],
      [4, 101, "#d0bd03", false], [5, null, null, false],
    ]);
    expect([...groupUncoupledMotors(rows, uncoupledIds)]).toEqual([[100, { count: 3, positions: [120, 80] }]]);
  });

  it("负载率到自己上限的八成算偏高，没填上限或填 0 时按 80% 算，没有读数不算", () => {
    expect([63.9, 64, 82.6].map(rate => isMotorLoadHigh(rate, 80))).toEqual([false, true, true]);
    for (const closed of [undefined, 0]) {
      expect([79.9, 80].map(rate => isMotorLoadHigh(rate, closed))).toEqual([false, true]);
    }
    expect(isMotorLoadHigh(null, 80)).toBe(false);
    const rows = buildMotorMonitorRows([snapshot(1, 70), snapshot(2, 70)], [], [motor(1, null, null, { loadHigh: 80 }), motor(2, null, null)], NONE);
    expect(rows.map(row => row.loadHigh)).toEqual([true, false]);
  });

  it("温度到 70° 算偏高；旋转轴单独标出，位置和速度是角度", () => {
    const snapshots = [69, 70, null].map((actualTemperature, index) => ({ ...snapshot(index + 1), actualTemperature }));
    const motors = [motor(1, null, null), { ...motor(2, null, null), axisType: 1 as const }, motor(3, null, null)];
    const rows = buildMotorMonitorRows(snapshots, [], motors, NONE);
    expect(rows.map(row => row.temperatureHigh)).toEqual([false, true, false]);
    expect(rows.map(row => row.rotary)).toEqual([false, true, false]);
  });

  it("能按物体名、吊点、编号和电机名称搜索", () => {
    const [row] = buildMotorMonitorRows([snapshot(13)], [{ id: 100, name: "LED屏左", color: "#2286ee", axes: axes("a") }], [motor(13, 100, "a")], NONE);
    for (const text of ["", "led屏", "LED屏左 吊1", "#13", "C-13"]) expect(motorRowMatches(row!, text)).toBe(true);
    expect(motorRowMatches(row!, "灯架")).toBe(false);
  });
});
