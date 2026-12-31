// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ControlledObjectSnapshot } from "../components/monitor-grid/monitor-data";
import type { GoBinding } from "./go-ready";
import { GoReadyProvider, useGoReady } from "./go-ready-provider";
import { ExecCardsProvider, useExecCards } from "./use-exec-cards";
import { toast } from "sonner";
import { panel } from "@/app/panel/panel-events";
import { beginAllStop } from "./all-stop-generation";
import type { DeviceSessions } from "./plc-sessions";
import { testSessions } from "./plc-sessions.fixture";

/** 物体 1 在 1 号主控，物体 2 在 2 号主控 */
const DEVICES = { 1: [1], 2: [2] };
const plc = vi.hoisted(() => ({ sessions: null as unknown as DeviceSessions }));
vi.mock("./plc-runtime-provider", () => ({ usePlcSessions: () => plc.sessions }));

const { live } = vi.hoisted(() => ({
  live: { snapshots: [] as ControlledObjectSnapshot[] },
}));

/** 只有位置、没有 modelStatus 的遥测 */
const snapshotOf = (id: number, h: number): ControlledObjectSnapshot =>
  ({
    descriptor: { id, name: `obj${id}`, status: "ready" },
    positions: { h },
    modelStatus: null,
  }) as ControlledObjectSnapshot;

/** C++ modelStatus：16 静止 / 17 运动 / 2 未耦合 */
const IDLE = 16;
const RUNNING = 17;
const UNCOUPLED = 2;

const frameOf = (id: number, h: number, modelStatus: number): ControlledObjectSnapshot =>
  ({
    descriptor: { id, name: `obj${id}`, status: modelStatus === RUNNING ? "running" : "ready" },
    positions: { h },
    modelStatus,
    live: true,
  }) as ControlledObjectSnapshot;

vi.mock("./use-controlled-objects", () => ({
  useControlledObjects: () => ({
    snapshots: live.snapshots,
    getById: (id: number) => live.snapshots.find((item) => item.descriptor.id === id),
  }),
}));
vi.mock("./use-project-store", () => ({ useProjectStore: () => ({ objects: [{ id: 1 }, { id: 2 }] }) }));
vi.mock("./use-console-nav", () => ({ useConsoleNav: () => ({ activeNav: "sequences" }) }));
vi.mock("./use-console-mode", () => ({ useConsoleMode: () => ({ mode: "edit" }) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), warning: vi.fn() } }));

const wrapper = ({ children }: { children: ReactNode }) => <GoReadyProvider>{children}</GoReadyProvider>;

const binding = (v1: number): GoBinding => ({ target: { v1 }, current: { v1: 100 } });

const moveTargetModel = vi.fn(async () => ({ success: true }));

/** 遥测约 0.43 s 一帧，且主进程只转发数值有变化的帧 */
const FRAME_MS = 430;

