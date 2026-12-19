// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { panel } from "@/app/panel/panel-events";
import type { PanelMotionTarget } from "@/app/panel/panel-motion";
import { DisplayLengthUnitProvider } from "@/app/project/display-length-unit-provider";
import { BuildDebugBar } from "./build-debug-bar";
import { fetchDebugPanelSpeed } from "./build-debug-native";

const runtime = vi.hoisted(() => ({
  target: vi.fn(), selection: [11, 12], permission: true, plc: Symbol() as symbol | null,
  status: "idle", alarm: 0, rotary: false, armed: true, coupled: false,
}));
vi.mock("@/app/panel/panel-motion", () => ({
  usePanelMotionTarget: runtime.target,
  usePanelMotion: () => ({ axes: [{ value: 42, enabled: true }] }),
}));
vi.mock("@/app/project/use-project", () => ({ useProject: () => ({ currentProject: { id: "A" } }) }));
vi.mock("@/app/auth/permissions", () => ({
  usePermissions: () => ({ can: (key: string) => key === "build.debug" && runtime.permission }),
}));
vi.mock("../../hooks/plc-runtime-provider", () => ({ usePhysicalPlcSession: () => runtime.plc }));
vi.mock("../../hooks/use-project-store", () => ({
  useProjectStore: () => {
    const motors = [11, 12].map(id => ({ id, plcId: 1, productModel: "提升轴", busNo: 0, axisType: runtime.rotary && id === 12 ? 1 : 0 }));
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
const read = vi.fn();
const row = (deviceId: number, defaultVelocity: number) => ({
  deviceId, defaultVelocity, defaultAcceleration: 40, defaultDeceleration: 40, maximumStroke: 1000,
});

beforeEach(() => {
  Object.assign(runtime, { selection: [11, 12], permission: true, plc: Symbol(), status: "idle", alarm: 0,
    rotary: false, armed: true, coupled: false });
  runtime.target.mockClear();
  vi.spyOn(panel, "getStatus").mockReturnValue({ state: "online", consoleId: "desk", session: 8 });
  vi.spyOn(panel, "hasConfiguredHardware").mockReturnValue(true);
  read.mockReset().mockResolvedValue({ success: true, data: [row(11, 80), { paramCount: row(12, 35) }] });
  vi.stubGlobal("csocketApi", { readAxisRunParamMotor: read, configureAxisRunParamMotor: vi.fn(async () => ({ success: true })) });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("实轴调试的面板点动", () => {
  it("下屏仅显示 P，按整组选取主控回读的最低速度，限位和运动反馈实时生效", async () => {
    const view = render(pane());
    expect(screen.getByRole("meter", { name: "P 摇杆" }).getAttribute("aria-valuenow")).toBe("42");
    expect(screen.getAllByRole("meter")).toHaveLength(1);
    await waitFor(() => expect(target()).toMatchObject({
      kind: "motor", rangeProtect: false,
      axes: [{ ids: [11, 12], maxSpeed: 35, running: false, accelSeconds: 0 }, null, null],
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
    await waitFor(() => expect(target()?.axes[0]?.maxSpeed).toBe(35));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "设置调试参数" })));
    expect(target()).toBeNull();
    fireEvent.change(screen.getByRole("spinbutton", { name: "默认运行速度 mm/s" }), { target: { value: "90" } });
    read.mockResolvedValue({ success: true, data: [row(11, 77), row(12, 78)] });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "应用参数" })));
    await waitFor(() => expect(target()?.axes[0]?.maxSpeed).toBe(77));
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
    expect(await fetchDebugPanelSpeed([11, 12])).toBe(0.1);
    read.mockResolvedValueOnce({ success: true, data: [row(11, 20), row(12, 0.09)] });
    expect(await fetchDebugPanelSpeed([11, 12])).toBeNull();
  });

  it("主控拒绝、缺项、重复、非正或非数值的回读均不得回退到表单默认值", async () => {
    for (const data of [[], [{ deviceId: 11 }], [{ deviceId: 11, defaultVelocity: "20" }],
      [row(11, 0)], [row(11, -1)], [row(11, NaN)], [row(11, 50), row(11, 60)]]) {
      read.mockResolvedValueOnce({ success: true, data });
      expect(await fetchDebugPanelSpeed([11])).toBeNull();
    }
    read.mockResolvedValueOnce({ success: false, data: [row(11, 40)] });
    expect(await fetchDebugPanelSpeed([11])).toBeNull();
  });
});
