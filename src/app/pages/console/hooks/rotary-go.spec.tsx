// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import type { ContextType, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { singlePointFixture } from "@/app/project/action-sequence/nearest-start.fixture";
import { MOTION_DEFAULTS } from "@/app/project/configuration-rules";
import { ProjectContext } from "@/app/project/project-provider";
import type { RotaryApproach } from "@/app/project/rotary-travel";
import type { ControlledObjectSnapshot } from "../components/monitor-grid/monitor-data";
import { buildMoveTargetItem, turnBlockReason, type GoReadyEntry } from "./go-ready";
import { GoReadyProvider, useGoReady } from "./go-ready-provider";
import { buildHomeMoveTargetItems } from "./manual-commands";
import { moveRunProgress, startMoveRun, trackTurn, turnPending, type MoveRun } from "./move-run";

/** 带方向和圈数的目标位置运动：手动 GO 发什么，转多圈时怎么算到位 */

const { live } = vi.hoisted(() => ({ live: { snapshots: [] as ControlledObjectSnapshot[] } }));
vi.mock("./plc-runtime-provider", async () => {
  const { NO_DEVICE_SESSIONS } = await import("./plc-sessions");
  return { usePlcSessions: () => NO_DEVICE_SESSIONS };
});
vi.mock("./use-controlled-objects", () => ({
  useControlledObjects: () => ({
    snapshots: live.snapshots,
    getById: (id: number) => live.snapshots.find((item) => item.descriptor.id === id),
  }),
}));
vi.mock("./use-project-store", () => ({ useProjectStore: () => ({ objects: [{ id: 1 }] }) }));
vi.mock("./use-console-nav", () => ({ useConsoleNav: () => ({ activeNav: "sequences" }) }));
vi.mock("./use-console-mode", () => ({ useConsoleMode: () => ({ mode: "edit" }) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), warning: vi.fn() } }));

const IDLE = 16;
const RUNNING = 17;
const frame = (h: number, modelStatus: number | null): ControlledObjectSnapshot => ({
  descriptor: { id: 1, name: "转台", status: modelStatus === RUNNING ? "running" : "ready", rotaryAxis: "v1" },
  positions: { h }, modelStatus, live: true,
}) as ControlledObjectSnapshot;