beforeEach(() => {
  vi.useFakeTimers();
  plc.sessions = testSessions(DEVICES, { 1: {}, 2: {} });
  live.snapshots = [snapshotOf(1, 100)];
  moveTargetModel.mockClear();
  vi.stubGlobal("csocketApi", { moveTargetModel });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const targetsOf = (state: ReturnType<typeof useGoReady>["state"]) =>
  state.entries.map((entry) => [entry.objectId, entry.target.v1, entry.dispatched === true]);

const pushFrame = (rerender: () => void, snapshots: ControlledObjectSnapshot[]) => {
  act(() => {
    vi.advanceTimersByTime(FRAME_MS);
  });
  live.snapshots = snapshots;
  rerender();
};

/** 之后不再有遥测帧（物体静止时主进程一帧都不转发） */
const waitQuietly = (ms: number) => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};

it("retains the last known position of each axis when re-arming from partial telemetry", () => {
  const { result } = renderHook(() => useGoReady(), { wrapper });
  act(() => result.current.arm([{ objectId: "1", target: { v1: 400, v2: 20 }, current: { v1: 100, v2: 10 } }], "abs"));
  act(() => result.current.arm([{ objectId: "1", target: { v2: 25 }, current: { v1: 120 } }], "rel"));
  expect(result.current.state.entries[0]).toMatchObject({
    current: { v1: 120, v2: 10 },
    target: { v1: 400, v2: 25 },
  });
});

it("运行中的动作占着的物体不能 GO、回原、点动，没出发的也一样；动作关掉后放开", async () => {
  const homeModel = vi.fn(async () => ({ success: true }));
  Object.assign(window.csocketApi!, { homeModel });
  live.snapshots = [frameOf(1, 100, IDLE), frameOf(2, 0, IDLE)];
  const { result } = renderHook(() => ({ go: useGoReady(), cards: useExecCards() }), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <ExecCardsProvider><GoReadyProvider>{children}</GoReadyProvider></ExecCardsProvider>
    ),
  });
  act(() => result.current.go.arm([{ objectId: "1", target: { v1: 300 }, current: { v1: 100 } }], "abs"));
  expect(result.current.go.goBlock()).toBeNull();
  let id = "";
  act(() => {
    id = result.current.cards.launch({
      kind: "sequence", name: "景片就位", durationMs: null, source: { kind: "manual" }, sequenceId: 11,
      sequenceHandle: { actionId: 11, deviceId: [1] }, singleFrame: true,
      departures: [{ objectId: 1, departMs: 28_000, arriveMs: 60_000, from: {}, to: {}, inPlace: false, controlType: 2, periods: [0, 0, 0] }],
    });
  });
  expect(result.current.go.goBlock()).toBe("obj1 在「景片就位」里，结束后再操作");
  await act(async () => { await result.current.go.go(); await result.current.go.home(["1"]); });
  expect(toast.warning).toHaveBeenCalledTimes(2);
  expect(toast.warning).toHaveBeenLastCalledWith("obj1 在「景片就位」里，0:28 后出发");
  expect(moveTargetModel).not.toHaveBeenCalled();
  expect(result.current.go.clearForJog([1])).toEqual({ state: "blocked", notice: "obj1 在「景片就位」里，0:28 后出发" });
  // 不在动作里的物体照常
  expect(result.current.go.clearForJog([2])).toEqual({ state: "ready" });

  await act(async () => { result.current.cards.stop(id); });
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(result.current.go.goBlock()).toBeNull();
  expect(result.current.go.clearForJog([1])).toEqual({ state: "ready" });
});

it("clears real manual targets on total stop and before reusing a new hardware session", async () => {
  const mode = vi.spyOn(panel, "isHardwareEnabled").mockReturnValue(true);
  const { result, rerender } = renderHook(() => useGoReady(), { wrapper });
  const arm = () => result.current.arm([{ objectId: "1", target: { v1: 300 }, current: { v1: 100 } }], "abs");
  let end: (() => void) | undefined;
  try {
    act(arm);
    await act(async () => { end = beginAllStop(); await result.current.go(); });
    expect(moveTargetModel).not.toHaveBeenCalled();
    expect(result.current.state.phase).toBe("idle");
    act(() => { end?.(); end = undefined; });
    act(arm);
    plc.sessions = testSessions(DEVICES, { 1: { id: 9 }, 2: {} });
    rerender();
    expect(result.current.state.phase).toBe("idle");
  } finally {
    end?.();
    mode.mockRestore();
  }
});

