import { describe, expect, it } from "vitest";
import type { ControlledObjectSnapshot } from "../components/monitor-grid/monitor-data";
import {
  ARRIVAL_TOLERANCE,
  applyGoBindings,
  buildMoveTargetItem,
  GO_ARRIVE_SETTLE_MS,
  GO_START_GRACE_MS,
  goEntriesForObjectIds,
  goEntryProgress,
  goPhaseFromEntries,
  isArrived,
  markGoDispatched,
  pendingGoEntries,
  positionsToAxisValues,
  releaseGoEntries,
  removeGoEntries,
  resolveGoTargets,
  type GoBinding,
  type GoReadyEntry,
} from "./go-ready";

const snapshot = (
  id: number,
  positions: { h?: number; p?: number; y?: number } | null,
): ControlledObjectSnapshot =>
  ({
    descriptor: { id, name: `obj${id}` } as ControlledObjectSnapshot["descriptor"],
    positions,
  }) as ControlledObjectSnapshot;

describe("resolveGoTargets", () => {
  it("绝对模式：目标 = 输入值", () => {
    const entries = resolveGoTargets(
      [snapshot(1, { h: 100, p: 5, y: -3 })],
      { height: 250 },
      "abs",
    );
    expect(entries).toEqual([
      { objectId: "1", target: { v1: 250 }, current: { v1: 100, v2: 5, v3: -3 } },
    ]);
  });

  it("相对模式：目标 = 当前 + 增量", () => {
    const entries = resolveGoTargets(
      [snapshot(1, { h: 100, p: 5, y: -3 })],
      { height: 20, pitch: -2 },
      "rel",
    );
    expect(entries[0].target).toEqual({ v1: 120, v2: 3 });
  });

  it("相对模式：以实际位置为基准，不管已设的目标", () => {
    const entries = resolveGoTargets([snapshot(1, { h: 100, p: 5 })], { height: 20 }, "rel");
    expect(entries[0].target).toEqual({ v1: 120 });
  });

  it("相对模式：无目标且无监控值时跳过该轴", () => {
    expect(resolveGoTargets([snapshot(1, { h: 100 })], { pitch: 5 }, "rel")).toEqual([]);
    expect(resolveGoTargets([snapshot(1, { h: 100 })], { height: 5 }, "rel")[0]?.target).toEqual({
      v1: 105,
    });
  });

  it("绝对模式：positions 为 null 仍生成目标（不依赖当前值）", () => {
    const entries = resolveGoTargets([snapshot(1, null)], { height: 10 }, "abs");
    expect(entries).toEqual([{ objectId: "1", target: { v1: 10 }, current: {} }]);
  });

  it("相对模式：positions 为 null 时跳过（无当前值）", () => {
    expect(resolveGoTargets([snapshot(1, null)], { height: 10 }, "rel")).toEqual([]);
  });

  it("部分轴：绝对模式填写多维度时全部生成目标", () => {
    const entries = resolveGoTargets(
      [snapshot(1, { h: 100 })],
      { height: 250, pitch: 30 },
      "abs",
    );
    expect(entries[0].target).toEqual({ v1: 250, v2: 30 });
  });

  it("部分轴：相对模式仅对有监控值的维度生成目标", () => {
    const entries = resolveGoTargets(
      [snapshot(1, { h: 100 })],
      { height: 20, pitch: 5 },
      "rel",
    );
    expect(entries[0].target).toEqual({ v1: 120 });
  });

  it("绝对模式：目标不超过虚轴范围", () => {
    const entries = resolveGoTargets(
      [snapshot(1, { h: 100 })],
      { height: 1800 },
      "abs",
      { "1": { v1: { min: 0, max: 1000 } } },
    );
    expect(entries[0]?.target).toEqual({ v1: 1000 });
  });

  it("相对模式：当前加增量不超过虚轴范围", () => {
    const entries = resolveGoTargets(
      [snapshot(1, { h: 900, p: 10 })],
      { height: 200, pitch: -40 },
      "rel",
      {
        "1": {
          v1: { min: 0, max: 1000 },
          v2: { min: -20, max: 20 },
        },
      },
    );
    expect(entries[0]?.target).toEqual({ v1: 1000, v2: -20 });
  });
});

