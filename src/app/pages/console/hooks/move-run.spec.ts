import { describe, expect, it } from "vitest";
import type { ControlledObjectSnapshot } from "../components/monitor-grid/monitor-data";
import { minimumMotionProfile, pointToPointPositionAt } from "@/app/project/action-sequence/nearest-start-motion";
import { goSecondsLeft, type GoObjectInfo } from "./go-motion";
import { MOVE_OVERDUE_MS, moveRunProgress, startMoveRun, stepMoveRun, summarizeMoveRuns, type MoveRun } from "./move-run";

// 虚轴1 默认 100 mm/s、100 mm/s²；虚轴2 默认 2 °/s、2 °/s²
const info: GoObjectInfo = {
  axes: { v1: { defaultSpeed: 100, defaultAccel: 100 }, v2: { defaultSpeed: 2, defaultAccel: 2 } },
  rotation: null,
};
const T0 = 1_000_000;
const run = (overrides: Partial<Parameters<typeof startMoveRun>[0]> = {}): MoveRun =>
  startMoveRun({ objectId: "1", kind: "go", target: { v1: 400, v2: 10 }, current: { v1: 0, v2: 0 }, info, now: T0, ...overrides });

const frame = (positions: { h?: number; p?: number } | null, modelStatus: number, extra = {}) => ({
  descriptor: { id: 1, name: "升降台", status: modelStatus === 17 ? "running" : modelStatus >= 160 ? "alarm" : "ready" },
  positions, modelStatus, live: true, ...extra,
}) as ControlledObjectSnapshot;

describe("按实际位置推算剩余时间", () => {
  it.each([
    [400, { velocity: 100, acceleration: 100, deceleration: 100 }], // 梯形
    [400, { velocity: 100, acceleration: 50, deceleration: 200 }], // 加减速不对称
    [60, { velocity: 100, acceleration: 100, deceleration: 100 }], // 到不了匀速
  ])("全程 %i：加速、匀速、减速段都和计划曲线一致", (travel, vad) => {
    const { time } = minimumMotionProfile(travel, vad.velocity, vad.acceleration, vad.deceleration);
    for (const part of [0, 0.1, 0.3, 0.5, 0.7, 0.9, 1]) {
      const at = pointToPointPositionAt(0, travel, vad, time * part);
      expect(goSecondsLeft(travel, travel - at, vad)).toBeCloseTo(time * (1 - part), 3);
    }
  });
});

describe("GO、回原的进度", () => {
  it("几根轴一起走时取走得最少的和剩得最久的，都到了才是 100%", () => {
    const go = run();
    expect(go.plannedMs).toBeCloseTo(6000); // 虚轴2：10° 要 6 s，虚轴1 要 5 s
    const half = moveRunProgress(go, { v1: 300, v2: 4 });
    expect(half.ratio).toBeCloseTo(0.4);
    expect(half.remainingMs).toBeCloseTo(3500);
    // 虚轴1 已到容差内，只剩虚轴2
    expect(moveRunProgress(go, { v1: 399.5, v2: 9 }).ratio).toBeCloseTo(0.9);
    expect(moveRunProgress(go, { v1: 400, v2: 9.6 })).toEqual({ ratio: 1, remainingMs: 0 });
  });

  it("位置不动时进度和剩余时间都不变，和用了多久无关", () => {
    const go = run();
    const at = (now: number) => summarizeMoveRuns([go], () => ({ v1: 200, v2: 5 }), now)!;
    const early = at(T0 + 3000);
    const late = at(T0 + 9000);
    expect(late.ratio).toBe(early.ratio);
    expect(late.remainingMs).toBe(early.remainingMs);
    expect([early.elapsedMs, late.elapsedMs]).toEqual([3000, 9000]);
  });

  it("超过预计 5 s 还没到位算超时，写明多用了多久；还在走时不当作结束", () => {
    const go = run();
    const at = (now: number) => summarizeMoveRuns([go], () => ({ v1: 200, v2: 5 }), now)!;
    expect(at(T0 + 6000 + MOVE_OVERDUE_MS).overdueMs).toBeNull();
    const late = at(T0 + 6000 + MOVE_OVERDUE_MS + 1);
    expect(late.overdueMs).toBeCloseTo(MOVE_OVERDUE_MS + 1);
    expect(late.phase).toBe("moving");
  });

  it("没配速度的轴照样有进度，但不编造剩余时间，也不判超时", () => {
    const go = run({ info: { axes: { v1: {} }, rotation: null }, target: { v1: 400 }, current: { v1: 0 } });
    expect(go.plannedMs).toBeNull();
    expect(moveRunProgress(go, { v1: 100 })).toEqual({ ratio: 0.25, remainingMs: null });
    expect(summarizeMoveRuns([go], () => ({ v1: 100 }), T0 + 600_000)?.overdueMs).toBeNull();
  });

  it("无极旋转按短的那边算进度", () => {
    const go = run({ info: { ...info, rotation: { period: 360 } }, target: { v1: 350 }, current: { v1: 10 } });
    expect(go.axes[0]?.travel).toBeCloseTo(20);
    expect(moveRunProgress(go, { v1: 0 }).ratio).toBeCloseTo(0.5);
  });

  it("指定时长时按下发的速度推算", () => {
    const vad = { velocity: 50, acceleration: 25, deceleration: 25 };
    const go = run({ target: { v1: 400 }, planned: { v1: vad } });
    expect(go.plannedMs).toBeCloseTo(10_000);
  });
});

