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
  entries: { id: number; dimensions: Dim[]; controlType: string }[],
): Dim[] => {
  hookState.selectedIds = entries.map((entry) => entry.id);
  hookState.snapshots = new Map(entries.map((entry) => [entry.id, snapshot(entry.id, entry.dimensions)]));
  hookState.objects = entries.map((entry) => ({
    id: entry.id,
    controlType: entry.controlType,
    motionParams: {},
  }));
  return unionDimensions(entries.map((entry) => entry.dimensions as never));
};

const LIFT = { id: 1, dimensions: [HEIGHT], controlType: "singlePointMove" };
const SWING = { id: 2, dimensions: [HEIGHT, PITCH, YAW], controlType: "dualTiltFourPointSwing" };
const ROTATOR = { id: 3, dimensions: [ANGLE], controlType: "singlePointRotation" };

const renderJog = (dimensions: Dim[]) =>
  render(
    <DisplayLengthUnitProvider initialUnit="mm">
      <JogControl dimensions={dimensions as never} />
    </DisplayLengthUnitProvider>,
  );

/** 第 index 行（v1→v3）的正向 / 负向点动按钮 */
const jogButton = (name: "正向点动" | "负向点动", index: number) =>
  screen.getAllByRole("button", { name })[index] as HTMLButtonElement;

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
    expect(input.compareDocumentPosition(jogButton("正向点动", 0)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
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
    expect(screen.getAllByRole("button", { name: "正向点动" })).toHaveLength(1);
    expect(screen.getByText("单位不一致，按 mm 处理")).not.toBeNull();
  });
});

describe("JogControl 点动指令", () => {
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
    expect(target()?.axes[0]?.maxSpeed).toBe(20);
    act(() => target()?.axes[0]?.preview?.(12));
    act(() => target()?.axes[1]?.preview?.(-0.5));
    expect(screen.getByRole("status").textContent).toBe(JSON.stringify({ v1: 212, v2: 2.5, v3: -1 }));
    expect(hookState.sendJogModel).not.toHaveBeenCalled();
    view.rerender(panel(true));
    expect(target()?.axes[0]?.preview).toBeUndefined();
    view.rerender(panel(false, true));
    expect(target()).toBeNull();
  });

  it("实体与屏幕共用点动所有权，松开后才允许另一端起动", () => {
    renderJog(select([LIFT]));
    const button = jogButton("正向点动", 0);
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
    fireEvent.pointerDown(jogButton("正向点动", 1));
    expect(hookState.sendJogModel).toHaveBeenCalledTimes(1);
    expect(hookState.sendJogModel.mock.calls[0]?.[0]).toEqual([
      expect.objectContaining({ deviceId: 2, virtualAxisType: 1, direction: 1 }),
    ]);
    fireEvent.pointerUp(jogButton("正向点动", 1));
    expect(hookState.sendJogModel).toHaveBeenCalledTimes(2);
    expect(hookState.sendJogModel.mock.calls[1]?.[0]).toEqual([
      expect.objectContaining({ deviceId: 2, virtualAxisType: 1, direction: 0 }),
    ]);
  });

  it("虚轴 3 同理，方向取负向", () => {
    renderJog(select([LIFT, SWING]));
    fireEvent.pointerDown(jogButton("负向点动", 2));
    expect(hookState.sendJogModel.mock.calls[0]?.[0]).toEqual([
      expect.objectContaining({ deviceId: 2, virtualAxisType: 2, direction: 2 }),
    ]);
  });

  it("立即发送松开的停止指令，冷却期内的按下不补发点动或停止", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    renderJog(select([LIFT]));
    const button = jogButton("正向点动", 0);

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

  it("所有物体都有的虚轴发给全部所选物体", () => {
    renderJog(select([LIFT, SWING]));
    fireEvent.pointerDown(jogButton("正向点动", 0));
    expect(hookState.sendJogModel.mock.calls[0]?.[0]).toEqual([
      expect.objectContaining({ deviceId: 1, virtualAxisType: 0, direction: 1 }),
      expect.objectContaining({ deviceId: 2, virtualAxisType: 0, direction: 1 }),
    ]);
  });

  it("单选和原来一样发给这个物体", () => {
    renderJog(select([SWING]));
    fireEvent.pointerDown(jogButton("正向点动", 1));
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

  it("↑ 起动虚轴1 正向，松开停这次起动的物体", () => {
    renderJog(select([LIFT, SWING]));
    const stop = press("ArrowUp");
    expect(hookState.sendJogModel).toHaveBeenLastCalledWith([
      expect.objectContaining({ deviceId: 1, virtualAxisType: 0, direction: 1 }),
      expect.objectContaining({ deviceId: 2, virtualAxisType: 0, direction: 1 }),
    ]);
    stop?.();
    expect(hookState.sendJogModel).toHaveBeenCalledTimes(2);
    expect(hookState.sendJogModel).toHaveBeenLastCalledWith([
      expect.objectContaining({ deviceId: 1, virtualAxisType: 0, direction: 0 }),
      expect.objectContaining({ deviceId: 2, virtualAxisType: 0, direction: 0 }),
    ]);
  });

  it.each([
    ["ArrowDown", [1, 2], 0, 2],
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
    const button = jogButton("负向点动", 0);
    fireEvent.pointerDown(button);
    fireEvent.pointerUp(button);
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
