// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { panel } from "@/app/panel/panel-events";
import type { PanelMotionTarget } from "@/app/panel/panel-motion";
import { DisplayLengthUnitProvider } from "@/app/project/display-length-unit-provider";
import { setManualHold } from "@/app/hot-standby/manual-hold-registry";
import { BuildDebugBar } from "./build-debug-bar";
import { fetchDebugPanelSpeeds } from "./build-debug-native";
import { useDebugPanelMotion } from "./debug-panel-motion";

const runtime = vi.hoisted(() => ({
  target: vi.fn(), selection: [11, 12], permission: true, plc: "1:1" as string | null,
  status: "idle", alarm: 0, rotary: false, armed: true, coupled: false,
  params: {} as Record<number, Record<string, number | string>>,
}));
vi.mock("@/app/panel/panel-motion", () => ({
  usePanelMotionTarget: runtime.target,
  usePanelMotion: () => ({ axes: [{ value: 42, enabled: true }] }),
}));
vi.mock("@/app/project/use-project", () => ({ useProject: () => ({ currentProject: { id: "A" } }) }));
vi.mock("@/app/auth/permissions", () => ({
  usePermissions: () => ({ can: (key: string) => key === "build.debug" && runtime.permission }),
}));
vi.mock("../../hooks/plc-runtime-provider", () => ({ usePlcSessions: () => ({ keyOf: () => runtime.plc }) }));
vi.mock("../../hooks/use-project-store", () => ({
  useProjectStore: () => {
    const motors = [11, 12].map(id => ({
      id, plcId: 1, productModel: "提升轴", busNo: 0, axisType: runtime.rotary && id === 12 ? 1 : 0,
      params: runtime.params[id] ?? {},
    }));
    return { motors, findMotor: (id: number) => motors.find(motor => motor.id === id) };
  },
}));
vi.mock("./build-debug-context", () => ({
  useBuildDebug: () => ({
    armed: runtime.armed, primaryMotorId: 11, selectedMotorIds: new Set(runtime.selection),
    isMotorOnline: () => true, isMotorSelectable: () => !runtime.coupled,
    telemetryOf: (id: number) => ({
      status: id === 11 ? runtime.status : "idle", values: { driveAlarmCode: runtime.alarm },
    }),
    displayPositionOf: () => 0, stop: vi.fn(),
  }),
}));

const pane = (layout: "bar" | "panel" = "panel") => (
  <DisplayLengthUnitProvider initialUnit="mm"><BuildDebugBar layout={layout} /></DisplayLengthUnitProvider>
);
const target = () => runtime.target.mock.lastCall?.[0] as PanelMotionTarget | null;
type CustomParams = Parameters<typeof useDebugPanelMotion>[0]["customParams"];
const renderMotion = (initialProps: CustomParams = null) => renderHook(
  (customParams: CustomParams) => useDebugPanelMotion({
    ids: runtime.selection, selection: "A", plcSession: runtime.plc, panelSession: 8,
    rangeProtect: false, available: true, customParams,
  }),
  {
    initialProps,
    wrapper: ({ children }) => <DisplayLengthUnitProvider initialUnit="mm">{children}</DisplayLengthUnitProvider>,
  },
);
const read = vi.fn();
const row = (deviceId: number, defaultVelocity: number) => ({
  deviceId, defaultVelocity, defaultAcceleration: 40, defaultDeceleration: 40, maximumStroke: 1000,
});

beforeEach(() => {
  Object.assign(runtime, { selection: [11, 12], permission: true, plc: "1:1", status: "idle", alarm: 0,
    rotary: false, armed: true, coupled: false, params: {} });
  runtime.target.mockClear();
  vi.spyOn(panel, "getStatus").mockReturnValue({ state: "online", consoleId: "desk", session: 8 });
  vi.spyOn(panel, "hasConfiguredHardware").mockReturnValue(true);
  read.mockReset().mockResolvedValue({ success: true, data: [row(11, 80), { paramCount: row(12, 35) }] });
  vi.stubGlobal("csocketApi", { readAxisRunParamMotor: read, configureAxisRunParamMotor: vi.fn(async () => ({ success: true })) });
});

