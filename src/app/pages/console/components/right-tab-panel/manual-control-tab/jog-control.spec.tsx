// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DisplayLengthUnitProvider } from "@/app/project/display-length-unit-provider";
import { usePanelMotionTarget } from "@/app/panel/panel-motion";
import { GoReadyProvider, useGoReady } from "../../../hooks/go-ready-provider";
import { endPanelJog, JOG_START_INTERVAL_MS, tryStartPanelJog } from "../../../hooks/jog-start-throttle";
import {
  readViewportJogTarget,
  subscribeViewportJogTarget,
  ViewportJogKeyHold,
  type ViewportJogKey,
} from "../../../hooks/viewport-jog-keys";
import { unionDimensions } from "./shared-dimensions";
import { JogControl } from "./jog-control";

const { hookState } = vi.hoisted(() => ({
  hookState: {
    selectedIds: [] as number[],
    snapshots: new Map<number, { descriptor: { id: number; dimensions: unknown[] } }>(),
    objects: [] as unknown[],
    sendJogModel: vi.fn(),
  },
}));

vi.mock("@/app/project/use-project", () => ({
  useProject: () => ({ currentProject: { id: "stage" }, persistManualJog: vi.fn() }),
}));
vi.mock("@/app/panel/panel-motion", () => ({ usePanelMotionTarget: vi.fn() }));
vi.mock("../../../hooks/use-console-nav", () => ({ useConsoleNav: () => ({ activeNav: "control" }) }));
vi.mock("../../../hooks/use-console-mode", () => ({ useConsoleMode: () => ({ mode: "edit" }) }));
vi.mock("../../../hooks/plc-runtime-provider", () => ({ usePhysicalPlcSession: () => null }));
vi.mock("@/app/project/use-project-document", () => ({
  useProjectDocument: () => undefined,
}));
vi.mock("../../../hooks/use-selection", () => ({
  useSelection: () => ({
    selectedId: hookState.selectedIds[0] ?? null,
    multiSelectedIds: hookState.selectedIds.length > 1 ? hookState.selectedIds : [],
  }),
}));
vi.mock("../../../hooks/use-controlled-objects", () => ({
  useControlledObjects: () => ({ getById: (id: number) => hookState.snapshots.get(id) }),
}));
vi.mock("../../../hooks/use-project-store", () => ({
  useProjectStore: () => ({ objects: hookState.objects, motors: [] }),
}));
vi.mock("../../../hooks/manual-commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../hooks/manual-commands")>()),
  sendJogModel: (items: unknown) => hookState.sendJogModel(items),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const HEIGHT = { key: "height", label: "升降", unit: "mm" };
const ANGLE = { key: "angle", label: "旋转", unit: "°" };
const PITCH = { key: "pitch", label: "摆动 X", unit: "°" };
const YAW = { key: "yaw", label: "摆动 Y", unit: "°" };

type Dim = { key: string; label: string; unit: string };

const snapshot = (id: number, dimensions: Dim[]) => ({
  descriptor: { id, name: `obj${id}`, dimensions },
});

const select = (
  entries: { id: number; dimensions: Dim[]; controlType: string; modelRunDirection: 1 | 2 }[],
): Dim[] => {
  hookState.selectedIds = entries.map((entry) => entry.id);
  hookState.snapshots = new Map(entries.map((entry) => [entry.id, snapshot(entry.id, entry.dimensions)]));
  hookState.objects = entries.map((entry) => ({
    id: entry.id,
    controlType: entry.controlType,
    modelRunDirection: entry.modelRunDirection,
    motionParams: {
      h: { speed: 58, accelTime: 3 },
      p: { speed: 1.7, accelTime: 4, defaultMaxVelocity: 2.78 },
      y: { speed: 2, accelTime: 3, defaultMaxVelocity: 3 },
    },
  }));
  return unionDimensions(entries.map((entry) => entry.dimensions as never));
};

const LIFT = { id: 1, dimensions: [HEIGHT], controlType: "singlePointMove", modelRunDirection: 1 as const };
const SWING = { id: 2, dimensions: [HEIGHT, PITCH, YAW], controlType: "dualTiltFourPointSwing", modelRunDirection: 2 as const };
const ROTATOR = { id: 3, dimensions: [ANGLE], controlType: "singlePointRotation", modelRunDirection: 1 as const };

