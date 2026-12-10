// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DisplayLengthUnitProvider } from "@/app/project/display-length-unit-provider";
import type { DisplayLengthUnit } from "@/app/project/display-length-units";
import { BuildDebugBar } from "./build-debug-bar";
import { panel } from "@/app/panel/panel-events";

const runtime = vi.hoisted(() => ({
  permission: true, projectId: "A", session: Symbol() as symbol | null, selection: [11, 12, 13], online: [11, 12],
}));
vi.mock("@/app/project/use-project", () => ({ useProject: () => ({ currentProject: { id: runtime.projectId } }) }));
vi.mock("@/app/auth/permissions", () => ({
  usePermissions: () => ({ can: (permission: string) => permission === "build.debug" && runtime.permission }),
}));
vi.mock("../../hooks/plc-runtime-provider", () => ({
  usePhysicalPlcSession: () => runtime.session,
}));

vi.mock("@/app/pages/console/hooks/use-project-store", () => ({
  useProjectStore: () => ({ motors: [], findMotor: () => undefined }),
}));

vi.mock("./build-debug-context", () => ({
  useBuildDebug: () => ({
    primaryMotorId: 11,
    selectedMotorIds: new Set(runtime.selection),
    isMotorOnline: (id: number) => runtime.online.includes(id),
    telemetryOf: (id: number) => ({ status: id === 11 ? "error" : "idle", values: {} }),
    displayPositionOf: (id: number) => id === 11 ? 1200.3 : 300.1,
    stop: vi.fn(),
  }),
}));

const moveAbsMotor = vi.fn(async () => ({ success: true }));

const openRelativeMove = (unit: DisplayLengthUnit) => {
  render(
    <DisplayLengthUnitProvider initialUnit={unit}>
      <BuildDebugBar />
    </DisplayLengthUnitProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "位置移动" }));
  fireEvent.click(screen.getByRole("radio", { name: "相对" }));
  return within(screen.getByRole("group", { name: "相对微调" }));
};