describe("positionsToAxisValues", () => {
  it("仅映射有值的轴", () => {
    expect(positionsToAxisValues({ h: 100, y: 3 })).toEqual({ v1: 100, v3: 3 });
    expect(positionsToAxisValues(null)).toEqual({});
  });
});

describe("isArrived", () => {
  it("各轴在容差内返回 true", () => {
    expect(isArrived({ v1: 100, v2: 5 }, { v1: 100, v2: 5 }, ARRIVAL_TOLERANCE)).toBe(true);
  });

  it("单轴超容差返回 false", () => {
    expect(isArrived({ v1: 102 }, { v1: 100 }, ARRIVAL_TOLERANCE)).toBe(false);
    expect(isArrived({ v1: 100 }, { v1: 100 }, ARRIVAL_TOLERANCE)).toBe(true);
  });

  it("目标轴缺当前值返回 false", () => {
    expect(isArrived({}, { v1: 100 }, ARRIVAL_TOLERANCE)).toBe(false);
  });
});

describe("go dispatch helpers", () => {
  const entries: GoReadyEntry[] = [
    { objectId: "1", target: { v1: 10 }, current: {}, dispatched: false },
    { objectId: "2", target: { v1: 20 }, current: {}, dispatched: true },
    { objectId: "3", target: { v1: 30 }, current: {} },
  ];

  it("pendingGoEntries 排除已下发", () => {
    expect(pendingGoEntries(entries).map((entry) => entry.objectId)).toEqual(["1", "3"]);
  });

  it("goEntriesForObjectIds 按 id 过滤", () => {
    expect(goEntriesForObjectIds(entries, ["2", "9"]).map((entry) => entry.objectId)).toEqual(["2"]);
  });

  it("markGoDispatched 只标记指定物体", () => {
    expect(markGoDispatched(entries, ["1"]).map((entry) => [entry.objectId, Boolean(entry.dispatched)])).toEqual([
      ["1", true],
      ["2", true],
      ["3", false],
    ]);
  });

  it("removeGoEntries 删除指定物体", () => {
    expect(removeGoEntries(entries, ["2", "3"]).map((entry) => entry.objectId)).toEqual(["1"]);
  });

  it("goPhaseFromEntries 按是否仍有未下发条目判定", () => {
    expect(goPhaseFromEntries([])).toBe("idle");
    expect(goPhaseFromEntries(entries)).toBe("armed");
    expect(goPhaseFromEntries(markGoDispatched(entries, ["1", "3"]))).toBe("moving");
  });
});

describe("buildMoveTargetItem", () => {
  it("映射 v1/v2/v3 到 h/p/y，缺轴与速度加减速度为 0", () => {
    const item = buildMoveTargetItem({ objectId: "1", target: { v1: 250, v2: -5 }, current: {} });
    expect(item).toEqual({
      deviceId: 1,
      hMoveDirection: 0,
      hTargetPosition: 250,
      hVelocity: 0,
      hAcceleration: 0,
      hDeceleration: 0,
      pMoveDirection: 0,
      pTargetPosition: -5,
      pVelocity: 0,
      pAcceleration: 0,
      pDeceleration: 0,
      yMoveDirection: 0,
      yTargetPosition: 0,
      yVelocity: 0,
      yAcceleration: 0,
      yDeceleration: 0,
    });
    expect(item).not.toHaveProperty("hPositionSign");
    expect(item).not.toHaveProperty("pPositionSign");
    expect(item).not.toHaveProperty("yPositionSign");
  });
});

describe("buildMoveTargetItem fallback", () => {
  it("目标没写的轴按设目标时的当前位置下发，而不是 0", () => {
    const item = buildMoveTargetItem({
      objectId: "1",
      target: { v1: 250 },
      current: { v1: 100, v2: 12 },
    });
    expect(item.hTargetPosition).toBe(250);
    expect(item.pTargetPosition).toBe(12);
    expect(item.yTargetPosition).toBe(0);
  });
});