const renderJog = (dimensions: Dim[]) =>
  render(
    <DisplayLengthUnitProvider initialUnit="mm">
      <JogControl dimensions={dimensions as never} />
    </DisplayLengthUnitProvider>,
  );

const verticalButton = (name: "向上点动" | "向下点动") => screen.getByRole<HTMLButtonElement>("button", { name });
const jogButton = (name: "正向点动" | "负向点动", axis: 2 | 3) =>
  screen.getAllByRole<HTMLButtonElement>("button", { name })[axis - 2];

let now = 0;

beforeEach(() => {
  now += JOG_START_INTERVAL_MS;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  hookState.selectedIds = [];
  hookState.snapshots = new Map();
  hookState.objects = [];
  hookState.sendJogModel.mockClear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("JogControl 虚轴并集", () => {
  it("面板读数和点动操作在同一组，按标题、读数、虚轴的顺序显示", () => {
    render(
      <DisplayLengthUnitProvider initialUnit="mm">
        <JogControl dimensions={select([LIFT])} motionDisplay={<section aria-label="运动输入" />} />
      </DisplayLengthUnitProvider>,
    );
    const jog = screen.getByRole("group", { name: "点动控制" });
    const input = screen.getByRole("region", { name: "运动输入" });
    expect(jog.contains(input)).toBe(true);
    expect(screen.getByText("默认速度").compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(input.compareDocumentPosition(verticalButton("向上点动")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("单选只显示该物体有的虚轴", () => {
    renderJog(select([LIFT]));
    expect(screen.getByText("虚轴1 升降")).not.toBeNull();
    expect(screen.queryByText(/虚轴2/)).toBeNull();
  });

  it("多选显示虚轴的并集，不是交集", () => {
    renderJog(select([LIFT, SWING]));
    expect(screen.getByText("虚轴1 升降")).not.toBeNull();
    expect(screen.getByText("虚轴2 摆动 X")).not.toBeNull();
    expect(screen.getByText("虚轴3 摆动 Y")).not.toBeNull();
  });

  it("虚轴 1 单位不一致时仍只显示一行，并提示单位不一致", () => {
    renderJog(select([LIFT, ROTATOR]));
    expect(screen.getAllByRole("button", { name: "向上点动" })).toHaveLength(1);
    expect(screen.getByText("单位不一致，按 mm 处理")).not.toBeNull();
  });

  it.each([LIFT, ROTATOR])("升降和旋转的虚轴 1 均为左上右下（$controlType）", model => {
    renderJog(select([model]));
    const up = verticalButton("向上点动");
    const down = verticalButton("向下点动");
    expect(up.compareDocumentPosition(down) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(up.querySelector("svg.lucide-arrow-up")).toBeTruthy();
    expect(down.querySelector("svg.lucide-arrow-down")).toBeTruthy();
  });
});

describe("JogControl 点动指令", () => {
  it("自定义点动在轴上限不足 0.1 时禁用，只有 0.1 一档时仍可按此速度启动", () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    const dimensions = select([SWING]);
    hookState.objects = [{ id: SWING.id, controlType: SWING.controlType, modelRunDirection: SWING.modelRunDirection, motionParams: {
      p: { defaultMaxVelocity: 0.09 }, y: { defaultMaxVelocity: 0.17 },
    } }];
    renderJog(dimensions);
    fireEvent.click(screen.getByRole("checkbox", { name: "默认速度" }));
    expect(jogButton("正向点动", 2).disabled).toBe(true);
    const button = jogButton("正向点动", 3);
    fireEvent.pointerDown(button);
    expect(hookState.sendJogModel).toHaveBeenLastCalledWith([
      expect.objectContaining({ direction: 1, velocity: 0.1 }),
    ]);
    fireEvent.pointerUp(button);
  });

  it("勾默认时实体用模型参数、屏幕发默认值，取消后两者共用可调至 0.1 的点动速度", () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    const dimensions = select([SWING]);
    Object.assign(hookState.snapshots.get(SWING.id)!, {
      positions: { h: 200, p: 3, y: -1 }, live: true, modelStatus: 16,
    });
    render(
      <DisplayLengthUnitProvider initialUnit="mm">
        <GoReadyProvider><JogControl dimensions={dimensions} /></GoReadyProvider>
      </DisplayLengthUnitProvider>,
    );
    const axes = () => vi.mocked(usePanelMotionTarget).mock.lastCall?.[0]?.axes;
    expect(axes()?.[0]).toMatchObject({ maxSpeed: 58, accelSeconds: 3 });
    expect(axes()?.[1]).toMatchObject({ maxSpeed: 1.7, accelSeconds: 4 });
    const button = jogButton("正向点动", 2);
    fireEvent.pointerDown(button);
    expect(hookState.sendJogModel).toHaveBeenLastCalledWith([
      expect.objectContaining({ direction: 1, velocity: 0, acceleration: 0, deceleration: 0 }),
    ]);
    fireEvent.pointerUp(button);
    now += JOG_START_INTERVAL_MS;
    const checkbox = screen.getByRole("checkbox", { name: "默认速度" });
    fireEvent.click(checkbox);
    expect(axes()?.[0]).toMatchObject({ maxSpeed: 20, accelSeconds: 2 });
    expect(axes()?.[1]).toMatchObject({ maxSpeed: 2.7, accelSeconds: 2 });
    const slider = screen.getByRole("slider", { name: "虚轴2 摆动 X 速度" });
    expect(slider.getAttribute("aria-valuemin")).toBe("0.1");
    expect(slider.getAttribute("aria-valuemax")).toBe("2.7");
    fireEvent.keyDown(slider, { key: "ArrowLeft" });
    expect(axes()?.[1]?.maxSpeed).toBe(2.6);
    fireEvent.keyDown(slider, { key: "Home" });
    expect(axes()?.[1]?.maxSpeed).toBe(0.1);
    fireEvent.pointerDown(button);
    expect(hookState.sendJogModel).toHaveBeenLastCalledWith([
      expect.objectContaining({ direction: 1, velocity: 0.1 }),
    ]);
    fireEvent.pointerUp(button);
    fireEvent.click(checkbox);
    expect(axes()?.[1]).toMatchObject({ maxSpeed: 1.7, accelSeconds: 4 });
  });

  it("P 松杆后转 R 保留原影子，切到位姿时不写入，禁用后不再注册目标", () => {
    const dimensions = select([SWING]);
    Object.assign(hookState.snapshots.get(SWING.id)!, {
      positions: { h: 200, p: 3, y: -1 }, live: true, modelStatus: 16,
    });
    const Shadow = () => <output>{JSON.stringify(useGoReady().state.entries[0]?.target)}</output>;
    const panel = (editingPose = false, disabled = false) => (
      <DisplayLengthUnitProvider initialUnit="mm">
        <GoReadyProvider>
          <JogControl dimensions={dimensions} editingPose={editingPose} disabled={disabled} />
          <Shadow />
        </GoReadyProvider>
      </DisplayLengthUnitProvider>
    );
    const target = () => vi.mocked(usePanelMotionTarget).mock.lastCall?.[0];
    const view = render(panel());
    expect(target()?.axes[0]?.maxSpeed).toBe(58);
    act(() => target()?.axes[0]?.preview?.(0.1));
    act(() => target()?.axes[1]?.preview?.(-0.5));
    expect(screen.getByRole("status").textContent).toBe(JSON.stringify({ v1: 205.8, v2: 2.5, v3: -1 }));
    expect(hookState.sendJogModel).not.toHaveBeenCalled();
    view.rerender(panel(true));
    expect(target()?.axes[0]?.preview).toBeUndefined();
    view.rerender(panel(false, true));
    expect(target()).toBeNull();
  });

  it("实体与屏幕共用点动所有权，松开后才允许另一端起动", () => {
    renderJog(select([LIFT]));
    const button = verticalButton("向上点动");
    expect(tryStartPanelJog()).toBe(true);
    try {
      now += JOG_START_INTERVAL_MS;
      fireEvent.pointerDown(button);
      fireEvent.pointerUp(button);
      expect(hookState.sendJogModel).not.toHaveBeenCalled();
      endPanelJog();
      fireEvent.pointerDown(button);
      expect(hookState.sendJogModel).toHaveBeenCalledOnce();
      now += JOG_START_INTERVAL_MS;
      expect(tryStartPanelJog()).toBe(false);
      fireEvent.pointerUp(button);
      expect(tryStartPanelJog()).toBe(true);
    } finally {
      endPanelJog();
    }
  });

  it("点动某根虚轴只发给有这根虚轴的物体，松开时同样只停这些物体", () => {
    renderJog(select([LIFT, SWING]));
    fireEvent.pointerDown(jogButton("正向点动", 2));
    expect(hookState.sendJogModel).toHaveBeenCalledTimes(1);
    expect(hookState.sendJogModel.mock.calls[0]?.[0]).toEqual([
      expect.objectContaining({ deviceId: 2, virtualAxisType: 1, direction: 1 }),
    ]);
    fireEvent.pointerUp(jogButton("正向点动", 2));
    expect(hookState.sendJogModel).toHaveBeenCalledTimes(2);
    expect(hookState.sendJogModel.mock.calls[1]?.[0]).toEqual([
      expect.objectContaining({ deviceId: 2, virtualAxisType: 1, direction: 0 }),
    ]);
  });

  it("虚轴 3 同理，方向取负向", () => {
    renderJog(select([LIFT, SWING]));
    fireEvent.pointerDown(jogButton("负向点动", 3));
    expect(hookState.sendJogModel.mock.calls[0]?.[0]).toEqual([
      expect.objectContaining({ deviceId: 2, virtualAxisType: 2, direction: 2 }),
    ]);
  });

  it("立即发送松开的停止指令，冷却期内的按下不补发点动或停止", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    renderJog(select([LIFT]));
    const button = verticalButton("向下点动");

    fireEvent.pointerDown(button);
    fireEvent.pointerUp(button);
    expect(hookState.sendJogModel).toHaveBeenCalledTimes(2);
    expect(hookState.sendJogModel).toHaveBeenLastCalledWith([expect.objectContaining({ direction: 0 })]);

    now += JOG_START_INTERVAL_MS / 2;
    fireEvent.pointerDown(button);
    now += JOG_START_INTERVAL_MS / 2;
    vi.advanceTimersByTime(JOG_START_INTERVAL_MS);
    fireEvent.pointerUp(button);
    expect(hookState.sendJogModel).toHaveBeenCalledTimes(2);

    fireEvent.pointerDown(button);
    expect(hookState.sendJogModel).toHaveBeenCalledTimes(3);
    expect(hookState.sendJogModel).toHaveBeenLastCalledWith([expect.objectContaining({ direction: 1 })]);
    fireEvent.pointerUp(button);
    expect(hookState.sendJogModel).toHaveBeenCalledTimes(4);
    expect(hookState.sendJogModel).toHaveBeenLastCalledWith([expect.objectContaining({ direction: 0 })]);
  });

  it.each([
    ["向上点动", 2, 1],
    ["向下点动", 1, 2],
  ] as const)("虚轴 1 %s 按每个模型的运行方向发令，松开后一起停止", (name, forward, reverse) => {
    renderJog(select([LIFT, SWING]));
    const button = verticalButton(name);
    fireEvent.pointerDown(button);
    expect(hookState.sendJogModel).toHaveBeenLastCalledWith([
      expect.objectContaining({ deviceId: 1, virtualAxisType: 0, direction: forward }),
      expect.objectContaining({ deviceId: 2, virtualAxisType: 0, direction: reverse }),
    ]);
    fireEvent.pointerUp(button);
    expect(hookState.sendJogModel).toHaveBeenLastCalledWith([
      expect.objectContaining({ deviceId: 1, virtualAxisType: 0, direction: 0 }),
      expect.objectContaining({ deviceId: 2, virtualAxisType: 0, direction: 0 }),
    ]);
  });

  it("单选和原来一样发给这个物体", () => {
    renderJog(select([SWING]));
    fireEvent.pointerDown(jogButton("正向点动", 2));
    expect(hookState.sendJogModel.mock.calls[0]?.[0]).toEqual([
      expect.objectContaining({ deviceId: 2, virtualAxisType: 1 }),
    ]);
  });
});

describe("JogControl 3D 视图按键点动", () => {
  /** 3D 视图有焦点时按下这个键：返回松开时的停止函数 */
  const press = (key: ViewportJogKey) => readViewportJogTarget()?.[key]?.() ?? null;
  const panel = (dimensions: Dim[], disabled = false) => (
    <DisplayLengthUnitProvider initialUnit="mm">
      <JogControl dimensions={dimensions as never} disabled={disabled} />
    </DisplayLengthUnitProvider>
  );
  const keyDown = (code: ViewportJogKey) => ({
    key: code, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false,
  });

  it.each([
    ["ArrowUp", 2, 1],
    ["ArrowDown", 1, 2],
  ] as const)("%s 点动虚轴1，按各模型的运行方向换算，松开停这次起动的物体", (key, lift, swing) => {
    renderJog(select([LIFT, SWING]));
    const stop = press(key);
    expect(hookState.sendJogModel).toHaveBeenLastCalledWith([
      expect.objectContaining({ deviceId: 1, virtualAxisType: 0, direction: lift }),
      expect.objectContaining({ deviceId: 2, virtualAxisType: 0, direction: swing }),
    ]);
    stop?.();
    expect(hookState.sendJogModel).toHaveBeenCalledTimes(2);
    expect(hookState.sendJogModel).toHaveBeenLastCalledWith([
      expect.objectContaining({ deviceId: 1, virtualAxisType: 0, direction: 0 }),
      expect.objectContaining({ deviceId: 2, virtualAxisType: 0, direction: 0 }),
    ]);
  });

  it.each([
    ["ArrowRight", [2], 1, 1],
    ["ArrowLeft", [2], 1, 2],
    ["Period", [2], 2, 1],
    ["Comma", [2], 2, 2],
  ] as const)("%s 点动 %j 的虚轴类型 %i、方向 %i", (key, deviceIds, virtualAxisType, direction) => {
    renderJog(select([LIFT, SWING]));
    const stop = press(key);
    expect(hookState.sendJogModel.mock.calls[0]?.[0]).toEqual(
      deviceIds.map((deviceId) => expect.objectContaining({ deviceId, virtualAxisType, direction })),
    );
    stop?.();
  });

  it("只认所选物体有的虚轴：只有升降时只有上下键", () => {
    renderJog(select([LIFT]));
    expect(Object.keys(readViewportJogTarget() ?? {}).sort()).toEqual(["ArrowDown", "ArrowUp"]);
  });

  it("点动按钮禁用时不认键，按住时被禁用就停", () => {
    const dimensions = select([LIFT]);
    const view = render(panel(dimensions, true));
    expect(readViewportJogTarget()).toBeNull();
    view.rerender(panel(dimensions));
    press("ArrowUp");
    view.rerender(panel(dimensions, true));
    expect(hookState.sendJogModel).toHaveBeenCalledTimes(2);
    expect(hookState.sendJogModel).toHaveBeenLastCalledWith([expect.objectContaining({ direction: 0 })]);
  });

  it("按键点动和按住屏幕按钮互不抢：按键按住时按钮不起动，松开按钮也不停按键的点动", () => {
    renderJog(select([LIFT]));
    const stop = press("ArrowUp");
    const button = verticalButton("向下点动");
    fireEvent.pointerDown(button);
    fireEvent.pointerUp(button);
    button.focus();
    fireEvent.keyDown(button, { key: "ArrowUp" });
    fireEvent.keyUp(button, { key: "ArrowUp" });
    button.blur();
    expect(hookState.sendJogModel).toHaveBeenCalledOnce();
    stop?.();
    expect(hookState.sendJogModel).toHaveBeenLastCalledWith([expect.objectContaining({ direction: 0 })]);
  });

  it("3D 视图里按住键时换了所选物体，就停最初起动的物体", () => {
    const hold = new ViewportJogKeyHold();
    const unsubscribe = subscribeViewportJogTarget(() => hold.release());
    try {
      const view = render(panel(select([LIFT, SWING])));
      expect(hold.keyDown(keyDown("ArrowUp"), readViewportJogTarget())).toBe(true);
      expect(hookState.sendJogModel).toHaveBeenCalledOnce();
      view.rerender(panel(select([LIFT])));
      expect(hookState.sendJogModel).toHaveBeenCalledTimes(2);
      expect(hookState.sendJogModel).toHaveBeenLastCalledWith([
        expect.objectContaining({ deviceId: 1, direction: 0 }),
        expect.objectContaining({ deviceId: 2, direction: 0 }),
      ]);
    } finally {
      unsubscribe();
    }
  });
});

describe("虚轴 1 上下方向键", () => {
  it.each([
    ["ArrowUp", "向下点动", 2, 1],
    ["ArrowDown", "向上点动", 1, 2],
  ] as const)("%s 按实际方向点动，每次按住只起动一次，松开对应键才停", (key, focus, forward, reverse) => {
    renderJog(select([LIFT, SWING]));
    const button = verticalButton(focus);
    button.focus();
    fireEvent.keyDown(button, { key });
    expect(hookState.sendJogModel).toHaveBeenCalledWith([
      expect.objectContaining({ deviceId: 1, virtualAxisType: 0, direction: forward }),
      expect.objectContaining({ deviceId: 2, virtualAxisType: 0, direction: reverse }),
    ]);
    now += JOG_START_INTERVAL_MS;
    fireEvent.keyDown(button, { key, repeat: true });
    fireEvent.keyUp(button, { key: key === "ArrowUp" ? "ArrowDown" : "ArrowUp" });
    expect(hookState.sendJogModel).toHaveBeenCalledOnce();
    fireEvent.keyUp(button, { key });
    expect(hookState.sendJogModel).toHaveBeenCalledTimes(2);
    expect(hookState.sendJogModel).toHaveBeenLastCalledWith([
      expect.objectContaining({ deviceId: 1, direction: 0 }),
      expect.objectContaining({ deviceId: 2, direction: 0 }),
    ]);
  });

  it("点动按钮失焦立即停止，重新聚焦后按键连发不能再次起动", () => {
    renderJog(select([ROTATOR]));
    const up = verticalButton("向上点动");
    const down = verticalButton("向下点动");
    up.focus();
    fireEvent.keyDown(up, { key: "ArrowUp" });
    expect(hookState.sendJogModel).toHaveBeenCalledWith([
      expect.objectContaining({ deviceId: ROTATOR.id, virtualAxisType: 0, direction: 2 }),
    ]);
    up.blur();
    expect(hookState.sendJogModel).toHaveBeenLastCalledWith([expect.objectContaining({ direction: 0 })]);
    now += JOG_START_INTERVAL_MS;
    down.focus();
    fireEvent.keyDown(down, { key: "ArrowUp", repeat: true });
    fireEvent.keyUp(down, { key: "ArrowUp" });
    expect(hookState.sendJogModel).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["切换模型", SWING],
    ["修改运行方向", { ...LIFT, modelRunDirection: 2 as const }],
  ] as const)("按住时%s，只停原模型，须重新按下才按新方向启动", (_, next) => {
    const view = renderJog(select([LIFT]));
    const up = verticalButton("向上点动");
    up.focus();
    fireEvent.keyDown(up, { key: "ArrowUp" });
    view.rerender(
      <DisplayLengthUnitProvider initialUnit="mm">
        <JogControl dimensions={select([next])} />
      </DisplayLengthUnitProvider>,
    );
    expect(hookState.sendJogModel).toHaveBeenLastCalledWith([
      expect.objectContaining({ deviceId: LIFT.id, direction: 0 }),
    ]);
    now += JOG_START_INTERVAL_MS;
    fireEvent.keyDown(up, { key: "ArrowUp", repeat: true });
    fireEvent.keyUp(up, { key: "ArrowUp" });
    expect(hookState.sendJogModel).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(up, { key: "ArrowUp" });
    expect(hookState.sendJogModel).toHaveBeenLastCalledWith([
      expect.objectContaining({ deviceId: next.id, direction: 1 }),
    ]);
    fireEvent.keyUp(up, { key: "ArrowUp" });
  });

  it("组合键、其他轴和调速滑块的上下键均不启动点动", () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    renderJog(select([SWING]));
    const up = verticalButton("向上点动");
    up.focus();
    for (const modifier of ["ctrlKey", "altKey", "shiftKey", "metaKey"]) {
      fireEvent.keyDown(up, { key: "ArrowUp", [modifier]: true });
    }
    for (const axis of [2, 3] as const) {
      const left = jogButton("负向点动", axis);
      const right = jogButton("正向点动", axis);
      expect(left.querySelector("svg.lucide-chevron-left")).toBeTruthy();
      expect(right.querySelector("svg.lucide-chevron-right")).toBeTruthy();
      right.focus();
      fireEvent.keyDown(right, { key: "ArrowDown" });
    }
    fireEvent.click(screen.getByRole("checkbox", { name: "默认速度" }));
    const slider = screen.getByRole("slider", { name: "虚轴1 升降 速度" });
    slider.focus();
    fireEvent.keyDown(slider, { key: "ArrowUp" });
    expect(hookState.sendJogModel).not.toHaveBeenCalled();
  });
});