beforeEach(() => {
  Object.assign(runtime, { permission: true, projectId: "A", session: Symbol(), selection: [11, 12, 13], online: [11, 12] });
  moveAbsMotor.mockClear();
  vi.stubGlobal("csocketApi", { moveAbsMotor });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("搭建调试实体功能键", () => {
  it("展开后检测主电机、使能所选在线电机，取消复位时不发命令", async () => {
    const commTestMotor = vi.fn(async () => ({ success: true }));
    const enableMotor = vi.fn(async () => ({ success: true }));
    const resetAlarmMotor = vi.fn(async () => ({ success: true }));
    vi.stubGlobal("csocketApi", { commTestMotor, enableMotor, resetAlarmMotor });
    const { container } = render(
      <DisplayLengthUnitProvider initialUnit="mm">
        <BuildDebugBar />
      </DisplayLengthUnitProvider>,
    );
    expect(container.querySelector("[data-panel-command]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "展开更多操作" }));
    const button = (command: string) => container.querySelector<HTMLButtonElement>(`[data-panel-command="${command}"]`)!;
    expect(button("Reset").dataset.panelState).toBe("warning");
    expect(button("Enable").dataset.panelState).toBeUndefined();
    await act(async () => fireEvent.click(button("Check")));
    expect(commTestMotor).toHaveBeenCalledWith([{ deviceId: 11 }]);
    await act(async () => fireEvent.click(button("Enable")));
    expect(enableMotor).toHaveBeenCalledWith([{ deviceId: 11, enableFlag: 1 }, { deviceId: 12, enableFlag: 1 }]);
    await act(async () => fireEvent.click(button("Reset")));
    const dialog = screen.getByRole("alertdialog", { name: "报警复位" });
    expect(dialog.dataset.panelPendingCommand).toBe("Reset");
    expect(within(dialog).getByText("对 2 台电机执行报警复位？")).toBeTruthy();
    expect(button("Reset").dataset.panelState).toBe("pending");
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(resetAlarmMotor).not.toHaveBeenCalled();
    expect(button("Reset").dataset.panelState).toBe("warning");
  });

  const bar = () => <DisplayLengthUnitProvider initialUnit="mm"><BuildDebugBar /></DisplayLengthUnitProvider>;
  const openReset = () => {
    const view = render(bar());
    fireEvent.click(screen.getByRole("button", { name: "展开更多操作" }));
    fireEvent.click(screen.getByRole("button", { name: "复位" }));
    return view;
  };

  it("确认前不下发，只复位开窗时的在线电机，发送中维持等待灯态", async () => {
    runtime.session = null;
    let acknowledge!: () => void;
    const resetAlarmMotor = vi.fn(() => new Promise((resolve) => { acknowledge = () => resolve({ success: true }); }));
    vi.stubGlobal("csocketApi", { resetAlarmMotor });
    const view = openReset();
    expect(resetAlarmMotor).not.toHaveBeenCalled();
    runtime.selection = [12, 13, 11];
    view.rerender(bar());
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    expect(resetAlarmMotor).toHaveBeenCalledOnce();
    expect(resetAlarmMotor).toHaveBeenCalledWith([{ deviceId: 11 }, { deviceId: 12 }]);
    const button = screen.getByRole("button", { name: "复位" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.dataset.panelState).toBe("pending");
    await act(async () => acknowledge());
    expect(button.disabled).toBe(false);
    expect(button.dataset.panelState).toBe("warning");
  });

  it.each(["换成同数量的电机", "电机离线", "权限撤销", "主控会话切换", "切换工程"])("%s 后原确认失效", (change) => {
    const resetAlarmMotor = vi.fn();
    vi.stubGlobal("csocketApi", { resetAlarmMotor });
    const view = openReset();
    expect(screen.getByRole("alertdialog", { name: "报警复位" })).toBeTruthy();
    if (change === "换成同数量的电机") {
      runtime.selection = [11, 14];
      runtime.online = [11, 12, 14];
    } else if (change === "电机离线") runtime.online = [12];
    else if (change === "权限撤销") runtime.permission = false;
    else if (change === "切换工程") runtime.projectId = "B";
    else runtime.session = Symbol();
    view.rerender(bar());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    runtime.selection = [11, 12, 13];
    runtime.online = [11, 12];
    runtime.permission = true;
    view.rerender(bar());
    expect(screen.queryByRole("button", { name: "确定" })).toBeNull();
    expect(resetAlarmMotor).not.toHaveBeenCalled();
  });

  it("确认前发生总停，即使界面尚未刷新也不复位", () => {
    const resetAlarmMotor = vi.fn();
    vi.stubGlobal("csocketApi", { resetAlarmMotor });
    openReset();
    const snapshot = panel.getStatus();
    vi.spyOn(panel, "getStatus").mockReturnValue({ ...snapshot, stopGeneration: 1, stopBlocked: true });
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    expect(resetAlarmMotor).not.toHaveBeenCalled();
  });
});

describe("搭建调试相对移动", () => {
  it("加减快捷位移时累计待执行值，按执行后才移动在线电机", async () => {
    const presets = openRelativeMove("cm");
    const input = screen.getByRole("spinbutton", { name: "待执行位移 cm" }) as HTMLInputElement;
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "2.4" } });
    expect(presets.getAllByRole("button")).toHaveLength(12);
    fireEvent.click(presets.getByRole("button", { name: "相对位移 +0.05 cm" }));
    fireEvent.click(presets.getByRole("button", { name: "相对位移 +1 cm" }));
    fireEvent.click(presets.getByRole("button", { name: "相对位移 −0.01 cm" }));
    expect(input.value).toBe("3.44");
    expect(moveAbsMotor).not.toHaveBeenCalled();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "执行" })));
    expect(moveAbsMotor).toHaveBeenCalledTimes(1);
    expect(moveAbsMotor).toHaveBeenCalledWith([
      { deviceId: 11, rangeProtectEnable: 0, positionSign: 1, position: 1234.7 },
      { deviceId: 12, rangeProtectEnable: 0, positionSign: 1, position: 334.5 },
    ]);

    await waitFor(() => expect(screen.queryByRole("spinbutton", { name: "待执行位移 cm" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "位置移动" }));
    const nextInput = screen.getByRole("spinbutton", { name: "待执行位移 cm" }) as HTMLInputElement;
    expect(nextInput.value).toBe("0");
  });

  it("以英寸显示时仍按毫米档位累计，回车发送待执行值", async () => {
    const presets = openRelativeMove("in");
    const increase = presets.getByRole("button", { name: "相对位移 +0.004 in" });
    fireEvent.click(increase);
    fireEvent.click(increase);
    const input = screen.getByRole("spinbutton", { name: "待执行位移 in" }) as HTMLInputElement;
    expect(input.value).toBe("0.008");
    expect(moveAbsMotor).not.toHaveBeenCalled();

    await act(async () => fireEvent.keyDown(input, { key: "Enter" }));
    expect(moveAbsMotor).toHaveBeenCalledTimes(1);
    expect(moveAbsMotor).toHaveBeenCalledWith([
      { deviceId: 11, rangeProtectEnable: 0, positionSign: 1, position: 1200.5 },
      { deviceId: 12, rangeProtectEnable: 0, positionSign: 1, position: 300.3 },
    ]);
  });
});
