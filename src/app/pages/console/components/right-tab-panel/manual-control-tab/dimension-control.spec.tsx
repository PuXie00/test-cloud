// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DisplayLengthUnitProvider } from "@/app/project/display-length-unit-provider";
import { DimensionControl } from "./dimension-control";

const { hookState } = vi.hoisted(() => ({
  hookState: {
    selectedIds: [] as number[],
    snapshots: new Map<number, unknown>(),
    objects: [] as unknown[],
    goState: { phase: "idle", mode: "abs", entries: [] as unknown[] },
    arm: vi.fn(),
    go: vi.fn(),
    cancel: vi.fn(),
    goBlock: null as string | null,
    runs: [] as unknown[],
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
vi.mock("../../../hooks/use-project-store", () => ({
  useProjectStore: () => ({ objects: hookState.objects }),
}));
vi.mock("../../../hooks/go-ready-provider", () => ({
  useGoReady: () => ({
    state: hookState.goState,
    arm: hookState.arm,
    go: hookState.go,
    cancel: hookState.cancel,
    clear: vi.fn(),
    goBlock: () => hookState.goBlock,
    runs: hookState.runs,
  }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const HEIGHT = { key: "height", label: "升降", unit: "mm" };
const ANGLE = { key: "angle", label: "旋转", unit: "°" };
const PITCH = { key: "pitch", label: "摆动 X", unit: "°" };
const YAW = { key: "yaw", label: "摆动 Y", unit: "°" };

const snapshot = (
  id: number,
  dimensions: { key: string; label: string; unit: string }[],
  positions: { h?: number; p?: number; y?: number } | null,
) => ({ descriptor: { id, name: `obj${id}`, dimensions }, positions });

const motion = (min: number, max: number) => ({ minAngle: min, maxAngle: max });

/** 选中升降灯架（1，只有虚轴 1）和多点倾斜（2，三根虚轴） */
const selectLiftAndSwing = () => {
  hookState.selectedIds = [1, 2];
  hookState.snapshots = new Map<number, unknown>([
    [1, snapshot(1, [HEIGHT], { h: 100 })],
    [2, snapshot(2, [HEIGHT, PITCH, YAW], { h: 100, p: 5, y: -3 })],
  ]);
  hookState.objects = [
    { id: 1, controlType: "singlePointMove", motionParams: { h: motion(0, 1000) } },
    {
      id: 2,
      controlType: "dualTiltFourPointSwing",
      motionParams: { h: motion(0, 500), p: motion(-30, 30), y: motion(-20, 20) },
    },
  ];
};

const controlElement = (disabled = false) => (
  <DisplayLengthUnitProvider initialUnit="mm">
    <DimensionControl disabled={disabled} />
  </DisplayLengthUnitProvider>
);

const renderControl = (disabled = false) => render(controlElement(disabled));

it("改不了目标时（未耦合）也能单独留着「清除」，把先前设的清掉", () => {
  selectLiftAndSwing();
  hookState.goState = { phase: "armed", mode: "abs", entries: [{ objectId: "1", target: { v1: 300 }, current: { v1: 100 } }] };
  const clear = () => screen.getByRole<HTMLButtonElement>("button", { name: "取消选中物体 GO" });
  const view = render(
    <DisplayLengthUnitProvider initialUnit="mm"><DimensionControl disabled goDisabled /></DisplayLengthUnitProvider>,
  );
  expect(clear().disabled).toBe(true);
  view.rerender(
    <DisplayLengthUnitProvider initialUnit="mm"><DimensionControl disabled goDisabled clearDisabled={false} /></DisplayLengthUnitProvider>,
  );
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "选中物体 GO" }).disabled).toBe(true);
  fireEvent.click(clear());
  expect(hookState.cancel).toHaveBeenCalledWith(["1", "2"]);
});

const numericOf = (ariaLabel: string) => {
  const numeric = screen.getByLabelText(ariaLabel).closest("[data-history-interaction='numeric']");
  expect(numeric).not.toBeNull();
  return numeric as HTMLElement;
};

const stepUp = (ariaLabel: string) =>
  fireEvent.mouseDown(within(numericOf(ariaLabel)).getByRole("button", { name: "增加" }));

const relativeInput = (label: string) =>
  screen.getByRole("spinbutton", { name: label }) as HTMLInputElement;

const clickRelativeButton = (label: string, name: string) => {
  const row = screen.getByRole("group", { name: `${label} 相对控制` });
  const button = within(row).getByRole("button", { name });
  // jsdom 的 mouseDown 不会像浏览器一样自动转移焦点。
  if (fireEvent.mouseDown(button, { button: 0 })) act(() => button.focus());
  fireEvent.mouseUp(button, { button: 0 });
  fireEvent.click(button);
};

beforeEach(() => {
  hookState.selectedIds = [];
  hookState.snapshots = new Map();
  hookState.objects = [];
  hookState.goState = { phase: "idle", mode: "abs", entries: [] };
  hookState.goBlock = null;
  hookState.runs = [];
  hookState.arm.mockClear();
  hookState.go.mockClear();
  hookState.cancel.mockClear();
});

afterEach(() => cleanup());

describe("DimensionControl 显示", () => {
  it("单选只显示该物体有的虚轴", () => {
    hookState.selectedIds = [1];
    hookState.snapshots = new Map<number, unknown>([[1, snapshot(1, [HEIGHT], { h: 100 })]]);
    hookState.objects = [
      { id: 1, controlType: "singlePointMove", motionParams: { h: motion(0, 1000) } },
    ];
    renderControl();
    expect(screen.getByLabelText("虚轴1")).not.toBeNull();
    expect(screen.queryByLabelText("虚轴2")).toBeNull();
    expect(screen.queryByLabelText("虚轴3")).toBeNull();
  });

  it("多选显示虚轴的并集，不是交集", () => {
    selectLiftAndSwing();
    renderControl();
    expect(screen.getByLabelText("虚轴1")).not.toBeNull();
    expect(screen.getByLabelText("虚轴2")).not.toBeNull();
    expect(screen.getByLabelText("虚轴3")).not.toBeNull();
  });

  it("绝对模式：没设目标时显示物体当前位置", () => {
    selectLiftAndSwing();
    renderControl();
    expect(numericOf("虚轴1").textContent).toContain("100.0");
    expect(numericOf("虚轴2").textContent).toContain("5.0");
    expect(numericOf("虚轴3").textContent).toContain("-3.0");
    expect(numericOf("虚轴1").textContent).not.toContain("--");
  });

  it("绝对模式：各物体位置不一致显示 --", () => {
    selectLiftAndSwing();
    hookState.snapshots.set(1, snapshot(1, [HEIGHT], { h: 250 }));
    renderControl();
    expect(numericOf("虚轴1").textContent).toContain("--");
    // 虚轴 2 只有多点倾斜有，不受升降灯架影响
    expect(numericOf("虚轴2").textContent).toContain("5.0");
  });

  it("绝对模式：没设目标时输入框跟着当前位置变化", () => {
    selectLiftAndSwing();
    const { rerender } = renderControl();
    expect(numericOf("虚轴1").textContent).toContain("100.0");
    hookState.snapshots.set(1, snapshot(1, [HEIGHT], { h: 420 }));
    hookState.snapshots.set(2, snapshot(2, [HEIGHT, PITCH, YAW], { h: 420, p: 5, y: -3 }));
    rerender(controlElement());
    expect(numericOf("虚轴1").textContent).toContain("420.0");
  });

  it("绝对模式：没有位置数据显示 --", () => {
    selectLiftAndSwing();
    hookState.snapshots.set(1, snapshot(1, [HEIGHT], null));
    renderControl();
    expect(numericOf("虚轴1").textContent).toContain("--");
  });

  it("绝对模式：已设目标的物体显示目标，不是当前位置", () => {
    selectLiftAndSwing();
    hookState.goState = {
      phase: "armed",
      mode: "abs",
      entries: [
        { objectId: "1", target: { v1: 300 }, current: {} },
        { objectId: "2", target: { v1: 200, v2: 5, v3: -3 }, current: {} },
      ],
    };
    const { unmount } = renderControl();
    expect(numericOf("虚轴1").textContent).toContain("--");
    unmount();

    hookState.goState = {
      phase: "armed",
      mode: "abs",
      entries: [
        { objectId: "1", target: { v1: 300 }, current: {} },
        { objectId: "2", target: { v1: 300, v2: 5, v3: -3 }, current: {} },
      ],
    };
    renderControl();
    expect(numericOf("虚轴1").textContent).toContain("300.0");
  });

  it("所选物体虚轴 1 单位不一致时不显示单位", () => {
    hookState.selectedIds = [1, 2];
    hookState.snapshots = new Map<number, unknown>([
      [1, snapshot(1, [HEIGHT], { h: 100 })],
      [2, snapshot(2, [ANGLE], { h: 10 })],
    ]);
    hookState.objects = [
      { id: 1, controlType: "singlePointMove", motionParams: { h: motion(0, 1000) } },
      { id: 2, controlType: "singlePointRotation", motionParams: { h: motion(0, 360) } },
    ];
    renderControl();
    expect(numericOf("虚轴1").textContent).not.toContain("mm");
    expect(numericOf("虚轴1").textContent).not.toContain("°");
  });

  it("单位一致时显示单位", () => {
    selectLiftAndSwing();
    renderControl();
    expect(numericOf("虚轴1").textContent).toContain("mm");
    expect(numericOf("虚轴2").textContent).toContain("°");
  });
});

describe("DimensionControl 写入", () => {
  it("相对模式：只写有这根虚轴的物体，没有这根轴的物体不动", () => {
    selectLiftAndSwing();
    renderControl();
    fireEvent.click(screen.getByRole("tab", { name: "相对" }));
    clickRelativeButton("虚轴2", "+0.1");
    expect(hookState.arm).toHaveBeenCalledTimes(1);
    const [entries, mode] = hookState.arm.mock.calls[0] as [
      { objectId: string; target: Record<string, number> }[],
      string,
    ];
    expect(mode).toBe("rel");
    expect(entries.map((entry) => entry.objectId)).toEqual(["2"]);
    expect(entries[0]?.target.v2).toBeCloseTo(5.1);
    // 第一次进入 GO 准备：其余虚轴保持当前位置
    expect(entries[0]?.target.v1).toBe(100);
    expect(entries[0]?.target.v3).toBe(-3);
  });

  it("相对模式：每个物体按自己的行程截断", () => {
    selectLiftAndSwing();
    hookState.snapshots.set(1, snapshot(1, [HEIGHT], { h: 1000 }));
    hookState.snapshots.set(2, snapshot(2, [HEIGHT, PITCH, YAW], { h: 500, p: 0, y: 0 }));
    renderControl();
    fireEvent.click(screen.getByRole("tab", { name: "相对" }));
    clickRelativeButton("虚轴1", "+50");
    const [entries] = hookState.arm.mock.calls[0] as [
      { objectId: string; target: Record<string, number> }[],
    ];
    expect(entries.map((entry) => [entry.objectId, entry.target.v1])).toEqual([
      ["1", 1000],
      ["2", 500],
    ]);
  });

  it("相对模式：每次点击正负微调值都叠加到各物体自己的目标", () => {
    selectLiftAndSwing();
    hookState.goState = {
      phase: "armed",
      mode: "abs",
      entries: [
        { objectId: "1", target: { v1: 400 }, current: {} },
        { objectId: "2", target: { v1: 250 }, current: {} },
      ],
    };
    const { rerender } = renderControl();
    fireEvent.click(screen.getByRole("tab", { name: "相对" }));
    for (const [index, { button, targets }] of [
      { button: "+50", targets: [450, 300] },
      { button: "+1", targets: [451, 301] },
      { button: "−100", targets: [351, 201] },
    ].entries()) {
      clickRelativeButton("虚轴1", button);
      expect(hookState.arm).toHaveBeenCalledTimes(index + 1);
      const [entries, mode] = hookState.arm.mock.calls[index] as [
        { objectId: string; target: Record<string, number> }[],
        string,
      ];
      expect(mode).toBe("rel");
      expect(entries.map((entry) => [entry.objectId, entry.target.v1])).toEqual([
        ["1", targets[0]],
        ["2", targets[1]],
      ]);
      hookState.goState = { phase: "armed", mode: "rel", entries };
      rerender(controlElement());
    }
    expect(hookState.go).not.toHaveBeenCalled();
  });

  it("相对模式：正负微调按各轴显示单位直接提交，保留手输草稿", () => {
    selectLiftAndSwing();
    const onWrite = vi.fn();
    render(<DisplayLengthUnitProvider initialUnit="cm"><DimensionControl onWrite={onWrite} /></DisplayLengthUnitProvider>);
    fireEvent.click(screen.getByRole("tab", { name: "相对" }));
    const height = relativeInput("虚轴1");
    const pitch = relativeInput("虚轴2");
    act(() => height.focus());
    fireEvent.change(height, { target: { value: "2.3" } });
    clickRelativeButton("虚轴1", "+1");
    clickRelativeButton("虚轴2", "−0.1");
    expect(document.activeElement).toBe(height);
    expect(height.valueAsNumber).toBe(2.3);
    expect(pitch.valueAsNumber).toBe(0);
    expect(onWrite.mock.calls).toEqual([
      [{ mode: "rel", axis: "v1", value: 10 }],
      [{ mode: "rel", axis: "v2", value: -0.1 }],
    ]);
    expect(hookState.go).not.toHaveBeenCalled();
  });

  it("相对模式：手输增量可用正负按钮调整，回车或失焦各提交一次", () => {
    selectLiftAndSwing();
    const onWrite = vi.fn();
    render(<DisplayLengthUnitProvider initialUnit="cm"><DimensionControl onWrite={onWrite} /></DisplayLengthUnitProvider>);
    fireEvent.click(screen.getByRole("tab", { name: "相对" }));
    const height = relativeInput("虚轴1");
    const pitch = relativeInput("虚轴2");
    act(() => height.focus());
    fireEvent.change(height, { target: { value: "0.5" } });
    clickRelativeButton("虚轴1", "减少");
    expect(height.valueAsNumber).toBe(0.4);
    expect(document.activeElement).toBe(height);
    expect(onWrite).not.toHaveBeenCalled();
    fireEvent.keyDown(height, { key: "Enter" });
    act(() => pitch.focus());
    fireEvent.change(pitch, { target: { value: "0.5" } });
    expect(document.activeElement).toBe(pitch);
    expect(pitch.valueAsNumber).toBe(0.5);
    expect(height.valueAsNumber).toBe(0.4);
    clickRelativeButton("虚轴2", "增加");
    expect(pitch.valueAsNumber).toBe(0.6);
    expect(onWrite).toHaveBeenCalledTimes(1);
    act(() => pitch.blur());
    expect(onWrite.mock.calls).toEqual([
      [{ mode: "rel", axis: "v1", value: 4 }],
      [{ mode: "rel", axis: "v2", value: 0.6 }],
    ]);
    expect(hookState.go).not.toHaveBeenCalled();
  });

  it.each([
    ["虚轴1", ["−100", "−50", "−1", "+1", "+50", "+100"]],
    ["虚轴2", ["−5", "−1", "−0.1", "+0.1", "+1", "+5"]],
    ["虚轴3", ["−5", "−1", "−0.1", "+0.1", "+1", "+5"]],
  ])("相对模式：%s 只有一行六个微调按钮，从负到正", (axis, labels) => {
    selectLiftAndSwing();
    renderControl();
    fireEvent.click(screen.getByRole("tab", { name: "相对" }));
    const row = within(screen.getByRole("group", { name: `${axis} 微调` }));
    expect(row.getAllByRole("button").map((button) => button.textContent)).toEqual(labels);
  });

  it("相对模式：保留已输入的增量，每次回车叠加到上一次目标", () => {
    selectLiftAndSwing();
    const { rerender } = renderControl();
    fireEvent.click(screen.getByRole("tab", { name: "相对" }));
    const field = relativeInput("虚轴1");
    fireEvent.change(field, { target: { value: "-12.3" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(hookState.arm).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ objectId: "1", target: { v1: 87.7 } })]),
      "rel",
    );
    hookState.goState = { phase: "armed", mode: "rel", entries: hookState.arm.mock.calls[0]![0] };
    rerender(controlElement());
    expect(relativeInput("虚轴1").value).toBe("-12.3");
    fireEvent.keyDown(relativeInput("虚轴1"), { key: "Enter" });
    fireEvent.blur(relativeInput("虚轴1"));
    expect(hookState.arm).toHaveBeenCalledTimes(2);
    expect(hookState.arm).toHaveBeenLastCalledWith(
      expect.arrayContaining([expect.objectContaining({ objectId: "1", target: { v1: 75.4 } })]),
      "rel",
    );
    expect(hookState.go).not.toHaveBeenCalled();
  });

  it("相对模式：加减直接调整手输草稿，Esc 放弃草稿", async () => {
    selectLiftAndSwing();
    renderControl();
    fireEvent.click(screen.getByRole("tab", { name: "相对" }));
    const field = relativeInput("虚轴1");
    act(() => field.focus());
    fireEvent.change(field, { target: { value: "2.3" } });
    clickRelativeButton("虚轴1", "增加");
    expect(field.valueAsNumber).toBe(3.3);
    await act(async () => { fireEvent.keyDown(field, { key: "Escape" }); });
    expect(field.valueAsNumber).toBe(0);
    expect(hookState.arm).not.toHaveBeenCalled();
    expect(hookState.go).not.toHaveBeenCalled();
  });

  it("绝对模式：同一个值写给所有有这根轴的物体，其余虚轴保持当前位置", () => {
    selectLiftAndSwing();
    renderControl();
    stepUp("虚轴1");
    const [entries, mode] = hookState.arm.mock.calls[0] as [
      { objectId: string; target: Record<string, number> }[],
      string,
    ];
    expect(mode).toBe("abs");
    // 从显示的当前位置 100 步进 1
    expect(entries.map((entry) => [entry.objectId, entry.target.v1])).toEqual([
      ["1", 101],
      ["2", 101],
    ]);
    expect(entries[1]?.target.v2).toBe(5);
    expect(entries[1]?.target.v3).toBe(-3);
  });
});

describe("DimensionControl GO", () => {
  it("有所选物体的 GO 目标时可以 GO / 清除，作用于所选物体", () => {
    selectLiftAndSwing();
    hookState.goState = {
      phase: "armed",
      mode: "abs",
      entries: [{ objectId: "2", target: { v1: 10, v2: 0, v3: 0 }, current: {} }],
    };
    renderControl();
    fireEvent.click(screen.getByRole("button", { name: "选中物体 GO" }));
    expect(hookState.go).toHaveBeenCalledWith(["1", "2"]);
    fireEvent.click(screen.getByRole("button", { name: "取消选中物体 GO" }));
    expect(hookState.cancel).toHaveBeenCalledWith(["1", "2"]);
  });

  it("走完没到位的结果显示在 GO 旁，用清除收起", () => {
    selectLiftAndSwing();
    hookState.runs = [{
      objectId: "2", kind: "home", startedAt: 0, target: { v1: 0 }, axes: [], rotation: null, plannedMs: 0,
      phase: "interrupted", endedAt: 2500, endRatio: 0.4,
    }];
    renderControl();
    expect(screen.getByRole("status").textContent).toBe("回原被点动打断，未回到原位（40%）2.5 s");
    fireEvent.click(screen.getByRole("button", { name: "取消选中物体 GO" }));
    expect(hookState.cancel).toHaveBeenCalledWith(["1", "2"]);
  });

  it("没有 GO 目标时 GO 和清除不可用", () => {
    selectLiftAndSwing();
    renderControl();
    expect((screen.getByRole("button", { name: "选中物体 GO" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(
      (screen.getByRole("button", { name: "取消选中物体 GO" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});

describe("DimensionControl 离线编程", () => {
  const goOffline = (lastPositions: { h?: number; p?: number; y?: number } | null) => {
    selectLiftAndSwing();
    for (const [id, dimensions] of [[1, [HEIGHT]], [2, [HEIGHT, PITCH, YAW]]] as const) {
      hookState.snapshots.set(id, { ...snapshot(id, [...dimensions], null), live: false, lastPositions });
    }
    hookState.goBlock = "未连接主控，不能 GO";
  };

  it("从没连上过时从各轴 0 起调影子，GO 不可用，不另写提示", () => {
    goOffline(null);
    renderControl();
    expect(numericOf("虚轴1").textContent).toContain("0.0");
    stepUp("虚轴2");
    const [entries] = hookState.arm.mock.calls[0] as [{ objectId: string; target: Record<string, number> }[]];
    expect(entries).toEqual([expect.objectContaining({ objectId: "2", target: { v1: 0, v2: 0.1, v3: 0 } })]);
    expect((screen.getByRole("button", { name: "选中物体 GO" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText(/未连接主控/)).toBeNull();
  });

  it("断线后从最后的位置接着调，不把它当作当前位置显示", () => {
    goOffline({ h: 300, p: 4, y: -2 });
    render(
      <DisplayLengthUnitProvider initialUnit="mm">
        <DimensionControl showCurrent onCaptureAxis={vi.fn()} />
      </DisplayLengthUnitProvider>,
    );
    expect(numericOf("虚轴1").textContent).toContain("300.0");
    expect(screen.getByLabelText("虚轴1 当前位置").textContent).toBe("当前 --");
    expect((screen.getByRole("button", { name: "虚轴1 取当前" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("连上后离线影子可以直接 GO", () => {
    selectLiftAndSwing();
    hookState.goState = {
      phase: "armed",
      mode: "abs",
      entries: [{ objectId: "2", target: { v1: 10, v2: 0, v3: 0 }, current: {}, offline: true }],
    };
    renderControl();
    fireEvent.click(screen.getByRole("button", { name: "选中物体 GO" }));
    expect(hookState.go).toHaveBeenCalledWith(["1", "2"]);
  });
});

describe("DimensionControl 清除时另外要做的事", () => {
  it("给了 onClear 时清除 GO 目标后再调用它", () => {
    selectLiftAndSwing();
    hookState.goState = {
      phase: "armed",
      mode: "abs",
      entries: [{ objectId: "2", target: { v1: 10, v2: 0, v3: 0 }, current: {} }],
    };
    const onClear = vi.fn();
    render(
      <DisplayLengthUnitProvider initialUnit="mm">
        <DimensionControl objectIds={[2]} onClear={onClear} />
      </DisplayLengthUnitProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "取消选中物体 GO" }));
    expect(hookState.cancel).toHaveBeenCalledWith(["2"]);
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("没有 GO 目标或不能操作时也能点，只做 onClear", () => {
    selectLiftAndSwing();
    const onClear = vi.fn();
    render(
      <DisplayLengthUnitProvider initialUnit="mm">
        <DimensionControl objectIds={[2]} disabled onClear={onClear} />
      </DisplayLengthUnitProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "取消选中物体 GO" }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });
});

describe("DimensionControl 没有当前位置读数", () => {
  it("虚轴旁不再显示当前位置，看 3D 标签", () => {
    selectLiftAndSwing();
    renderControl();
    expect(screen.queryByLabelText("虚轴1 当前位置")).toBeNull();
    expect(screen.queryByText(/^当前 /)).toBeNull();
  });

  it("传入 objectIds 时操作这些物体而不是全局选择", () => {
    selectLiftAndSwing();
    hookState.selectedIds = [];
    hookState.goState = {
      phase: "armed",
      mode: "abs",
      entries: [{ objectId: "2", target: { v1: 10, v2: 0, v3: 0 }, current: {} }],
    };
    render(
      <DisplayLengthUnitProvider initialUnit="mm">
        <DimensionControl objectIds={[2]} />
      </DisplayLengthUnitProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "选中物体 GO" }));
    expect(hookState.go).toHaveBeenCalledWith(["2"]);
  });
});

describe("DimensionControl 动作页联机", () => {
  it("选着位姿时写进位姿而不是设 GO 目标；每根轴对照当前位置，可以只取一根轴", () => {
    selectLiftAndSwing();
    const onWrite = vi.fn();
    const onCaptureAxis = vi.fn();
    render(
      <DisplayLengthUnitProvider initialUnit="mm">
        <DimensionControl showCurrent onWrite={onWrite} onCaptureAxis={onCaptureAxis} />
      </DisplayLengthUnitProvider>,
    );
    stepUp("虚轴1");
    expect(onWrite).toHaveBeenCalledWith({ mode: "abs", axis: "v1", value: 101 });
    expect(hookState.arm).not.toHaveBeenCalled();
    // 两台的虚轴1 都在 100；虚轴2 只有物体 2 有
    expect(screen.getByLabelText("虚轴1 当前位置").textContent).toBe("当前 100 mm");
    expect(screen.getByLabelText("虚轴2 当前位置").textContent).toMatch(/^当前 5 ?°$/);
    fireEvent.click(screen.getByRole("button", { name: "虚轴2 取当前" }));
    expect(onCaptureAxis).toHaveBeenCalledWith("v2");
  });

  it("控制页不显示当前位置和单轴取当前", () => {
    selectLiftAndSwing();
    renderControl();
    expect(screen.queryByLabelText("虚轴1 当前位置")).toBeNull();
    expect(screen.queryByRole("button", { name: "虚轴1 取当前" })).toBeNull();
  });
});
