// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DisplayLengthUnitProvider } from "@/app/project/display-length-unit-provider";
import type { DisplayLengthUnit } from "@/app/project/display-length-units";
import { BuildDebugBar } from "./build-debug-bar";
import { panel } from "@/app/panel/panel-events";
import { JOG_START_INTERVAL_MS } from "../../hooks/jog-start-throttle";
import {
  readViewportJogTarget,
  subscribeViewportJogTarget,
  ViewportJogKeyHold,
} from "../../hooks/viewport-jog-keys";

const runtime = vi.hoisted(() => ({
  permission: true, calibrate: false, projectId: "A", session: "1:1" as string | null, selection: [11, 12, 13], online: [11, 12],
  reverse: [] as number[], rotary: [] as number[],
}));
vi.mock("@/app/project/use-project", () => ({ useProject: () => ({ currentProject: { id: runtime.projectId } }) }));
vi.mock("@/app/auth/permissions", () => ({
  usePermissions: () => ({ can: (permission: string) =>
    (permission === "build.debug" && runtime.permission) || (permission === "build.calibrate" && runtime.calibrate) }),
}));
vi.mock("../../hooks/plc-runtime-provider", () => ({
  usePlcSessions: () => ({ keyOf: () => runtime.session }),
}));

vi.mock("@/app/pages/console/hooks/use-project-store", () => {
  const motors = [11, 12, 13].map(id => ({
    id, plcId: 1, productModel: "提升轴", busNo: 0,
    get axisType() { return runtime.rotary.includes(id) ? 1 : 0; },
    get params() { return { axisDirection: runtime.reverse.includes(id) ? 1 : 0, maxAxisVelocity: id === 12 ? 31.27 : 75 }; },
  }));
  return { useProjectStore: () => ({ motors, findMotor: (id: number) => motors.find(motor => motor.id === id) }) };
});

