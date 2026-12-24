import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { toActionPrepareDevices } from "@shared/csocket/action-sync-prepare";
import type { Hpy, NearestParameters } from "./algorithm-params";
import { calculateNearestEntry, type NearestEntryResult } from "./nearest-entry";
import { toNearestStartPlan } from "./nearest-start";

const read = (name: string) => JSON.parse(readFileSync(path.resolve(__dirname, name), "utf8").replace(/^\uFEFF/, ""));
// 用最新脚本复算原有四模型，保留原段优先、正反向和往返曲线的回归用例。
const example = read("nearest-entry.example.json") as NearestParameters;
const run = (command: Partial<NearestParameters["command"]>, edit?: (parameters: NearestParameters) => void) => {
  const parameters = structuredClone(example);
  Object.assign(parameters.command, command);
  edit?.(parameters);
  return calculateNearestEntry(parameters);
};

const modelOf = (result: NearestEntryResult, id: number) =>
  result.devices.flatMap((group) => group.models).find((model) => model.model_id === id)!;

describe("calculateNearestEntry", () => {
  it("与新版五模型样例逐项一致，多点摆 Y 从 352° 跨零到 2°", () => {
    const base = "../../../../python/就近算法/强制/";
    const parameters = read(base + "算法参数.json") as NearestParameters;
    const snapshot = structuredClone(parameters);
    const result = calculateNearestEntry(parameters);
    expect(result).toEqual(read(base + "算法参数-结果.json"));
    expect(parameters).toEqual(snapshot);
    const plan = toNearestStartPlan(result, {
      forced: true, nearest: true, rotationPeriods: new Map([[102, [0, 0, 360]]]),
    });
    expect(plan).toMatchObject({ targetFrameMs: 2000, prepareTimeMs: 3340 });
    expect(plan.members.find((member) => member.objectId === 102)?.target.v3).toBe(362);
  });

  it("starts forward from frame 0 when nearest is off", () => {
    const result = run({ nearest_start: false });
    expect(result).toMatchObject({ selected_curve_time_ms: 0, prepare_time_ms_ceil: 2742, motor_limit_scale: 1 });
    expect(result.prepare_time_ms).toBeCloseTo(2741.666666666667, 9);
    expect(modelOf(result, 100)).toMatchObject({
      velocity_HPY: [150, 0, 0], acceleration_HPY: [2000, 0, 0], target_HPY: [2000, 0, 0],
    });
    expect(modelOf(result, 103)).toMatchObject({ velocity_HPY: [150, 3, 3], target_HPY: [2060, 0, 0] });
  });

  it("joins the last frame with independent V/A and sends them unchanged to 1006", () => {
    const result = run({ nearest_start: false, reverse: true });
    expect(result).toMatchObject({ selected_curve_time_ms: 8000, prepare_time_ms_ceil: 4006, motor_limit_scale: 1 });
    expect(result.prepare_time_ms).toBeCloseTo(4006, 8);
    expect(modelOf(result, 103)).toMatchObject({
      velocity_HPY: [150, 3, 3], acceleration_HPY: [2000, 500, 500], deceleration_HPY: [2000, 500, 500],
      target_HPY: [2660, 12, 12],
    });
    const plan = toNearestStartPlan(result, { forced: true, nearest: false });
    expect(toActionPrepareDevices(plan, [103, 100])).toEqual([
      { deviceId: 103, velocityH: 150, accelerationH: 2000, velocityP: 3, accelerationP: 500, velocityY: 3, accelerationY: 500 },
      { deviceId: 100, velocityH: 150, accelerationH: 2000, velocityP: 0, accelerationP: 0, velocityY: 0, accelerationY: 0 },
    ]);
  });

  it("groups models by PLC and matches feedback by id regardless of input order", () => {
    const result = run({}, ({ models, runtime }) => {
      models[0]!.plc_id = runtime.models[0]!.plc_id = "2";
      runtime.models.reverse();
    });
    expect(result.devices.map((group) => [group.plc_id, group.models.map((m) => m.model_id)])).toEqual([
      ["2", [100]], ["1", [101, 102, 103]],
    ]);
    expect(modelOf(result, 100).current_HPY).toEqual([2400, 0, 0]);
  });

  it("refuses mismatched, duplicate or moving feedback", () => {
    expect(() => run({}, ({ runtime }) => { runtime.models[0]!.plc_id = "2"; })).toThrow(/100.*缺少实时反馈/);
    expect(() => run({}, ({ models }) => { models[1]!.model_id = 100; })).toThrow(/模型编号不能重复/);
    expect(() => run({}, ({ runtime }) => { runtime.models.push(runtime.models[0]!); })).toThrow(/实时反馈重复/);
    expect(() => run({}, ({ runtime }) => { runtime.models[0]!.standstill = false; })).toThrow(/100尚未停稳/);
    expect(() => run({}, ({ runtime }) => { runtime.models[0]!.velocity_HPY = [5, 0, 0]; })).toThrow(/100尚未停稳/);
  });

  it("validates the selected axes and requires valid rates only when moving", () => {
    expect(() => run({ trajectory_run: false })).toThrow(/仅支持强制轨迹/);
    expect(() => run({ nearest_start: false }, ({ models }) => { models[0]!.prepare_axes = []; })).toThrow(/未参与准备/);
    expect(() => run({ nearest_start: false }, ({ models }) => { models[0]!.default_velocity_HPY[0] = 151; }))
      .toThrow(/默认速度/);
    expect(() => run({ nearest_start: false }, ({ models }) => { models[0]!.max_deceleration_HPY[0] = 1; }))
      .toThrow(/默认加减速度/);
    const result = run({ nearest_start: false }, ({ models, runtime }) => {
      models[0]!.default_velocity_HPY[0] = 0;
      runtime.models[0]!.position_HPY[0] = 2000;
    });
    expect(modelOf(result, 100)).toMatchObject({ velocity_HPY: [0, 0, 0], execute_HPY: [false, false, false] });
  });

  it("falls back to a single run when the curve does not close", () => {
    expect(run({ loop_count: 0 }).effective_loop_count).toBe(1);
    expect(run({ loop_count: 3 }).effective_loop_count).toBe(1);
  });
});