describe("几台主控各管各的", () => {
  const both = [
    { objectId: "1", target: { v1: 300 }, current: { v1: 100 } }, { objectId: "2", target: { v1: 50 }, current: { v1: 0 } },
  ];

  it("一台主控断过或切过仿真，只清它那台的目标，另一台的留着照样 GO", async () => {
    const mode = vi.spyOn(panel, "isHardwareEnabled").mockReturnValue(true);
    live.snapshots = [frameOf(1, 100, IDLE), frameOf(2, 0, IDLE)];
    try {
      const { result, rerender } = renderHook(() => useGoReady(), { wrapper });
      act(() => result.current.arm(both, "abs"));
      plc.sessions = testSessions(DEVICES, { 1: {}, 2: { id: 9, basis: "切过仿真" } });
      rerender();
      expect(targetsOf(result.current.state)).toEqual([["1", 300, false]]);
      // 2 号主控掉线
      plc.sessions = testSessions(DEVICES, { 1: {} });
      live.snapshots = [frameOf(1, 100, IDLE), offlineOf(2)];
      rerender();
      await act(async () => { await result.current.go(); });
      expect(moveTargetModel).toHaveBeenCalledOnce();
      expect(targetsOf(result.current.state)).toEqual([["1", 300, true]]);
    } finally {
      mode.mockRestore();
    }
  });

  it("一起选中的里面有离线的，GO 和回原都整组不动，写明是哪台", async () => {
    const homeModel = vi.fn(async () => ({ success: true }));
    Object.assign(window.csocketApi!, { homeModel });
    const warn = vi.mocked(toast.warning).mockClear();
    live.snapshots = [frameOf(1, 100, IDLE), offlineOf(2)];
    const { result } = renderHook(() => useGoReady(), { wrapper });
    act(() => result.current.arm(both, "abs"));
    expect(result.current.goBlock()).toBe("obj2 离线，不能 GO");
    expect(result.current.goBlock(["1"])).toBeNull();
    await act(async () => { await result.current.go(); await result.current.home(["1", "2"]); });
    expect(warn.mock.calls).toEqual([["obj2 离线，不能 GO"], ["obj2 离线，不能回原"]]);
    expect(moveTargetModel).not.toHaveBeenCalled();
    expect(homeModel).not.toHaveBeenCalled();
  });
});

describe("GO bound to selected poses", () => {
  it("keeps the shadow on the pose after arriving at a hand-set target", async () => {
    const { result, rerender } = renderHook(() => useGoReady(), { wrapper });
    act(() => result.current.bind(new Map([["1", binding(400)]])));
    expect(result.current.state.phase).toBe("armed");
    expect(targetsOf(result.current.state)).toEqual([["1", 400, false]]);

    // 维度控制改目标再 GO
    act(() => result.current.arm([{ objectId: "1", target: { v1: 410 }, current: { v1: 100 } }], "abs"));
    await act(async () => {
      await result.current.go(["1"]);
    });
    expect(moveTargetModel).toHaveBeenCalledWith([expect.objectContaining({ hTargetPosition: 410 })]);
    expect(targetsOf(result.current.state)).toEqual([["1", 410, true]]);

    // 遥测不报 modelStatus：在容差内停够一段时间算到位，回到位姿目标，影子不消失
    pushFrame(rerender, [snapshotOf(1, 410)]);
    waitQuietly(5_000);
    expect(result.current.state.phase).toBe("armed");
    expect(targetsOf(result.current.state)).toEqual([["1", 400, false]]);
  });

  it("clearing a bound object goes back to the pose, and unbinding drops it", () => {
    const { result } = renderHook(() => useGoReady(), { wrapper });
    act(() => result.current.bind(new Map([["1", binding(400)]])));
    act(() => result.current.arm([{ objectId: "1", target: { v1: 420 }, current: {} }], "abs"));
    act(() => result.current.arm([{ objectId: "2", target: { v1: 5 }, current: {} }], "abs"));

    act(() => result.current.cancel());
    expect(targetsOf(result.current.state)).toEqual([["1", 400, false]]);

    act(() => result.current.bind(null));
    expect(result.current.state.phase).toBe("idle");
  });
});