vi.mock("./build-debug-context", () => ({
  useBuildDebug: () => ({
    primaryMotorId: 11,
    selectedMotorIds: new Set(runtime.selection),
    isMotorOnline: (id: number) => runtime.online.includes(id),
    telemetryOf: (id: number) => ({ status: id === 11 ? "error" : "idle", values: { actualPosition: 1200.3, actualSpeed: 20, actualTorque: 38 } }),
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
  fireEvent.click(screen.getByRole("radio", { name: "相对" }));
  return within(screen.getByRole("group", { name: "相对微调" }));
};

let now = 0;
beforeEach(() => {
  now += JOG_START_INTERVAL_MS;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  runtime.reverse = [];
  runtime.rotary = [];
  Object.assign(runtime, { permission: true, calibrate: false, projectId: "A", session: "1:1", selection: [11, 12, 13], online: [11, 12] });
  moveAbsMotor.mockClear();
  vi.stubGlobal("csocketApi", { moveAbsMotor });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("搭建调试实体功能键", () => {
  it("不用展开就能检测主电机、使能所选在线电机，取消复位时不发命令", async () => {
    const commTestMotor = vi.fn(async () => ({ success: true }));
    const enableMotor = vi.fn(async () => ({ success: true }));
    const resetAlarmMotor = vi.fn(async () => ({ success: true }));
    vi.stubGlobal("csocketApi", { commTestMotor, enableMotor, resetAlarmMotor });
    const { container } = render(
      <DisplayLengthUnitProvider initialUnit="mm">
        <BuildDebugBar />
      </DisplayLengthUnitProvider>,
    );
    expect(screen.queryByRole("button", { name: "展开更多操作" })).toBeNull();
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
    else runtime.session = "1:2";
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

    // 常驻的输入框发出后归零，再点一次执行不会又走一段
    await waitFor(() => expect(input.value).toBe("0"));
  });

  it("换了目标电机，常驻的目标值归零，不带给下一组", () => {
    const bar = () => <DisplayLengthUnitProvider initialUnit="mm"><BuildDebugBar /></DisplayLengthUnitProvider>;
    const view = render(bar());
    const target = () => screen.getByRole("spinbutton", { name: "目标位置 mm" }) as HTMLInputElement;
    fireEvent.change(target(), { target: { value: "854" } });
    runtime.selection = [12];
    view.rerender(bar());
    expect(target().value).toBe("0");
    expect(moveAbsMotor).not.toHaveBeenCalled();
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

describe("实轴点动", () => {
  const controls = (layout: "bar" | "panel") =>
    <DisplayLengthUnitProvider initialUnit="mm"><BuildDebugBar layout={layout} /></DisplayLengthUnitProvider>;
  const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
  const defaults = () => screen.getByRole<HTMLButtonElement>("checkbox", { name: "默认速度" });
  const jogMotor = vi.fn(async () => ({ success: true }));
  const configureAxisRunParamMotor = vi.fn();
  const readAxisRunParamMotor = vi.fn();

  beforeEach(() => {
    runtime.selection = [11, 12];
    runtime.reverse = [12];
    jogMotor.mockClear();
    configureAxisRunParamMotor.mockClear();
    readAxisRunParamMotor.mockClear();
    vi.stubGlobal("csocketApi", { jogMotor, configureAxisRunParamMotor, readAxisRunParamMotor });
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  });

  it.each(["bar", "panel"] as const)("%s 默认档按电机轴方向逐台发令，键盘松开和失焦停原组", async layout => {
    render(controls(layout));
    expect(defaults().getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByRole("slider")).toBeNull();
    const up = button("向上点动");
    const down = button("向下点动");
    expect(up.compareDocumentPosition(down) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    down.focus();
    fireEvent.keyDown(down, { key: "ArrowUp", ctrlKey: true });
    expect(jogMotor).not.toHaveBeenCalled();
    await act(async () => fireEvent.keyDown(down, { key: "ArrowUp" }));
    expect(jogMotor).toHaveBeenCalledWith([
      { deviceId: 11, direction: 2, rangeProtectEnable: 0 },
      { deviceId: 12, direction: 1, rangeProtectEnable: 0 },
    ]);
    now += JOG_START_INTERVAL_MS;
    fireEvent.keyDown(down, { key: "ArrowUp", repeat: true });
    fireEvent.keyUp(down, { key: "ArrowDown" });
    expect(jogMotor).toHaveBeenCalledTimes(1);
    await act(async () => fireEvent.keyUp(down, { key: "ArrowUp" }));
    const stopped = [{ deviceId: 11, direction: 0, rangeProtectEnable: 0 }, { deviceId: 12, direction: 0, rangeProtectEnable: 0 }];
    expect(jogMotor).toHaveBeenLastCalledWith(stopped);
    await act(async () => fireEvent.keyDown(down, { key: "ArrowDown" }));
    expect(jogMotor).toHaveBeenLastCalledWith([
      { deviceId: 11, direction: 1, rangeProtectEnable: 0 },
      { deviceId: 12, direction: 2, rangeProtectEnable: 0 },
    ]);
    await act(async () => down.blur());
    expect(jogMotor).toHaveBeenLastCalledWith(stopped);
    expect(readAxisRunParamMotor).not.toHaveBeenCalled();
  });

  it("自定义档按整组最低轴上限，单次发送加速度和减速度，不写调试参数", async () => {
    const view = render(controls("panel"));
    fireEvent.click(defaults());
    const slider = screen.getByRole("slider", { name: "调节点动速度" });
    expect(slider.getAttribute("aria-valuemin")).toBe("0.1");
    expect(slider.getAttribute("aria-valuemax")).toBe("31.2");
    const velocity = screen.getByRole<HTMLInputElement>("spinbutton", { name: "点动速度 mm/s" });
    const acceleration = screen.getByRole<HTMLInputElement>("spinbutton", { name: "点动加减速度 mm/s²" });
    expect(button("向上点动").disabled).toBe(true);
    fireEvent.change(acceleration, { target: { value: "85" } });
    velocity.focus();
    fireEvent.change(velocity, { target: { value: "32" } });
    expect(button("向上点动").disabled).toBe(true);
    slider.focus();
    fireEvent.keyDown(slider, { key: "Home" });
    expect(velocity.valueAsNumber).toBe(0.1);
    fireEvent.change(velocity, { target: { value: "22.5" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "限制范围" }));
    await act(async () => fireEvent.pointerDown(button("限位向下点动")));
    expect(jogMotor).toHaveBeenCalledWith([
      { deviceId: 11, direction: 1, rangeProtectEnable: 1, velocity: 22.5, acceleration: 85, deceleration: 85 },
      { deviceId: 12, direction: 2, rangeProtectEnable: 1, velocity: 22.5, acceleration: 85, deceleration: 85 },
    ]);
    runtime.selection = [12];
    await act(async () => view.rerender(controls("panel")));
    expect(jogMotor).toHaveBeenLastCalledWith([
      { deviceId: 11, direction: 0, rangeProtectEnable: 1 },
      { deviceId: 12, direction: 0, rangeProtectEnable: 1 },
    ]);
    expect(defaults().getAttribute("aria-checked")).toBe("true");
    expect(configureAxisRunParamMotor).not.toHaveBeenCalled();
    expect(readAxisRunParamMotor).not.toHaveBeenCalled();
  });

  it("混合单位禁用共同调速，单选旋转轴显示角度单位，并记住本次调试的参数", () => {
    runtime.rotary = [12];
    const view = render(controls("bar"));
    expect(defaults().disabled).toBe(true);
    expect(button("向下点动").disabled).toBe(false);
    runtime.selection = [12];
    view.rerender(controls("bar"));
    fireEvent.click(defaults());
    const speed = () => screen.getByRole<HTMLInputElement>("spinbutton", { name: "点动速度 °/s" });
    expect(screen.getByRole("spinbutton", { name: "点动加减速度 °/s²" })).toBeTruthy();
    fireEvent.change(speed(), { target: { value: "9.8" } });
    fireEvent.click(defaults());
    fireEvent.click(defaults());
    expect(speed().valueAsNumber).toBe(9.8);
  });
});

describe("三屏下屏实轴调试", () => {
  const pane = () => <DisplayLengthUnitProvider initialUnit="mm"><BuildDebugBar layout="panel" /></DisplayLengthUnitProvider>;
  const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;

  it("三屏的主操作承接外部编辑按钮，点动与位置移动仍各自成组", () => {
    const edit = vi.fn();
    const editButtons = <button type="button" onClick={edit}>编辑测试操作</button>;
    const renderBar = (layout: "bar" | "panel") => (
      <DisplayLengthUnitProvider initialUnit="mm">
        <BuildDebugBar layout={layout} mainActions={editButtons} />
      </DisplayLengthUnitProvider>
    );
    const view = render(renderBar("panel"));
    const primary = within(screen.getByRole("group", { name: "主操作" }));
    expect(primary.getByRole("button", { name: "复位" })).toBeTruthy();
    fireEvent.click(primary.getByRole("button", { name: "编辑测试操作" }));
    expect(edit).toHaveBeenCalledOnce();
    expect(primary.getByRole("button", { name: "停止" }).classList.contains("col-span-2")).toBe(true);
    const jog = within(screen.getByRole("group", { name: "点动控制" }));
    expect(jog.queryByRole("button", { name: "停止" })).toBeNull();
    const left = jog.getByRole("button", { name: "向上点动" });
    const right = jog.getByRole("button", { name: "向下点动" });
    expect(left.textContent).toBe("");
    expect(right.textContent).toBe("");
    expect(left.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(left.querySelector("svg.lucide-arrow-up")).toBeTruthy();
    expect(right.querySelector("svg.lucide-arrow-down")).toBeTruthy();
    fireEvent.click(jog.getByRole("checkbox", { name: "限制范围" }));
    expect(jog.getByRole("button", { name: "限位向上点动" }).querySelector("svg.lucide-arrow-up-to-line")).toBeTruthy();
    expect(jog.getByRole("button", { name: "限位向下点动" }).querySelector("svg.lucide-arrow-down-to-line")).toBeTruthy();
    expect(within(screen.getByRole("group", { name: "位置移动" })).getByRole("button", { name: "执行" })).toBeTruthy();
    view.rerender(renderBar("bar"));
    expect(screen.queryByRole("button", { name: "编辑测试操作" })).toBeNull();
  });

  it("下屏只显示已选台数，通讯检测和复位作用于勾选的在线轴", async () => {
    const commTestMotor = vi.fn(async () => ({ success: true }));
    const resetAlarmMotor = vi.fn(async () => ({ success: true }));
    vi.stubGlobal("csocketApi", { commTestMotor, resetAlarmMotor });
    render(pane());
    expect(screen.getByText("已选 3 台")).toBeTruthy();
    expect(screen.queryByLabelText("当前位置")).toBeNull();
    expect(screen.queryByRole("list", { name: "已选实轴" })).toBeNull();
    expect(screen.getByRole("region", { name: "实轴调试操作" }).textContent)
      .not.toMatch(/主选|在线|提升轴-C-|力矩|实际速度|1200\.3|正向|反向/);
    expect(screen.queryByRole("button", { name: "展开更多操作" })).toBeNull();
    expect(screen.queryByRole("button", { name: "设原点" })).toBeNull();
    expect(button("复位").dataset.panelState).toBe("warning");
    await act(async () => fireEvent.click(button("通讯检测")));
    expect(commTestMotor).toHaveBeenCalledWith([{ deviceId: 11 }, { deviceId: 12 }]);
    fireEvent.click(button("复位"));
    expect(resetAlarmMotor).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(button("确定")));
    expect(resetAlarmMotor).toHaveBeenCalledWith([{ deviceId: 11 }, { deviceId: 12 }]);
    expect(screen.getByRole("status").textContent).toContain("2 台 · 复位已应答");
  });

  it("主操作的停止只发给勾选的在线轴，清空选择后不回退到上次主选", async () => {
    const stopMotor = vi.fn(async () => ({ success: true }));
    const commTestMotor = vi.fn(async () => ({ success: true }));
    vi.stubGlobal("csocketApi", { stopMotor, commTestMotor });
    const view = render(pane());
    await act(async () => fireEvent.click(button("停止")));
    expect(stopMotor).toHaveBeenCalledWith([{ deviceId: 11 }, { deviceId: 12 }]);
    runtime.selection = [12];
    view.rerender(pane());
    expect(screen.getByText("已选 1 台")).toBeTruthy();
    expect(screen.queryByText(/提升轴-C-/)).toBeNull();
    await act(async () => fireEvent.click(button("停止")));
    expect(stopMotor).toHaveBeenLastCalledWith([{ deviceId: 12 }]);
    await act(async () => fireEvent.click(button("通讯检测")));
    expect(commTestMotor).toHaveBeenCalledWith([{ deviceId: 12 }]);
    expect(screen.getByRole("status").textContent).toBe("1 台 · 通讯检测已应答");
    runtime.selection = [];
    view.rerender(pane());
    expect(screen.getByText("已选 0 台")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("");
    for (const label of ["停止", "向上点动", "向下点动", "执行", "通讯检测", "设置调试参数"]) {
      expect(button(label).disabled).toBe(true);
    }
  });

  it("相对微调经过执行才移动各自的轴，限位与当前值一并采用", async () => {
    render(pane());
    fireEvent.click(screen.getByRole("checkbox", { name: "限制范围" }));
    fireEvent.click(screen.getByRole("radio", { name: "相对" }));
    fireEvent.click(button("相对位移 +10 mm"));
    expect(moveAbsMotor).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(button("执行")));
    expect(moveAbsMotor).toHaveBeenCalledWith([
      { deviceId: 11, rangeProtectEnable: 1, positionSign: 1, position: 1210.3 },
      { deviceId: 12, rangeProtectEnable: 1, positionSign: 1, position: 310.1 },
    ]);
    expect((screen.getByRole("spinbutton", { name: "待执行位移 mm" }) as HTMLInputElement).value).toBe("0");
  });

  it("按住反向点动后切换页签，卸载会停止最初按下的轴", async () => {
    const jogMotor = vi.fn(async () => ({ success: true }));
    vi.stubGlobal("csocketApi", { jogMotor });
    const view = render(pane());
    await act(async () => fireEvent.pointerDown(button("向上点动"), { button: 0 }));
    expect(jogMotor).toHaveBeenCalledWith([
      { deviceId: 11, rangeProtectEnable: 0, direction: 2 },
      { deviceId: 12, rangeProtectEnable: 0, direction: 2 },
    ]);
    view.unmount();
    expect(jogMotor).toHaveBeenLastCalledWith([
      { deviceId: 11, rangeProtectEnable: 0, direction: 0 },
      { deviceId: 12, rangeProtectEnable: 0, direction: 0 },
    ]);
  });

  it("移动失败时同屏显示原因，并保留相对目标供核对", async () => {
    moveAbsMotor.mockRejectedValueOnce(new Error("主控拒绝"));
    render(pane());
    fireEvent.click(screen.getByRole("radio", { name: "相对" }));
    fireEvent.click(button("相对位移 +10 mm"));
    await act(async () => fireEvent.click(button("执行")));
    expect(screen.getByRole("status").textContent).toContain("位置移动失败：主控拒绝");
    expect((screen.getByRole("spinbutton", { name: "待执行位移 mm" }) as HTMLInputElement).value).toBe("10");
  });

  it.each([
    ["默认记为 0", null, { positionSign: 0, position: 0 }],
    ["可填写数值", "-120.5", { positionSign: 0, position: 120.5 }],
  ])("有标定权的操作员确认后才设原点，%s", async (_name, value, wire) => {
    runtime.calibrate = true;
    const setPositionMotor = vi.fn(async () => ({ success: true }));
    vi.stubGlobal("csocketApi", { setPositionMotor });
    render(pane());
    expect(screen.queryByRole("button", { name: /设定位移/ })).toBeNull();
    fireEvent.click(button("设原点"));
    const field = screen.getByRole("spinbutton", { name: "当前位置设为 mm" }) as HTMLInputElement;
    expect(field.value).toBe("0");
    expect(screen.getByText("2 台电机")).toBeTruthy();
    if (value) fireEvent.change(field, { target: { value } });
    expect(setPositionMotor).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(button("确定")));
    expect(setPositionMotor).toHaveBeenCalledWith([{ deviceId: 11, ...wire }, { deviceId: 12, ...wire }]);
    expect(moveAbsMotor).not.toHaveBeenCalled();
  });

  it("多选修改共有调试参数时保留各轴不同的原值", async () => {
    const records = [11, 12].map((deviceId) => ({
      deviceId, defaultVelocity: deviceId * 10, defaultAcceleration: 40, defaultDeceleration: 30, maximumStroke: 1500,
    }));
    const readAxisRunParamMotor = vi.fn(async () => ({ success: true, data: records }));
    const configureAxisRunParamMotor = vi.fn(async () => ({ success: true }));
    vi.stubGlobal("csocketApi", { readAxisRunParamMotor, configureAxisRunParamMotor });
    render(pane());
    await act(async () => fireEvent.click(button("设置调试参数")));
    const form = within(screen.getByRole("region", { name: "调试参数" }));
    expect((form.getByRole("spinbutton", { name: "默认运行速度 mm/s" }) as HTMLInputElement).placeholder).toBe("--");
    const acceleration = form.getByRole("spinbutton", { name: "默认加速度 mm/s²" });
    fireEvent.change(acceleration, { target: { value: "55" } });
    await act(async () => fireEvent.click(form.getByRole("button", { name: "应用参数" })));
    expect(configureAxisRunParamMotor).toHaveBeenCalledWith(records.map((row) => ({
      paramCount: { ...row, defaultAcceleration: 55 },
    })));
  });

  it("换实轴会清空前一组的移动草稿和反馈，离线后禁止下发", async () => {
    const view = render(pane());
    const target = () => screen.getByRole("spinbutton", { name: "目标位置 mm" }) as HTMLInputElement;
    fireEvent.change(target(), { target: { value: "854" } });
    runtime.selection = [12];
    view.rerender(pane());
    expect(target().value).toBe("0");
    runtime.online = [];
    view.rerender(pane());
    expect(target().disabled).toBe(true);
    expect(button("执行").disabled).toBe(true);
    expect(button("向下点动").disabled).toBe(true);
    expect(button("停止").disabled).toBe(true);
    expect(moveAbsMotor).not.toHaveBeenCalled();
  });
});

describe("搭建调试 3D 视图按键点动", () => {
  const bar = () => <DisplayLengthUnitProvider initialUnit="mm"><BuildDebugBar /></DisplayLengthUnitProvider>;
  const jogItems = (direction: number, ids = [11, 12]) =>
    ids.map((deviceId) => ({ deviceId, rangeProtectEnable: 0, direction }));
  let now = 0;
  let jogMotor: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    // 起动间隔按时钟算，先跳过别的用例留下的间隔
    now = Math.max(now, performance.now()) + 10 * JOG_START_INTERVAL_MS;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    jogMotor = vi.fn(async () => ({ success: true }));
    vi.stubGlobal("csocketApi", { jogMotor });
  });

  it("只认上下键：↑ ↓ 和向上、向下点动按钮一样；松开停这批电机", async () => {
    render(bar());
    expect(Object.keys(readViewportJogTarget() ?? {}).sort()).toEqual(["ArrowDown", "ArrowUp"]);
    let stop: (() => void) | null = null;
    await act(async () => { stop = readViewportJogTarget()?.ArrowDown?.() ?? null; });
    expect(jogMotor).toHaveBeenLastCalledWith(jogItems(1));
    await act(async () => stop?.());
    expect(jogMotor).toHaveBeenLastCalledWith(jogItems(0));

    now += JOG_START_INTERVAL_MS;
    await act(async () => { stop = readViewportJogTarget()?.ArrowUp?.() ?? null; });
    expect(jogMotor).toHaveBeenLastCalledWith(jogItems(2));
    await act(async () => stop?.());
    expect(jogMotor).toHaveBeenLastCalledWith(jogItems(0));
  });

  it("没有在线的目标电机时不认键", () => {
    runtime.online = [];
    render(bar());
    expect(readViewportJogTarget()).toBeNull();
  });

  it("3D 视图里按住键时换了电机，就停最初起动的那批", async () => {
    const hold = new ViewportJogKeyHold();
    const unsubscribe = subscribeViewportJogTarget(() => hold.release());
    try {
      const view = render(bar());
      const down = { key: "ArrowDown", code: "ArrowDown", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false };
      await act(async () => { hold.keyDown(down, readViewportJogTarget()); });
      expect(jogMotor).toHaveBeenLastCalledWith(jogItems(1));
      runtime.selection = [12];
      await act(async () => view.rerender(bar()));
      expect(jogMotor).toHaveBeenCalledTimes(2);
      expect(jogMotor).toHaveBeenLastCalledWith(jogItems(0));
    } finally {
      unsubscribe();
    }
  });
});