describe("calculateNearestEntry frame selection", () => {
  it("searches the whole original segment before looking elsewhere", () => {
    const result = run({ stopped_time_ms: 3500 });
    expect(result.selected_curve_time_ms).toBe(3000);
    expect(result.prepare_time_ms).toBeCloseTo(1408.3333333333333, 9);
    expect(modelOf(result, 103).execute_HPY).toEqual([true, true, true]);
    const current = run({ reverse: true, stopped_time_ms: 6500 });
    expect(current.selected_curve_time_ms).toBe(6000);
    expect(current.prepare_time_ms).toBeCloseTo(3339.333333333333, 9);
    expect(run({ reverse: true, stopped_time_ms: 3500 }).selected_curve_time_ms).toBe(3000);
  });

  it("assigns a segment boundary to the right forward and the left in reverse", () => {
    expect(run({ stopped_time_ms: 2000 }).selected_curve_time_ms).toBe(3000);
    const reverse = run({ reverse: true, stopped_time_ms: 2000 });
    expect(reverse.selected_curve_time_ms).toBe(2000);
    expect(reverse.prepare_time_ms).toBeCloseTo(2075, 9);
  });

  it("only falls back in the running direction when the entire current segment is out of range", () => {
    const limit = ({ models, runtime }: NearestParameters) => {
      for (const model of models) model.max_position_HPY = [2300, 15, 15];
      for (const state of runtime.models) state.position_HPY[0] = Math.min(state.position_HPY[0], 2300);
    };
    expect(run({ reverse: true, stopped_time_ms: 7000 }, limit).selected_curve_time_ms).toBe(3000);
    expect(() => run({ reverse: false, stopped_time_ms: 7000 }, limit)).toThrow(/公共接入帧/);
    expect(() => run({ use_specified_time: true, specified_time_ms: 7000 }, limit)).toThrow(/目标超出/);
  });

  it("searches the whole action without a reference frame", () => {
    expect(run({ stopped_time_ms: null }).selected_curve_time_ms).toBe(3000);
  });

  it.each([true, false])("joins exactly at a specified frame, nearest=%s", (nearest) => {
    const result = run({ nearest_start: nearest, use_specified_time: true, specified_time_ms: 3500 });
    expect(result.selected_curve_time_ms).toBe(3500);
    expect(result.prepare_time_ms).toBeCloseTo(1672.6666666666665, 9);
  });

  it("rejects invalid timestamps", () => {
    expect(() => run({ stopped_time_ms: 8001 })).toThrow(/停止时间/);
    expect(() => run({ use_specified_time: true, specified_time_ms: 100.5 })).toThrow(/指定时间/);
  });
});

/**
 * 往返曲线同一位置有两个时刻（两段线性插值）。选帧规则与强制包一致。
 */