describe("GO marker clears when the motion is over", () => {
  const armAndGo = async (
    result: { current: ReturnType<typeof useGoReady> },
    targets: Record<string, number>,
  ) => {
    act(() =>
      result.current.arm(
        Object.entries(targets).map(([objectId, v1]) => ({ objectId, target: { v1 }, current: { v1: 100 } })),
        "abs",
      ),
    );
    await act(async () => {
      await result.current.go(Object.keys(targets));
    });
    expect(result.current.state.phase).toBe("moving");
  };

  beforeEach(() => {
    live.snapshots = [frameOf(1, 100, IDLE), frameOf(2, 0, IDLE)];
  });

  it("clears once the device stops at the target, although telemetry then goes quiet", async () => {
    const { result, rerender } = renderHook(() => useGoReady(), { wrapper });
    await armAndGo(result, { "1": 410 });

    // 减速进容差、停下（状态变静止），之后物体不动就再也没有帧
    pushFrame(rerender, [frameOf(1, 300, RUNNING), frameOf(2, 0, IDLE)]);
    pushFrame(rerender, [frameOf(1, 409.6, RUNNING), frameOf(2, 0, IDLE)]);
    pushFrame(rerender, [frameOf(1, 410, IDLE), frameOf(2, 0, IDLE)]);
    waitQuietly(5_000);

    expect(result.current.state.phase).toBe("idle");
    expect(result.current.state.entries).toEqual([]);
  });

  it("clears right away when the device reports idle at the target after the start grace", async () => {
    const { result, rerender } = renderHook(() => useGoReady(), { wrapper });
    await armAndGo(result, { "1": 410 });

    pushFrame(rerender, [frameOf(1, 200, RUNNING), frameOf(2, 0, IDLE)]);
    pushFrame(rerender, [frameOf(1, 300, RUNNING), frameOf(2, 0, IDLE)]);
    pushFrame(rerender, [frameOf(1, 380, RUNNING), frameOf(2, 0, IDLE)]);
    pushFrame(rerender, [frameOf(1, 410, IDLE), frameOf(2, 0, IDLE)]);

    expect(result.current.state.phase).toBe("idle");
  });

  it("clears when the move ends short of the target (停止 / limit / alarm)", async () => {
    const { result, rerender } = renderHook(() => useGoReady(), { wrapper });
    await armAndGo(result, { "1": 410 });

    pushFrame(rerender, [frameOf(1, 200, RUNNING), frameOf(2, 0, IDLE)]);
    pushFrame(rerender, [frameOf(1, 230, RUNNING), frameOf(2, 0, IDLE)]);
    pushFrame(rerender, [frameOf(1, 250, RUNNING), frameOf(2, 0, IDLE)]);
    // 按了停止：停在 262，不在容差内
    pushFrame(rerender, [frameOf(1, 262, IDLE), frameOf(2, 0, IDLE)]);

    expect(result.current.state.phase).toBe("idle");
  });

  it("clears a GO to where the device already is, with no telemetry frame after the dispatch", async () => {
    live.snapshots = [frameOf(1, 410, IDLE), frameOf(2, 0, IDLE)];
    const { result } = renderHook(() => useGoReady(), { wrapper });
    await armAndGo(result, { "1": 410 });

    waitQuietly(5_000);

    expect(result.current.state.phase).toBe("idle");
  });

  it("clears each object's marker when that object is done, not only when all are", async () => {
    const { result, rerender } = renderHook(() => useGoReady(), { wrapper });
    await armAndGo(result, { "1": 410, "2": 50 });

    pushFrame(rerender, [frameOf(1, 300, RUNNING), frameOf(2, 10, RUNNING)]);
    pushFrame(rerender, [frameOf(1, 405, RUNNING), frameOf(2, 15, RUNNING)]);
    pushFrame(rerender, [frameOf(1, 410, IDLE), frameOf(2, 20, RUNNING)]);
    pushFrame(rerender, [frameOf(1, 410, IDLE), frameOf(2, 25, RUNNING)]);

    expect(result.current.state.phase).toBe("moving");
    expect(targetsOf(result.current.state)).toEqual([["2", 50, true]]);

    pushFrame(rerender, [frameOf(1, 410, IDLE), frameOf(2, 50, IDLE)]);
    expect(result.current.state.phase).toBe("idle");
  });

  it("keeps the marker while the device is still running, and during the start grace", async () => {
    const { result, rerender } = renderHook(() => useGoReady(), { wrapper });
    await armAndGo(result, { "1": 410 });

    // 刚下发：遥测还报静止、没动
    waitQuietly(1_000);
    expect(result.current.state.phase).toBe("moving");

    pushFrame(rerender, [frameOf(1, 150, RUNNING), frameOf(2, 0, IDLE)]);
    waitQuietly(60_000);
    expect(result.current.state.phase).toBe("moving");
    expect(targetsOf(result.current.state)).toEqual([["1", 410, true]]);
  });

  it("keeps a target re-set while the GO ack is pending as not yet dispatched", async () => {
    let resolveAck: (value: { success: boolean }) => void = () => {};
    moveTargetModel.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveAck = resolve;
        }),
    );
    const { result } = renderHook(() => useGoReady(), { wrapper });
    act(() => result.current.arm([{ objectId: "1", target: { v1: 410 }, current: { v1: 100 } }], "abs"));
    let pending: Promise<void> = Promise.resolve();
    act(() => {
      pending = result.current.go(["1"]);
    });
    // 等 GO 应答时改了目标：新目标没下发，不能标成执行中
    act(() => result.current.arm([{ objectId: "1", target: { v1: 420 }, current: { v1: 100 } }], "abs"));
    await act(async () => {
      resolveAck({ success: true });
      await pending;
    });

    expect(result.current.state.phase).toBe("armed");
    expect(targetsOf(result.current.state)).toEqual([["1", 420, false]]);
  });
});

