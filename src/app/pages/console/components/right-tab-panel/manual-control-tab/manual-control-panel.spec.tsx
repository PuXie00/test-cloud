// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ManualControlPanel } from "./manual-control-panel";

const { hookState } = vi.hoisted(() => ({
  hookState: {
    selectedIds: [] as number[],
    snapshots: new Map<number, unknown>(),
    previewSequenceId: null as number | null,
    sequences: [] as { id: number; name: string }[],
    entries: [] as { objectId: string; target: Record<string, number>; dispatched?: boolean }[],
    home: vi.fn(),
  },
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
vi.mock("../../../hooks/use-sequence-preview", () => ({
  useSequencePreview: () => ({ sequenceId: hookState.previewSequenceId }),
}));
vi.mock("@/app/project/use-project", () => ({
  useProject: () => ({
    currentProject: { document: { motion: { actionSequences: hookState.sequences } } },
  }),
}));
vi.mock("../../../hooks/use-couple-flow", () => ({
  useCoupleFlow: () => ({
    phase: "idle",
    busy: false,
    preview: null,
    errorMessage: "",
    reset: vi.fn(),
    handleCouple: vi.fn(),
    handleDecouple: vi.fn(),
    handleConfirmPreview: vi.fn(),
  }),
}));
vi.mock("../../../hooks/go-ready-provider", () => ({
  useGoReady: () => ({ state: { phase: "idle", mode: "abs", entries: hookState.entries }, home: hookState.home }),
}));
vi.mock("../../../hooks/manual-commands", () => ({
  sendEnableModel: vi.fn(),
  sendResetModel: vi.fn(),
  sendStopModel: vi.fn(),
}));
vi.mock("./couple-preview-dialog", () => ({ CouplePreviewDialog: () => null }));
vi.mock("@/app/panel/panel-motion-display", () => ({
  PanelMotionDisplay: ({ variant }: { variant: string }) => <div data-testid="motion" data-variant={variant} />,
  PanelMotionNotice: () => null,
}));
vi.mock("./jog-control", () => ({
  JogControl: ({ disabled, panelDisabled, panelReason, objectIds, motionDisplay }: {
    disabled?: boolean; panelDisabled?: boolean; panelReason?: string; objectIds?: readonly number[]; motionDisplay?: React.ReactNode;
  }) => (
    <div
      data-testid="jog"
      data-disabled={String(Boolean(disabled))}
      data-panel-disabled={String(Boolean(panelDisabled))}
      data-reason={panelReason}
      data-objects={(objectIds ?? []).join(",")}
    >{motionDisplay}</div>
  ),
}));
vi.mock("./dimension-control", () => ({
  DimensionControl: ({ disabled, goDisabled, clearDisabled, objectIds }: {
    disabled?: boolean; goDisabled?: boolean; clearDisabled?: boolean; objectIds?: readonly number[];
  }) => (
    <div
      data-testid="dimension"
      data-disabled={String(Boolean(disabled))}
      data-go-disabled={String(Boolean(goDisabled))}
      data-clear-disabled={String(Boolean(clearDisabled))}
      data-objects={(objectIds ?? []).join(",")}
    />
  ),
}));

const snapshot = (id: number, name: string) => ({
  descriptor: { id, name, status: "ready", dimensions: [] },
  positions: null,
  modelStatus: null,
});

const renderPanel = () => render(<ManualControlPanel onSaveCurrentPose={vi.fn()} />);

const MAIN_ACTIONS = ["耦合", "使能", "复位", "停止", "回原"];

beforeEach(() => {
  hookState.selectedIds = [1];
  hookState.snapshots = new Map<number, unknown>([[1, snapshot(1, "升降灯架-01")]]);
  hookState.previewSequenceId = null;
  hookState.sequences = [{ id: 7, name: "开场" }];
  hookState.entries = [];
  hookState.home.mockClear();
});

afterEach(() => cleanup());

it("附加编辑按钮与设备按钮同在主操作区，未选物体仍可编辑", () => {
  hookState.selectedIds = [];
  render(<ManualControlPanel mainActions={<button type="button">撤销</button>} />);
  const main = within(screen.getByRole("group", { name: "主操作" }));
  expect(main.getByRole<HTMLButtonElement>("button", { name: "停止" }).disabled).toBe(true);
  expect(main.getByRole<HTMLButtonElement>("button", { name: "撤销" }).disabled).toBe(false);
});

describe("手动控制实体按键灯", () => {
  it("未选物体也显示幅度；已有工作区显示时不重复；手控被预览遮住时撤销目标", () => {
    hookState.selectedIds = [];
    const view = renderPanel();
    expect(within(screen.getByTestId("jog")).getByTestId("motion").dataset.variant).toBe("compact");
    expect(screen.getByTestId("jog").dataset.disabled).toBe("true");
    hookState.selectedIds = [1];
    view.rerender(<ManualControlPanel panelMotion="workspace" />);
    expect(screen.queryByTestId("motion")).toBeNull();
    const jog = screen.getByTestId("jog");
    expect(jog.dataset.disabled).toBe("false");
    view.rerender(<ManualControlPanel panelMotion="hidden" />);
    expect(screen.queryByTestId("motion")).toBeNull();
    expect(screen.getByTestId("jog")).toBe(jog);
    expect(jog.dataset.disabled).toBe("true");
    view.rerender(<ManualControlPanel />);
    expect(jog.dataset.disabled).toBe("false");
    expect(screen.getByTestId("motion").dataset.variant).toBe("compact");
  });

  it("使能待确认时更换目标或丢失遥测，会关闭旧确认框", () => {
    const { rerender } = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "使能" }));
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    hookState.selectedIds = [2];
    hookState.snapshots.set(2, snapshot(2, "升降灯架-02"));
    rerender(<ManualControlPanel />);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "使能" }));
    hookState.snapshots.set(2, { descriptor: { ...snapshot(2, "升降灯架-02").descriptor, status: "offline" } });
    rerender(<ManualControlPanel />);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect((screen.getByRole("button", { name: "使能" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("多选时等待全部物体耦合，遥测告警提示复位，切换物体后重新计算", () => {
    const first = { ...snapshot(1, "升降灯架-01"), live: true, modelStatus: 16 };
    const second = { ...snapshot(2, "升降灯架-02"), live: true, modelStatus: 2 };
    hookState.selectedIds = [1, 2];
    hookState.snapshots = new Map([[1, first], [2, second]]);
    const { rerender, container } = renderPanel();
    const lamp = (command: string) => container.querySelector<HTMLButtonElement>(`[data-panel-command="${command}"]`)?.dataset.panelState;
    expect(lamp("Couple")).toBeUndefined();

    hookState.snapshots.set(2, { ...second, modelStatus: 3 });
    rerender(<ManualControlPanel />);
    expect(lamp("Couple")).toBe("pending");
    hookState.snapshots.set(2, { ...second, modelStatus: 16 });
    rerender(<ManualControlPanel />);
    expect(lamp("Couple")).toBe("active");

    hookState.snapshots.set(2, { ...second, modelStatus: 170, descriptor: { ...second.descriptor, status: "alarm" } });
    rerender(<ManualControlPanel />);
    expect(lamp("Couple")).toBeUndefined();
    expect(lamp("Reset")).toBe("warning");
    hookState.selectedIds = [1];
    rerender(<ManualControlPanel />);
    expect(lamp("Couple")).toBe("active");
    expect(lamp("Reset")).toBeUndefined();
  });
});

describe("ManualControlPanel 预览中", () => {
  it("没有预览时可以操作，也没有预览提示", () => {
    renderPanel();
    for (const label of MAIN_ACTIONS) {
      expect((screen.getByRole("button", { name: label }) as HTMLButtonElement).disabled).toBe(false);
    }
    expect(screen.getByTestId("jog").dataset.disabled).toBe("false");
    expect(screen.getByTestId("dimension").dataset.disabled).toBe("false");
    expect(screen.queryByText(/正在预览/)).toBeNull();
  });

  it("预览中头部提示，所有手动操作不可用", () => {
    hookState.previewSequenceId = 7;
    renderPanel();
    expect(screen.getByText("正在预览「开场」，无法操作")).not.toBeNull();
    for (const label of MAIN_ACTIONS) {
      expect((screen.getByRole("button", { name: label }) as HTMLButtonElement).disabled).toBe(true);
    }
    expect(screen.getByTestId("jog").dataset.disabled).toBe("true");
    expect(screen.getByTestId("dimension").dataset.disabled).toBe("true");
    expect(
      (screen.getByRole("button", { name: "保存当前位姿" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("没选物体时预览提示也显示", () => {
    hookState.selectedIds = [];
    hookState.previewSequenceId = 7;
    renderPanel();
    expect(screen.getByText("请先选择受控物体")).not.toBeNull();
    expect(screen.getByText("正在预览「开场」，无法操作")).not.toBeNull();
  });

  it("找不到序列名时提示通用文案", () => {
    hookState.previewSequenceId = 99;
    renderPanel();
    expect(screen.getByText("正在预览动作序列，无法操作")).not.toBeNull();
  });
});

describe("ManualControlPanel 离线编程", () => {
  const HEIGHT = { key: "height", label: "升降", unit: "mm" };
  const PITCH = { key: "pitch", label: "摆动 X", unit: "°" };
  const YAW = { key: "yaw", label: "摆动 Y", unit: "°" };
  const goOffline = () => {
    hookState.selectedIds = [1, 2];
    hookState.snapshots = new Map<number, unknown>([
      [1, { ...snapshot(1, "升降灯架-01"), live: false, lastPositions: { h: 250 },
        descriptor: { id: 1, name: "升降灯架-01", status: "offline", dimensions: [HEIGHT] } }],
      [2, { ...snapshot(2, "摆动架-02"), live: false,
        descriptor: { id: 2, name: "摆动架-02", status: "offline", dimensions: [HEIGHT, PITCH, YAW] } }],
    ]);
  };

  it("只留影子和保存位姿：设备操作、点动按钮和 GO 不可用，摇杆旋钮仍接影子", () => {
    goOffline();
    renderPanel();
    expect(screen.queryByText(/只能调影子/)).toBeNull();
    for (const label of MAIN_ACTIONS) {
      expect((screen.getByRole("button", { name: label }) as HTMLButtonElement).disabled).toBe(true);
    }
    const jog = screen.getByTestId("jog").dataset;
    expect([jog.disabled, jog.panelDisabled]).toEqual(["true", "false"]);
    const dimension = screen.getByTestId("dimension").dataset;
    expect([dimension.disabled, dimension.goDisabled]).toEqual(["false", "true"]);
  });

  it("保存的是影子，没设影子的物体存它停着的位置；一个影子都没有时不能存", () => {
    goOffline();
    const onSave = vi.fn();
    const view = render(<ManualControlPanel onSaveCurrentPose={onSave} />);
    const button = () => screen.getByRole("button", { name: "保存影子位姿" }) as HTMLButtonElement;
    expect(button().disabled).toBe(true);
    expect(screen.queryByText(/先调出影子/)).toBeNull();

    hookState.entries = [{ objectId: "2", target: { v1: 80, v2: 5.5, v3: 0 } }];
    view.rerender(<ManualControlPanel onSaveCurrentPose={onSave} />);
    fireEvent.click(button());
    const request = onSave.mock.calls[0]![0];
    expect(request.objectIds).toEqual([1, 2]);
    expect(request.poseForObject(1)).toEqual({ v1: 250, v2: 0, v3: 0 });
    expect(request.poseForObject(2)).toEqual({ v1: 80, v2: 5.5, v3: 0 });
  });

  it("动作页选着位姿时维度控制直接改位姿，离线取不到实际位置，按钮不可用", () => {
    goOffline();
    hookState.entries = [{ objectId: "1", target: { v1: 80 } }];
    render(<ManualControlPanel onSaveCurrentPose={vi.fn()} onDimensionWrite={vi.fn()} saveLabel="取当前 → 更新位姿" />);
    expect((screen.getByRole("button", { name: "取当前 → 更新位姿" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText(/没有实际位置可取/)).toBeNull();
  });

  it("连着主控时照旧保存实际位置，不受影子影响", () => {
    hookState.snapshots.set(1, { ...snapshot(1, "升降灯架-01"), live: true, positions: { h: 120 },
      descriptor: { id: 1, name: "升降灯架-01", status: "ready", dimensions: [HEIGHT] } });
    hookState.entries = [{ objectId: "1", target: { v1: 900 } }];
    const onSave = vi.fn();
    render(<ManualControlPanel onSaveCurrentPose={onSave} />);
    fireEvent.click(screen.getByRole("button", { name: "保存当前位姿" }));
    expect(onSave.mock.calls[0]![0].poseForObject(1)).toEqual({ v1: 120, v2: 0, v3: 0 });
  });
});

describe("ManualControlPanel 未耦合", () => {
  const live = (id: number, name: string, modelStatus: number) => ({ ...snapshot(id, name), live: true, modelStatus });
  const enabledActions = () => MAIN_ACTIONS.filter((label) => !screen.getByRole<HTMLButtonElement>("button", { name: label }).disabled);

  beforeEach(() => {
    hookState.selectedIds = [1, 2];
    hookState.snapshots = new Map([[1, live(1, "升降灯架-01", 16)], [2, live(2, "升降灯架-02", 2)]]);
  });

  it("选中的有一台未耦合，点动、维度控制和回原就变灰；已设的目标仍能清除，按键板照旧接着", () => {
    const { rerender } = renderPanel();
    expect(enabledActions()).toEqual(["耦合", "使能", "复位", "停止"]);
    const jog = screen.getByTestId("jog").dataset;
    expect([jog.disabled, jog.panelDisabled]).toEqual(["true", "false"]);
    const dimension = () => {
      const { disabled, goDisabled, clearDisabled } = screen.getByTestId("dimension").dataset;
      return [disabled, goDisabled, clearDisabled];
    };
    expect(dimension()).toEqual(["true", "true", "false"]);
    // 状态徽标已经写了未耦合，不再另写提示
    expect(screen.queryByText(/先耦合/)).toBeNull();

    hookState.snapshots.set(2, live(2, "升降灯架-02", 16));
    rerender(<ManualControlPanel onSaveCurrentPose={vi.fn()} />);
    expect(enabledActions()).toEqual(MAIN_ACTIONS);
    expect(screen.getByTestId("jog").dataset.disabled).toBe("false");
    expect(dimension()).toEqual(["false", "false", "false"]);
  });

  it("动作页选着位姿时，维度控制改的是位姿，照常可用；点动和 GO 仍不行", () => {
    render(<ManualControlPanel onDimensionWrite={vi.fn()} />);
    const { disabled, goDisabled } = screen.getByTestId("dimension").dataset;
    expect([disabled, goDisabled]).toEqual(["false", "true"]);
    expect(screen.getByTestId("jog").dataset.disabled).toBe("true");
  });
});

describe("ManualControlPanel 没显示时", () => {
  const view = (props: Partial<React.ComponentProps<typeof ManualControlPanel>> = {}) =>
    <ManualControlPanel background onSaveCurrentPose={vi.fn()} {...props} />;
  const reasonOf = (container: HTMLElement, command: string) =>
    container.querySelector<HTMLElement>(`[data-panel-command="${command}"]`)?.dataset.panelReason;

  it("屏幕按钮和方向键不再点动，摇杆旋钮照旧；同一个点动面板一直挂着，速度设置才不会丢", () => {
    const { rerender } = render(view({ background: false }));
    const jog = screen.getByTestId("jog");
    expect([jog.dataset.disabled, jog.dataset.panelDisabled]).toEqual(["false", "false"]);
    rerender(view());
    expect(screen.getByTestId("jog")).toBe(jog);
    expect([jog.dataset.disabled, jog.dataset.panelDisabled]).toEqual(["true", "false"]);
    expect(screen.queryByTestId("motion")).toBeNull();
    expect(screen.queryByTestId("dimension")).toBeNull();
    rerender(view({ background: false }));
    expect(screen.getByTestId("jog")).toBe(jog);
    expect(screen.getByTestId("dimension")).toBeTruthy();
  });

  it("预览时写明怎么退出：单屏按「返回」；三屏里「返回」键只认有焦点的那块屏，不提按键", () => {
    hookState.previewSequenceId = 7;
    const { container, rerender } = render(view());
    const single = "正在预览「开场」，按「返回」后可操作";
    expect(screen.getByTestId("jog").dataset.reason).toBe(single);
    for (const command of ["Couple", "Enable", "Reset", "Record"]) expect(reasonOf(container, command)).toBe(single);
    rerender(view({ panelMotion: "workspace" }));
    expect(screen.getByTestId("jog").dataset.reason).toBe("正在预览「开场」，退出预览后可操作");
  });

  it("屏幕与记录键提示同一保存限制；离线的原因只给按键，屏幕上不写", () => {
    const { container, rerender } = render(view({ saveBlockedReason: "新建章节需要节目编排权限" }));
    expect(reasonOf(container, "Record")).toBe("新建章节需要节目编排权限");
    expect(screen.getByText("新建章节需要节目编排权限")).toBeTruthy();
    hookState.snapshots.set(1, { ...snapshot(1, "升降灯架-01"), live: false,
      descriptor: { id: 1, name: "升降灯架-01", status: "offline", dimensions: [] } });
    rerender(view());
    expect(reasonOf(container, "Record")).toBe("离线时保存影子，先调出影子");
    expect(reasonOf(container, "Enable")).toBe("升降灯架-01 离线，只能调影子、存位姿");
    expect(screen.queryByText(/只能调影子|先调出影子/)).toBeNull();
  });
});

it("确认回原后由 GO 准备统一下发，才能跟踪进度和让点动接管", () => {
  hookState.selectedIds = [1];
  renderPanel();
  fireEvent.click(screen.getByRole("button", { name: "回原" }));
  expect(hookState.home).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "确认回原" }));
  expect(hookState.home).toHaveBeenCalledWith(["1"]);
});

describe("ManualControlPanel 停止", () => {
  it("停止传物体 id", async () => {
    const { sendStopModel } = await import("../../../hooks/manual-commands");
    hookState.snapshots.set(2, snapshot(2, "升降灯架-02"));
    hookState.selectedIds = [1, 2];
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "停止" }));
    expect(sendStopModel).toHaveBeenCalledWith([1, 2]);
    expect(screen.queryByRole("button", { name: "总停止" })).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

describe("ManualControlPanel 联机编辑", () => {
  it("操作传入的物体，顶部说明联机，按钮写明写到哪", () => {
    hookState.snapshots.set(2, snapshot(2, "升降灯架-02"));
    const onSave = vi.fn();
    render(
      <ManualControlPanel
        objectIds={[2]}
        liveLabel="联机编辑 4.0 s 的位姿"
        saveLabel="取当前 → 更新位姿"
        onSaveCurrentPose={onSave}
      />,
    );
    expect(screen.getByRole("status").textContent).toContain("联机编辑 4.0 s 的位姿");
    expect(screen.getByRole("heading", { name: "升降灯架-02" })).not.toBeNull();
    expect(screen.getByTestId("jog").dataset.objects).toBe("2");
    expect(screen.getByTestId("dimension").dataset.objects).toBe("2");

    fireEvent.click(screen.getByRole("button", { name: "取当前 → 更新位姿" }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ objectIds: [2] }));
  });

  it("不能取当前时按钮不可用并说明原因", () => {
    render(
      <ManualControlPanel
        saveLabel="取当前 → 更新位姿"
        saveBlockedReason="设备运动中，停稳后再取当前"
        onSaveCurrentPose={vi.fn()}
      />,
    );
    expect(
      (screen.getByRole("button", { name: "取当前 → 更新位姿" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByText("设备运动中，停稳后再取当前")).not.toBeNull();
  });
});