describe("calculateNearestEntry on a round trip that repeats a position", () => {
  const roundTrip = (
    points: Array<[number, number]>,
    h: number,
    stop: number,
    reverse: boolean,
  ): NearestParameters => {
    const parameters = structuredClone(example);
    const template = parameters.models.find((model) => model.model_type === 2)!;
    const segments = points.slice(1).map(([end, to], index) => {
      const [start, from] = points[index]!;
      const zero: Hpy = [0, 0, 0];
      return {
        segment_id: index,
        start_frame: start,
        end_frame: end,
        start_HPY: [from, 0, 0] as Hpy,
        target_HPY: [to, 0, 0] as Hpy,
        a: [from, 0, 0] as Hpy,
        b: [(to - from) / ((end - start) / 100), 0, 0] as Hpy,
        c: zero,
        d: zero,
        e: zero,
        f: zero,
      };
    });
    const model = { ...template, segments };
    return {
      command: {
        trajectory_run: true,
        reverse,
        nearest_start: true,
        use_specified_time: false,
        stopped_time_ms: stop,
        loop_count: 1,
      },
      settings: parameters.settings,
      models: [model],
      runtime: {
        models: [
          {
            model_id: model.model_id,
            plc_id: model.plc_id,
            device_id: model.device_id,
            position_HPY: [h, 0, 0],
            velocity_HPY: [0, 0, 0],
            standstill: true,
          },
        ],
      },
    };
  };

  it("keeps the first time the position is met in the running direction", () => {
    const symmetric: Array<[number, number]> = [[0, 0], [2000, 1000], [4000, 0]];
    expect(calculateNearestEntry(roundTrip(symmetric, 500, 800, false)).selected_curve_time_ms).toBe(1000);
    expect(calculateNearestEntry(roundTrip(symmetric, 500, 3200, true)).selected_curve_time_ms).toBe(3000);
  });

  it("checks the whole fine grid, not only around the coarse best, on an unequal round trip", () => {
    const unequal: Array<[number, number]> = [[0, 0], [1100, 1000], [2700, 0]];
    const forward = calculateNearestEntry(roundTrip(unequal, 500, 0, false));
    // 粗搜正好落在回程的 1900，前支的 550 只在细网格上
    expect(forward.selected_curve_time_ms).toBe(550);
    expect(calculateNearestEntry(roundTrip(unequal, 500, 2700, true)).selected_curve_time_ms).toBe(1900);
  });

  it.each([500, 499.999999, 499.99, 500.000001])(
    "does not jump to the return branch over a float tail (H=%s)",
    (h) => {
      expect(
        calculateNearestEntry(roundTrip([[0, 0], [3000, 1000], [4000, 0]], h, 1500, false)).selected_curve_time_ms,
      ).toBe(1500);
      expect(
        calculateNearestEntry(roundTrip([[0, 0], [1000, 1000], [4000, 0]], h, 2500, true)).selected_curve_time_ms,
      ).toBe(2500);
    },
  );

  it("joins the current segment on the far side of a long round trip, in either direction", () => {
    // 接入说明的例子：停止参考 12500 在 [10000, 20000]，惯性停在 534.98，不跳回前半段 4850 附近
    const points: Array<[number, number]> = [[0, 100], [10000, 1000], [20000, 0]];
    for (const reverse of [false, true]) {
      const result = calculateNearestEntry(roundTrip(points, 534.98, 12500, reverse));
      expect(result.selected_curve_time_ms).toBe(14650);
      expect(result.prepare_time_ms).toBeCloseTo(6.324555320333882, 9);
    }
    // 参考恰在 10000 且反向：归左段 [0, 10000]
    expect(calculateNearestEntry(roundTrip(points, 534.98, 10000, true)).selected_curve_time_ms).toBe(4830);
  });


  it("强制选帧沿用控台传入的最大速度，默认速度只用于计算各轴的准备指令", () => {
    const data = roundTrip([[0, 0], [1000, 100]], 0, 0, false);
    const other = structuredClone(data);
    other.models[0]!.model_id = other.runtime.models[0]!.model_id = 200;
    other.runtime.models[0]!.position_HPY[0] = 100;
    data.models.push(other.models[0]!);
    data.runtime.models.push(other.runtime.models[0]!);
    // 速度上限 150 和 50，平衡点在 75。若误用两台的默认速度 30，会选到 50。
    data.models[1]!.max_velocity_HPY[0] = 50;
    for (const model of data.models) model.default_velocity_HPY[0] = 30;
    const result = calculateNearestEntry(data);
    expect(result.selected_curve_time_ms).toBe(750);
    expect(result.devices[0]!.models.map((model) => model.velocity_HPY[0])).toEqual([30, 30]);
  });

  it.each([false, true])("最大归一化位移同分时按运行方向取首帧，不再比较位移和（反向 %s）", (reverse) => {
    const data = roundTrip([[0, 0], [1000, 100]], 50, 500, reverse);
    const fixed = roundTrip([[0, 100], [1000, 100]], 0, 500, reverse);
    fixed.models[0]!.model_id = fixed.runtime.models[0]!.model_id = 200;
    data.models.push(fixed.models[0]!);
    data.runtime.models.push(fixed.runtime.models[0]!);
    expect(calculateNearestEntry(data).selected_curve_time_ms).toBe(reverse ? 1000 : 0);
  });

  it.each([0, 2])("uses the independent periods of closed models (loop count %s)", (loops) => {
    const data = roundTrip([[0, 0], [1000, 100], [2000, 0]], 0, 500, false);
    const short = roundTrip([[0, 0], [500, 100], [1000, 0]], 0, 500, false);
    short.models[0]!.model_id = short.runtime.models[0]!.model_id = 200;
    data.models.push(short.models[0]!);
    data.runtime.models.push(short.runtime.models[0]!);
    Object.assign(data.command, { use_specified_time: true, specified_time_ms: 1250, loop_count: loops });
    const result = calculateNearestEntry(data);
    expect(result.effective_loop_count).toBe(loops);
    expect(modelOf(result, 100).target_HPY[0]).toBe(75);
    expect(modelOf(result, 200).target_HPY[0]).toBe(50);
  });
});