afterEach(() => {
  cleanup();
  setManualHold("panel-jog", null);
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("实轴调试的面板点动", () => {
  it("首批回读未返回时屏幕可按默认档点动，改为自定义后按钮和 P 使用同一组参数", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    runtime.params = { 11: { maxAxisVelocity: 40 }, 12: { maxAxisVelocity: 70, axisDirection: 1 } };
    let finish!: () => void;
    read.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ success: true, data: [row(11, 38), row(12, 59)] });
    }));
    const jogMotor = vi.fn(async () => ({ success: true }));
    vi.stubGlobal("csocketApi", { readAxisRunParamMotor: read, jogMotor });
    render(pane());
    expect(target()).toBeNull();
    expect(screen.getByRole("meter", { name: "P 摇杆" }).textContent).toContain("读取点动速度中");
    const up = screen.getByRole("button", { name: "向上点动" });
    await act(async () => fireEvent.pointerDown(up));
    expect(jogMotor).toHaveBeenCalledWith([
      { deviceId: 11, direction: 2, rangeProtectEnable: 0 },
      { deviceId: 12, direction: 1, rangeProtectEnable: 0 },
    ]);
    await act(async () => fireEvent.pointerUp(up));
    fireEvent.click(screen.getByRole("checkbox", { name: "默认速度" }));
    expect(target()).toBeNull();
    fireEvent.change(screen.getByRole("spinbutton", { name: "点动速度 mm/s" }), { target: { value: "24.3" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "点动加减速度 mm/s²" }), { target: { value: "65" } });
    expect(target()?.axes[0]?.deviceParams).toEqual({
      11: { maxSpeed: 24.3, acceleration: 65, accelSeconds: 0 },
      12: { maxSpeed: 24.3, acceleration: 65, accelSeconds: 0 },
    });
    await act(async () => finish());
    expect(target()?.axes[0]?.maxSpeed).toBe(24.3);
    expect(read).toHaveBeenCalledOnce();
    expect(jogMotor).toHaveBeenCalledTimes(2);
  });

  it("下屏仅显示 P，逐台保留主控默认速度和电机方向，限位和运动反馈实时生效", async () => {
    runtime.params = { 11: { maxAxisVelocity: 65.77 }, 12: { axisDirection: "1", maxAxisVelocity: 40 } };
    const view = render(pane());
    expect(screen.getByRole("meter", { name: "P 摇杆" }).getAttribute("aria-valuenow")).toBe("42");
    expect(screen.getAllByRole("meter")).toHaveLength(1);
    await waitFor(() => expect(target()).toMatchObject({
      kind: "motor", rangeProtect: false,
      axes: [{
        ids: [11, 12], maxSpeed: 65.7, running: false, accelSeconds: 0,
        motorDirections: { 11: 0, 12: 1 },
        deviceParams: { 11: { maxSpeed: 65.7, accelSeconds: 0 }, 12: { maxSpeed: 35, accelSeconds: 0 } },
      }, null, null],
    }));
    expect(read).toHaveBeenCalledWith([{ deviceId: 11 }, { deviceId: 12 }]);
    const key = target()?.key;
    runtime.status = "moving";
    view.rerender(pane());
    expect(target()?.axes[0]?.running).toBe(true);
    expect(target()?.key).toBe(key);
    fireEvent.click(screen.getByText("限制范围"));
    expect(target()?.rangeProtect).toBe(true);
    expect(target()?.key).not.toBe(key);
    expect(read).toHaveBeenCalledOnce();
    runtime.selection = [];
    view.rerender(pane());
    expect(target()).toBeNull();
  });

  it("单屏未勾选时沿用主选轴，迟到的旧参数不得覆盖切换后的目标", async () => {
    let finish!: () => void;
    read.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ success: true, data: [row(11, 99)] });
    }));
    runtime.selection = [];
    const view = render(pane("bar"));
    expect(screen.getByRole("meter", { name: "P 摇杆" })).toBeTruthy();
    expect(read).toHaveBeenCalledWith([{ deviceId: 11 }]);
    runtime.selection = [12];
    runtime.rotary = true;
    view.rerender(pane("bar"));
    await waitFor(() => expect(target()?.axes[0]).toMatchObject({ ids: [12], maxSpeed: 35, detail: "上限 35 °/s" }));
    await act(async () => finish());
    expect(target()?.axes[0]?.ids).toEqual([12]);
  });

  it("重新设置参数后只接受主控再次回读的速度", async () => {
    const view = render(pane());
    await waitFor(() => expect(target()?.axes[0]?.maxSpeed).toBe(80));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "设置调试参数" })));
    expect(target()).toBeNull();
    fireEvent.change(screen.getByRole("spinbutton", { name: "默认运行速度 mm/s" }), { target: { value: "90" } });
    read.mockResolvedValue({ success: true, data: [row(11, 77), row(12, 78)] });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "应用参数" })));
    await waitFor(() => expect(target()?.axes[0]?.deviceParams).toMatchObject({ 11: { maxSpeed: 77 }, 12: { maxSpeed: 78 } }));
    runtime.plc = null;
    view.rerender(pane());
    expect(target()).toBeNull();
  });

  it("无权限、页面未激活、耦合、混合轴、报警及非运行态均不得点动", async () => {
    const view = render(pane());
    await waitFor(() => expect(target()).not.toBeNull());
    for (const change of [{ permission: false }, { armed: false }, { coupled: true }, { rotary: true }, { alarm: 17 }, { status: "error" }]) {
      Object.assign(runtime, { permission: true, armed: true, coupled: false, rotary: false, alarm: 0 }, change);
      view.rerender(pane());
      expect(target()).toBeNull();
    }
    expect(read).toHaveBeenCalledOnce();
  });

  it("实轴回读上限向下保留一位小数，低于 0.1 时整组不可点动", async () => {
    read.mockResolvedValueOnce({ success: true, data: [row(11, 20), row(12, 0.19)] });
    expect(await fetchDebugPanelSpeeds([11, 12])).toEqual(new Map([[11, 20], [12, 0.1]]));
    read.mockResolvedValueOnce({ success: true, data: [row(11, 20), row(12, 0.09)] });
    expect(await fetchDebugPanelSpeeds([11, 12])).toBeNull();
  });

  it("主控拒绝、缺项、重复、非正或非数值的回读均不得回退到表单默认值", async () => {
    for (const data of [[], [{ deviceId: 11 }], [{ deviceId: 11, defaultVelocity: "20" }],
      [row(11, 0)], [row(11, -1)], [row(11, NaN)], [row(11, 50), row(11, 60)]]) {
      read.mockResolvedValueOnce({ success: true, data });
      expect(await fetchDebugPanelSpeeds([11])).toBeNull();
    }
    read.mockResolvedValueOnce({ success: false, data: [row(11, 40)] });
    expect(await fetchDebugPanelSpeeds([11])).toBeNull();
  });

  it("空闲每 5 秒刷新，过期撤销旧目标，回读很慢时不并发重读，失败后自动重试", async () => {
    vi.useFakeTimers();
    const { result } = renderMotion();
    expect(target()).toBeNull();
    expect(result.current).toBe("读取点动速度中");
    await act(async () => {});
    expect(result.current).toBeNull();
    expect(target()?.axes[0]?.maxSpeed).toBe(80);
    let finish!: () => void;
    read.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ success: true, data: [row(11, 30), row(12, 60)] });
    }));
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(read).toHaveBeenCalledTimes(2);
    expect(target()?.axes[0]?.maxSpeed).toBe(80);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(read).toHaveBeenCalledTimes(2);
    expect(target()).toBeNull();
    expect(result.current).toBe("读取点动速度中");
    await act(async () => finish());
    expect(target()?.axes[0]?.maxSpeed).toBe(60);
    read.mockRejectedValueOnce(new Error("timeout"));
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(target()).toBeNull();
    expect(result.current).toContain("重试");
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(target()?.axes[0]?.maxSpeed).toBe(80);
  });

  it("按住时锁定整组速度，连起动应答前到达的刷新和过期也不能打断点动", async () => {
    vi.useFakeTimers();
    renderMotion();
    await act(async () => {});
    let finish!: () => void;
    read.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ success: true, data: [row(11, 1), row(12, 2)] });
    }));
    await act(() => vi.advanceTimersByTimeAsync(5000));
    act(() => setManualHold("panel-jog", [11, 12]));
    await act(async () => finish());
    await act(() => vi.advanceTimersByTimeAsync(15000));
    expect(read).toHaveBeenCalledTimes(2);
    expect(target()?.axes[0]?.maxSpeed).toBe(80);
    read.mockResolvedValueOnce({ success: true, data: [row(11, 88), row(12, 22)] });
    await act(async () => setManualHold("panel-jog", null));
    expect(read).toHaveBeenCalledTimes(3);
    expect(target()?.axes[0]?.maxSpeed).toBe(88);
  });

  it("自定义档立即采用同一速度和加减速度，默认档迟到回包及非法参数都不能替换目标", async () => {
    runtime.params = { 11: { maxAxisVelocity: 65, axisDirection: "0" }, 12: { maxAxisVelocity: 80, axisDirection: 1 } };
    let finish!: () => void;
    read.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ success: true, data: [row(11, 10), row(12, 20)] });
    }));
    const { result, rerender } = renderMotion();
    const custom = { velocity: 50.1, acceleration: 70 };
    rerender(custom);
    expect(result.current).toBeNull();
    await act(async () => finish());
    expect(target()?.axes[0]).toMatchObject({
      maxSpeed: 50.1, motorDirections: { 11: 0, 12: 1 },
      deviceParams: { 11: { maxSpeed: 50.1, acceleration: 70 }, 12: { maxSpeed: 50.1, acceleration: 70 } },
    });
    for (const change of [{ velocity: 0 }, { velocity: 65.1 }, { velocity: 1.23 }, { acceleration: 0 }, { acceleration: 1.2 }]) {
      rerender({ ...custom, ...change });
      expect(target()).toBeNull();
    }
    const invalidParams: Array<Record<string, number>> = [{}, { maxAxisVelocity: 0 }, { maxAxisVelocity: 80, axisDirection: 3 }];
    for (const params of invalidParams) {
      runtime.params[12] = params;
      rerender(custom);
      expect(target()).toBeNull();
    }
    expect(read).toHaveBeenCalledOnce();
    runtime.params[12] = { maxAxisVelocity: 80 };
    await act(async () => rerender(null));
    expect(read).toHaveBeenCalledTimes(2);
    expect(target()?.axes[0]?.maxSpeed).toBe(65);
  });
});