/** 没有遥测的物体 */
const offlineOf = (id: number): ControlledObjectSnapshot =>
  ({
    descriptor: { id, name: `obj${id}`, status: "offline" },
    positions: null,
    modelStatus: null,
    live: false,
  }) as ControlledObjectSnapshot;

describe("离线时设的影子", () => {
  const targetAt = (v1: number) => [{ objectId: "1", target: { v1 }, current: { v1: 0 } }];

  it("离线能设影子但不能 GO；连上后不会自动运行，按一次 GO 就下发", async () => {
    live.snapshots = [offlineOf(1)];
    const { result, rerender } = renderHook(() => useGoReady(), { wrapper });
    act(() => result.current.arm(targetAt(300), "abs"));
    expect(targetsOf(result.current.state)).toEqual([["1", 300, false]]);
    expect(result.current.goBlock()).toBe("未连接主控，不能 GO");
    await act(async () => { await result.current.go(); });

    live.snapshots = [frameOf(1, 120, IDLE)];
    rerender();
    waitQuietly(60_000);
    expect(moveTargetModel).not.toHaveBeenCalled();
    expect(result.current.goBlock(["1"])).toBeNull();
    await act(async () => { await result.current.go(["1"]); });
    expect(moveTargetModel).toHaveBeenCalledOnce();
    expect(moveTargetModel).toHaveBeenCalledWith([expect.objectContaining({ hTargetPosition: 300 })]);
    expect(result.current.state.entries[0]).toMatchObject({ dispatched: true, offline: undefined });
  });

  it("离线影子没设目标的轴按连上后的实际位置下发，不回 0；还没有实际位置时不能 GO", async () => {
    live.snapshots = [offlineOf(1)];
    const { result, rerender } = renderHook(() => useGoReady(), { wrapper });
    act(() => result.current.arm([{ objectId: "1", target: { v1: 300 }, current: { v1: 0, v2: 5 } }], "abs"));
    live.snapshots = [{ ...frameOf(1, 0, IDLE), positions: null } as ControlledObjectSnapshot];
    rerender();
    expect(result.current.goBlock()).toBe("还没收到实际位置，不能 GO");
    await act(async () => { await result.current.go(); });
    expect(moveTargetModel).not.toHaveBeenCalled();

    live.snapshots = [{ ...frameOf(1, 120, IDLE), positions: { h: 120, p: 30, y: 45 } } as ControlledObjectSnapshot];
    rerender();
    await act(async () => { await result.current.go(); });
    expect(moveTargetModel).toHaveBeenCalledWith([
      expect.objectContaining({ hTargetPosition: 300, pTargetPosition: 30, yTargetPosition: 45 }),
    ]);
  });

  it("联机时设好后断了线，再连上可以直接 GO", async () => {
    live.snapshots = [frameOf(1, 100, IDLE)];
    const { result, rerender } = renderHook(() => useGoReady(), { wrapper });
    act(() => result.current.arm(targetAt(300), "abs"));
    live.snapshots = [offlineOf(1)];
    rerender();
    expect(result.current.goBlock()).toBe("未连接主控，不能 GO");
    live.snapshots = [frameOf(1, 100, IDLE)];
    rerender();
    expect(result.current.goBlock()).toBeNull();
    await act(async () => { await result.current.go(); });
    expect(moveTargetModel).toHaveBeenCalledOnce();
  });

  it("硬件版换主控会话时，联机目标清掉，离线影子留下，可以直接 GO", () => {
    const mode = vi.spyOn(panel, "isHardwareEnabled").mockReturnValue(true);
    plc.sessions = testSessions(DEVICES, {});
    live.snapshots = [offlineOf(1), frameOf(2, 0, IDLE)];
    try {
      const { result, rerender } = renderHook(() => useGoReady(), { wrapper });
      act(() => result.current.arm([...targetAt(300), { objectId: "2", target: { v1: 50 }, current: { v1: 0 } }], "abs"));
      plc.sessions = testSessions(DEVICES, { 1: { id: 8 }, 2: { id: 9 } });
      live.snapshots = [frameOf(1, 0, IDLE), frameOf(2, 0, IDLE)];
      rerender();
      expect(targetsOf(result.current.state)).toEqual([["1", 300, false]]);
      expect(result.current.goBlock()).toBeNull();
    } finally {
      mode.mockRestore();
    }
  });

  it("有一台未耦合就整组不发并说明是哪台，耦合后直接 GO", async () => {
    const warn = vi.mocked(toast.warning).mockClear();
    live.snapshots = [frameOf(1, 100, IDLE), frameOf(2, 0, UNCOUPLED)];
    const { result, rerender } = renderHook(() => useGoReady(), { wrapper });
    act(() => result.current.arm([...targetAt(300), { objectId: "2", target: { v1: 50 }, current: { v1: 0 } }], "abs"));
    expect(result.current.goBlock()).toBe("obj2 未耦合，不能 GO");
    expect(result.current.goBlock(["1"])).toBeNull();
    await act(async () => { await result.current.go(); });
    expect(moveTargetModel).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith("obj2 未耦合，不能 GO");

    live.snapshots = [frameOf(1, 100, UNCOUPLED), frameOf(2, 0, UNCOUPLED)];
    rerender();
    expect(result.current.goBlock()).toBe("obj1 等 2 台未耦合，不能 GO");

    live.snapshots = [frameOf(1, 100, IDLE), frameOf(2, 0, IDLE)];
    rerender();
    await act(async () => { await result.current.go(); });
    expect(moveTargetModel).toHaveBeenCalledOnce();
  });

  it("离线时不能回原", async () => {
    live.snapshots = [offlineOf(1)];
    const { result } = renderHook(() => useGoReady(), { wrapper });
    await act(async () => { await result.current.home(["1"]); });
    expect(moveTargetModel).not.toHaveBeenCalled();
    expect(result.current.runs).toEqual([]);
  });
});