describe("GO、回原的结果", () => {
  const target = { target: { v1: 400 }, current: { v1: 0 } };
  const at = (snapshot: ControlledObjectSnapshot, ms: number) => stepMoveRun(run(target), snapshot, T0 + ms, undefined);

  it("起步宽限期内报静止不算结束", () => {
    expect(at(frame({ h: 0 }, 16), 500)).toMatchObject({ done: false });
    expect(at(frame({ h: 100 }, 17), 2000)).toMatchObject({ done: false });
  });

  it.each([
    ["到位", frame({ h: 399.8 }, 16), { phase: "arrived", ratio: 1 }],
    ["半路停下", frame({ h: 100 }, 16), { phase: "stopped", ratio: 0.25 }],
    ["根本没起步", frame({ h: 0 }, 16), { phase: "stopped", ratio: 0 }],
    ["报警", frame({ h: 200 }, 171), { phase: "fault", ratio: 0.5 }],
    ["断线", frame(null, 17, { live: false }), { phase: "lost" }],
  ])("%s", (_, snapshot, expected) => {
    expect(at(snapshot, 4000)).toMatchObject({ done: true, ...expected });
  });

  it("几台一起时有在走的先显示在走，没到位的另外计数；都结束后显示最该注意的结果", () => {
    const moving = run({ ...target, objectId: "1" });
    const stopped: MoveRun = { ...run({ ...target, objectId: "2" }), phase: "stopped", endedAt: T0 + 2000, endRatio: 0.3 };
    const done: MoveRun = { ...run({ ...target, objectId: "3" }), phase: "arrived", endedAt: T0 + 5000, endRatio: 1 };
    expect(summarizeMoveRuns([moving, stopped, done], () => ({ v1: 200 }), T0 + 2500))
      .toMatchObject({ phase: "moving", count: 3, missed: 1, ratio: 0.5 });
    const fault: MoveRun = { ...moving, phase: "fault", endedAt: T0 + 3000, endRatio: 0.6 };
    expect(summarizeMoveRuns([fault, stopped, done], () => ({}), T0 + 9000))
      .toMatchObject({ phase: "fault", missed: 2, ratio: 0.3, elapsedMs: 5000 });
    expect(summarizeMoveRuns([done], () => ({}), T0 + 9000)).toMatchObject({ phase: "arrived", missed: 0, ratio: 1 });
    expect(summarizeMoveRuns([], () => ({}), T0)).toBeNull();
  });
});