describe("pose bindings", () => {
  const binding = (v1: number): GoBinding => ({ target: { v1, v2: 3 }, current: { v1: 0, v2: 3 } });
  const entry = (objectId: string, v1: number, dispatched = false): GoReadyEntry => ({
    objectId,
    target: { v1 },
    current: {},
    dispatched,
  });

  it("applyGoBindings 设位姿目标，换绑时去掉不再绑定且还没下发的目标", () => {
    const first = applyGoBindings([entry("9", 5)], new Map(), new Map([["1", binding(400)]]));
    expect(first).toEqual([
      entry("9", 5),
      { objectId: "1", target: { v1: 400, v2: 3 }, current: { v1: 0, v2: 3 }, dispatched: false },
    ]);

    const next = applyGoBindings(
      first,
      new Map([["1", binding(400)]]),
      new Map([["2", binding(500)]]),
    );
    expect(next.map((item) => item.objectId)).toEqual(["9", "2"]);
  });

  it("applyGoBindings 不打断正在走的物体，也覆盖还没下发的手动目标", () => {
    const moving = entry("1", 420, true);
    expect(applyGoBindings([moving], new Map(), new Map([["1", binding(400)]]))).toEqual([moving]);
    expect(
      applyGoBindings([entry("1", 420)], new Map(), new Map([["1", binding(400)]]))[0]?.target,
    ).toEqual({ v1: 400, v2: 3 });
    // 解绑时正在走的保留，到位后由 releaseGoEntries 去掉
    expect(applyGoBindings([moving], new Map([["1", binding(400)]]), new Map())).toEqual([moving]);
  });

  it("releaseGoEntries 到位或清除后绑定的物体回到位姿目标，其余去掉", () => {
    const released = releaseGoEntries(
      [entry("1", 420, true), entry("2", 7), entry("3", 8)],
      ["1", "2"],
      new Map([["1", binding(400)]]),
    );
    expect(released).toEqual([
      { objectId: "1", target: { v1: 400, v2: 3 }, current: { v1: 0, v2: 3 }, dispatched: false },
      entry("3", 8),
    ]);
  });
});

describe("goEntryProgress", () => {
  const dispatched: GoReadyEntry = {
    objectId: "1",
    target: { v1: 410 },
    current: { v1: 100 },
    dispatched: true,
    dispatchedAt: 10_000,
  };
  const live = (h: number, modelStatus: number | null): ControlledObjectSnapshot =>
    ({
      descriptor: { id: 1, name: "obj1", status: modelStatus === 17 ? "running" : "ready" },
      positions: { h },
      modelStatus,
    }) as ControlledObjectSnapshot;
  const afterGrace = 10_000 + GO_START_GRACE_MS;

  it("过了起步宽限期、遥测报不在运动：到位、停在半路、报警都算走完", () => {
    expect(goEntryProgress(dispatched, live(410, 16), afterGrace, undefined)).toEqual({ done: true });
    expect(goEntryProgress(dispatched, live(262, 16), afterGrace, undefined)).toEqual({ done: true });
    expect(goEntryProgress(dispatched, live(262, 171), afterGrace, undefined)).toEqual({ done: true });
  });

  it("起步宽限期内报静止不算走完，给出宽限期结束时刻补判", () => {
    expect(goEntryProgress(dispatched, live(100, 16), 10_400, undefined)).toEqual({
      done: false,
      arrivedSince: undefined,
      recheckAt: afterGrace,
    });
  });

  it("还在运动且没到位：不算走完，也不需要补判", () => {
    expect(goEntryProgress(dispatched, live(300, 17), afterGrace + 60_000, undefined)).toEqual({
      done: false,
      arrivedSince: undefined,
      recheckAt: undefined,
    });
  });

  it("没有 modelStatus 时只看位置：在容差内停够 GO_ARRIVE_SETTLE_MS 才算走完", () => {
    expect(goEntryProgress(dispatched, live(409.5, null), 20_000, undefined)).toEqual({
      done: false,
      arrivedSince: 20_000,
      recheckAt: 20_000 + GO_ARRIVE_SETTLE_MS,
    });
    expect(
      goEntryProgress(dispatched, live(409.5, null), 20_000 + GO_ARRIVE_SETTLE_MS, 20_000),
    ).toEqual({ done: true });
    // 中途离开容差就重新计
    expect(goEntryProgress(dispatched, live(380, null), 20_500, 20_000)).toEqual({
      done: false,
      arrivedSince: undefined,
      recheckAt: undefined,
    });
  });

  it("没有遥测时不判断", () => {
    expect(goEntryProgress(dispatched, undefined, afterGrace + 60_000, undefined)).toEqual({
      done: false,
    });
  });
});