describe("GO、回原的进度和点动接管", () => {
  const stopModel = vi.fn(async () => ({ success: true }));
  const phases = (result: { current: ReturnType<typeof useGoReady> }) =>
    result.current.runs.map((run) => [run.objectId, run.kind, run.phase]);
  const startHome = async (ids = ["1"]) => {
    live.snapshots = [frameOf(1, 100, IDLE), frameOf(2, 80, IDLE)];
    const hook = renderHook(() => useGoReady(), { wrapper });
    await act(async () => { await hook.result.current.home(ids); });
    pushFrame(hook.rerender, [frameOf(1, 95, RUNNING), frameOf(2, 75, RUNNING)]);
    pushFrame(hook.rerender, [frameOf(1, 80, RUNNING), frameOf(2, 60, RUNNING)]);
    waitQuietly(1000);
    return hook;
  };
  const askJog = (result: { current: ReturnType<typeof useGoReady> }, ids = [1]) => {
    let clearance!: ReturnType<ReturnType<typeof useGoReady>["clearForJog"]>;
    act(() => { clearance = result.current.clearForJog(ids); });
    return clearance;
  };

  beforeEach(() => {
    stopModel.mockReset();
    stopModel.mockResolvedValue({ success: true });
    window.csocketApi = { moveTargetModel, stopModel } as unknown as Window["csocketApi"];
  });

  it("GO 走完给出到位结果，过几秒收起；半路停下的结果留着，直到再设目标", async () => {
    live.snapshots = [frameOf(1, 100, IDLE)];
    const { result, rerender } = renderHook(() => useGoReady(), { wrapper });
    const goTo = async (v1: number) => {
      act(() => result.current.arm([{ objectId: "1", target: { v1 }, current: {} }], "abs"));
      await act(async () => { await result.current.go(["1"]); });
    };
    await goTo(410);
    expect(phases(result)).toEqual([["1", "go", "moving"]]);
    pushFrame(rerender, [frameOf(1, 300, RUNNING)]);
    waitQuietly(1500);
    pushFrame(rerender, [frameOf(1, 410, IDLE)]);
    expect(phases(result)).toEqual([["1", "go", "arrived"]]);
    waitQuietly(6000);
    expect(result.current.runs).toEqual([]);

    await goTo(100);
    pushFrame(rerender, [frameOf(1, 300, RUNNING)]);
    waitQuietly(1500);
    pushFrame(rerender, [frameOf(1, 250, IDLE)]);
    waitQuietly(60_000);
    expect(phases(result)).toEqual([["1", "go", "stopped"]]);
    act(() => result.current.arm([{ objectId: "1", target: { v1: 200 }, current: {} }], "abs"));
    expect(result.current.runs).toEqual([]);
  });

  it("GO 没被接受时不留进度，保持准备状态", async () => {
    moveTargetModel.mockResolvedValueOnce({ success: false });
    const { result } = renderHook(() => useGoReady(), { wrapper });
    act(() => result.current.arm([{ objectId: "1", target: { v1: 410 }, current: { v1: 100 } }], "abs"));
    await act(async () => { await result.current.go(); });
    expect(result.current.runs).toEqual([]);
    expect(result.current.state.phase).toBe("armed");
  });

  it("回原中点动：先停、等应答和停稳才放行，回原显示被打断；停止只发一次", async () => {
    let ack!: (result: { success: boolean }) => void;
    const { result, rerender } = await startHome();
    expect(moveTargetModel).toHaveBeenCalledWith([expect.objectContaining({ deviceId: 1, hTargetPosition: 0 })]);
    stopModel.mockReturnValueOnce(new Promise((resolve) => { ack = resolve; }));

    expect(askJog(result)).toEqual({ state: "wait", notice: "正在停止回原，停稳后点动" });
    expect(stopModel).toHaveBeenCalledWith([{ deviceId: 1 }]);
    expect(phases(result)).toEqual([["1", "home", "interrupted"]]);
    // 遥测先报静止、停止还没应答，不放行
    pushFrame(rerender, [frameOf(1, 70, IDLE), frameOf(2, 75, RUNNING)]);
    expect(askJog(result).state).toBe("wait");
    // 应答了但又报在减速，也不放行
    await act(async () => { ack({ success: true }); });
    pushFrame(rerender, [frameOf(1, 69, RUNNING), frameOf(2, 75, RUNNING)]);
    expect(askJog(result).state).toBe("wait");
    pushFrame(rerender, [frameOf(1, 68, IDLE), frameOf(2, 75, RUNNING)]);
    expect(askJog(result)).toEqual({ state: "ready" });
    expect(stopModel).toHaveBeenCalledOnce();
    expect(phases(result)).toEqual([["1", "home", "interrupted"]]);
  });

  it("刚按回原、遥测还报静止时点动，也先停下，过了起步时间才放行", async () => {
    live.snapshots = [frameOf(1, 100, IDLE), frameOf(2, 80, IDLE)];
    const { result } = renderHook(() => useGoReady(), { wrapper });
    await act(async () => { await result.current.home(["1"]); });
    await act(async () => { result.current.clearForJog([1]); });
    expect(stopModel).toHaveBeenCalledOnce();
    waitQuietly(1000);
    expect(askJog(result).state).toBe("wait");
    waitQuietly(600);
    expect(askJog(result)).toEqual({ state: "ready" });
  });

  it("停止失败时不放行点动，继续跟踪回原，重按会再停一次", async () => {
    stopModel.mockResolvedValueOnce({ success: false });
    const { result } = await startHome();
    await act(async () => { result.current.clearForJog([1]); });
    expect(phases(result)).toEqual([["1", "home", "moving"]]);
    expect(askJog(result)).toEqual({ state: "blocked", notice: "回原没有停下，请按「停止」或松开后重试" });
    expect(stopModel).toHaveBeenCalledOnce();
    await act(async () => { result.current.clearForJog([1]); });
    expect(stopModel).toHaveBeenCalledTimes(2);
  });

  it("短按点动打断回原后可以收起结果；停止还没应答时留着，收起后仍要等停稳才能点动", async () => {
    let ack!: (result: { success: boolean }) => void;
    const { result } = await startHome();
    stopModel.mockReturnValueOnce(new Promise((resolve) => { ack = resolve; }));
    askJog(result);
    act(() => result.current.dismissRuns());
    expect(phases(result)).toEqual([["1", "home", "interrupted"]]);
    await act(async () => { ack({ success: true }); });
    act(() => result.current.dismissRuns());
    expect(result.current.runs).toEqual([]);
    expect(askJog(result).state).toBe("wait");
  });

  it("只停选中的物体，别的继续回原；总停止时在走的都记为停止，也不放行点动", async () => {
    const { result } = await startHome(["1", "2"]);
    expect(askJog(result, [2]).state).toBe("wait");
    expect(stopModel).toHaveBeenCalledWith([{ deviceId: 2 }]);
    expect(phases(result)).toEqual([["1", "home", "moving"], ["2", "home", "interrupted"]]);
    let end!: () => void;
    act(() => { end = beginAllStop(); });
    expect(phases(result)).toEqual([["1", "home", "stopped"], ["2", "home", "interrupted"]]);
    expect(askJog(result, [1])).toEqual({ state: "blocked", notice: "正在总停止，结束后再操作" });
    act(() => end());
  });

  it("走的过程中断线，结果写明未确认；没有在走的时候点动直接放行", async () => {
    const { result, rerender } = await startHome();
    live.snapshots = [offlineOf(1), offlineOf(2)];
    rerender();
    expect(phases(result)).toEqual([["1", "home", "lost"]]);
    live.snapshots = [frameOf(1, 60, IDLE), frameOf(2, 60, IDLE)];
    rerender();
    expect(askJog(result)).toEqual({ state: "ready" });
    expect(stopModel).not.toHaveBeenCalled();
    // 连上后还在往回走：结果未知也要先停
    live.snapshots = [frameOf(1, 50, RUNNING), frameOf(2, 60, IDLE)];
    rerender();
    expect(askJog(result).state).toBe("wait");
    expect(stopModel).toHaveBeenCalledWith([{ deviceId: 1 }]);
  });
});