const entry = (target: number, approach?: RotaryApproach): GoReadyEntry =>
  ({ objectId: "1", target: { v1: target }, current: { v1: 30 }, ...(approach ? { approach } : {}) });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("下发带方向和圈数", () => {
  const wire = (from: number, target: number, approach?: RotaryApproach) => {
    const item = buildMoveTargetItem(entry(target, approach), undefined, { axis: "v1", from });
    return [item.hMoveDirection, item.hTargetPosition];
  };

  it("发目标角度 + 360 × 圈数，短弧也写明方向", () => {
    expect(wire(30, 90, { direction: 1 })).toEqual([1, 90]);
    expect(wire(30, 90, { direction: -1 })).toEqual([2, 90]);
    expect(wire(30, 90, { direction: 1, turns: 2 })).toEqual([1, 810]);
    expect(wire(30, 90, { direction: -1, turns: 2 })).toEqual([2, 810]);
    expect(wire(350, 10)).toEqual([1, 10]);
    expect(wire(10, 350)).toEqual([2, 350]);
  });

  it("先取整再收进一圈；不到 1° 的走就近，不会转出一整圈", () => {
    expect(wire(300, 359.96)).toEqual([1, 0]);
    expect(wire(90.05, 90, { direction: 1 })).toEqual([0, 90]);
    expect(wire(90.05, 90, { direction: 1, turns: 1 })).toEqual([1, 450]);
  });

  it("每根轴都带方向，直线轴和没设目标的写 0；回原全是 0", () => {
    const swing: GoReadyEntry = {
      objectId: "4", target: { v1: 1500, v3: 350 }, current: { v1: 1000, v2: 3, v3: 20 }, approach: { direction: -1, turns: 1 },
    };
    expect(buildMoveTargetItem(swing, undefined, { axis: "v3", from: 20 })).toMatchObject({
      hMoveDirection: 0, hTargetPosition: 1500, pMoveDirection: 0, pTargetPosition: 3, yMoveDirection: 2, yTargetPosition: 710,
    });
    const lift = { ...swing, target: { v1: 1500 } };
    expect(buildMoveTargetItem(lift, undefined, { axis: "v3", from: 20 })).toMatchObject({ yMoveDirection: 0, yTargetPosition: 20 });
    expect(buildHomeMoveTargetItems([1])[0]).toMatchObject({
      hMoveDirection: 0, hTargetPosition: 0, pMoveDirection: 0, yMoveDirection: 0, yTargetPosition: 0,
    });
  });

  it("长弧、多圈放行，差 1° 转满整圈和没有实际角度的拦住", () => {
    const reason = (target: number, approach: RotaryApproach, snapshot = frame(30, IDLE)) =>
      turnBlockReason([entry(target, approach)], () => snapshot);
    expect(reason(90, { direction: -1, turns: 2 })).toBeNull();
    expect(reason(29, { direction: 1 })).toBe("「转台」差 1° 转满整圈，可能多转或少转一圈，请把目标改开 1°");
    expect(reason(27, { direction: 1 })).toBeNull();
    const blind = { ...entry(90), current: {} };
    expect(turnBlockReason([blind], () => ({ ...frame(30, IDLE), positions: null }))).toBe("还没收到实际位置，不能 GO");
  });

  const object = { ...singlePointFixture(), id: 1, controlType: 4 as const, motionParams: { h: { ...MOTION_DEFAULTS.rotation, speed: 30 } } };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ProjectContext.Provider value={{
      currentProject: { document: { setup: { controlledObjects: [object], motors: [] } } },
    } as unknown as ContextType<typeof ProjectContext>}>
      <GoReadyProvider>{children}</GoReadyProvider>
    </ProjectContext.Provider>
  );

  it.each([[RUNNING, IDLE], [null, null]])("转两圈路过目标不算到位，转够了才收起（遥测状态 %s）", async (moving, stopped) => {
    vi.useFakeTimers();
    const moveTargetModel = vi.fn(async (_items: unknown[]) => ({ success: true }));
    vi.stubGlobal("csocketApi", { moveTargetModel });
    live.snapshots = [frame(90, stopped)];
    const { result, rerender } = renderHook(() => useGoReady(), { wrapper });
    act(() => result.current.arm([{ ...entry(90, { direction: 1, turns: 2 }), current: { v1: 90 } }], "abs"));
    expect(result.current.goBlock()).toBeNull();
    await act(() => result.current.go());
    expect(moveTargetModel.mock.calls[0]![0]).toEqual([expect.objectContaining({ hMoveDirection: 1, hTargetPosition: 810 })]);

    const push = (h: number, status: number | null) => {
      act(() => { vi.advanceTimersByTime(430); });
      live.snapshots = [frame(h % 360, status)];
      rerender();
    };
    // 起步慢，2 秒还在目标容差里；转满一圈时又在目标上慢慢走过
    for (const h of [90, 90.1, 90.2, 90.4, 90.8]) push(h, moving);
    expect(result.current.runs[0]!.phase).toBe("moving");
    for (let h = 100; h <= 449; h += 12) push(h, moving);
    for (const h of [449.4, 449.7, 450, 450.3, 450.6]) push(h, moving);
    expect(result.current.runs[0]!.phase).toBe("moving");
    expect(result.current.state.entries).toHaveLength(1);
    expect(moveRunProgress(result.current.runs[0]!, { v1: 90.6 }).ratio).toBeCloseTo(0.5, 2);
    for (let h = 460; h <= 809; h += 12) push(h, moving);
    push(810, stopped);
    act(() => { vi.advanceTimersByTime(1500); });
    expect(result.current.runs[0]!.phase).toBe("arrived");
    expect(result.current.state.entries).toHaveLength(0);
  });

  it("转了一圈就停在目标上的不算到位", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("csocketApi", { moveTargetModel: vi.fn(async () => ({ success: true })) });
    live.snapshots = [frame(90, IDLE)];
    const { result, rerender } = renderHook(() => useGoReady(), { wrapper });
    act(() => result.current.arm([{ ...entry(90, { direction: -1, turns: 2 }), current: { v1: 90 } }], "abs"));
    await act(() => result.current.go());
    for (let turned = 12; turned <= 360; turned += 12) {
      act(() => { vi.advanceTimersByTime(430); });
      live.snapshots = [frame((450 + 360 - turned) % 360, turned === 360 ? IDLE : RUNNING)];
      rerender();
    }
    expect(result.current.runs[0]).toMatchObject({ phase: "stopped" });
    expect(result.current.runs[0]!.endRatio).toBeCloseTo(0.5, 2);
  });
});

describe("累计转角", () => {
  const run = (current: number, target: number, approach?: RotaryApproach): MoveRun => startMoveRun({
    objectId: "1", kind: "go", target: { v1: target }, current: { v1: current }, approach, now: 0,
    info: { axes: { v1: { defaultSpeed: 30, defaultAccel: 15 } }, rotaryAxis: "v1" },
  });

  it("只有转过半圈的才累计；跨 0° 接着算，读数没变不产生新对象", () => {
    expect(run(350, 10).turn).toBeUndefined();
    const long = run(10, 350, { direction: 1 });
    expect(long.turn).toMatchObject({ travel: 340, done: 0 });
    expect(trackTurn(long, { v1: 10 })).toBe(long);
    const back = trackTurn(trackTurn(run(10, 20, { direction: -1 }), { v1: 350 }), { v1: 200 });
    expect(back.turn!.done).toBeCloseTo(-170);
    expect(moveRunProgress(back, { v1: 180 }).ratio).toBeCloseTo(190 / 350);
  });

  it("起点离目标很近的长弧，起步时不算到位", () => {
    const almost = run(10, 8, { direction: 1 });
    expect(turnPending(almost, { v1: 9.5 })).toBe(true);
    expect(moveRunProgress(almost, { v1: 10 }).ratio).toBe(0);
  });
});
