// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import { ActionBuilderRightSidebar } from "./action-builder-right-sidebar";

const broken: ActionSequenceConfig = {
  id: 97,
  name: "Broken",
  trajectoryMode: false,
  blocks: [
    {
      id: "bad-preset",
      kind: "static-preset",
      presetId: "not-a-preset",
      atMs: 1000,
      orderedObjectIds: [7],
      params: { v1: 0, v2: 0, v3: 0 },
    },
  ],
  segments: [],
};

const { builderState } = vi.hoisted(() => ({
  builderState: { current: {} as Record<string, unknown> },
}));

vi.mock("./use-action-builder", () => ({
  useActionBuilder: () => builderState.current,
}));

vi.mock("@/app/project/display-length-unit-provider", () => ({
  useSessionDisplayLengthUnit: () => "mm" as const,
}));

vi.mock("./right-panel/live-edit", () => ({ LivePoseGoBinding: () => <span>实时位姿绑定</span> }));
vi.mock("./right-panel/action-manual-control-tab", () => ({
  ActionManualControlTab: ({ hidden }: { hidden: boolean }) => <div data-hidden={hidden}>手动操作内容</div>,
}));
vi.mock("../program-panel/program-panel", () => ({
  ProgramPanel: ({ variant }: { variant: string }) => <div>{variant === "authoring" && "节目编排内容"}</div>,
}));

const mockBuilder = (overrides: Record<string, unknown> = {}) => {
  builderState.current = {
    activeRightTab: "selection",
    setActiveRightTab: vi.fn(),
    sequence: broken,
    dockMode: "sequence",
    selection: { kind: "block", blockId: "bad-preset" },
    selectedObjectIds: [],
    sequenceMissingHint: false,
    posePreview: null,
    clearPosePreview: vi.fn(),
    handlePreviewPoseAxisWrite: vi.fn(),
    handleReplaceTimelineBlock: vi.fn(),
    handleUpdateSegmentSettings: vi.fn(),
    handleBlockDelete: vi.fn(),
    handleTrajectoryModeChange: vi.fn(),
    handleLoopChange: vi.fn(),
    handleCreatePose: vi.fn(),
    handleCreateSetEnabled: vi.fn(),
    handleCreateSequence: vi.fn(),
    handleApplyStaticPreset: vi.fn(),
    handleApplyDynamicPreset: vi.fn(),
    getTimelineObject: () => undefined,
    sequenceIssues: [],
    ...overrides,
  };
};

afterEach(() => {
  cleanup();
});

/** 这几台在 atMs 新加位姿；existing 里的是改已有的那个 */
const targetsAt = (atMs: number, objectIds: readonly number[], existing: Readonly<Record<number, string>> = {}) =>
  new Map(objectIds.map((id) => [id, { blockId: existing[id] ?? null, atMs }]));

describe("action builder right sidebar", () => {
  beforeEach(() => {
    mockBuilder();
  });

  it("does not throw when rendering a sequence with an unknown preset", () => {
    expect(() => render(<ActionBuilderRightSidebar />)).not.toThrow();
    expect(screen.getByRole("button", { name: "删除" })).not.toBeNull();
  });

  it.each(["manual", "program"])("keeps selection properties visible when the shared tab is %s", (activeRightTab) => {
    mockBuilder({ activeRightTab, liveMode: true });
    const view = render(<ActionBuilderRightSidebar propertiesOnly />);
    expect(screen.getByRole("button", { name: "删除" })).toBeTruthy();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.getByText("实时位姿绑定")).toBeTruthy();
    expect(screen.queryByText("节目编排内容")).toBeNull();
    expect(screen.queryByText("手动操作内容")).toBeNull();

    mockBuilder({ activeRightTab, liveMode: false });
    view.rerender(<ActionBuilderRightSidebar propertiesOnly />);
    expect(screen.queryByText("实时位姿绑定")).toBeNull();
    expect(screen.getByRole("button", { name: "删除" })).toBeTruthy();
  });

  it("lets the single-screen sidebar switch between properties, manual control and program management", () => {
    const setActiveRightTab = vi.fn();
    mockBuilder({ setActiveRightTab });
    const view = render(<ActionBuilderRightSidebar />);
    expect(screen.getByRole("tab", { name: "属性", selected: true })).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "手动控制" }));
    expect(setActiveRightTab).toHaveBeenCalledWith("manual");
    mockBuilder({ activeRightTab: "manual", setActiveRightTab });
    view.rerender(<ActionBuilderRightSidebar />);
    expect(screen.getByText("手动操作内容")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "删除" })).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "节目管理" }));
    expect(setActiveRightTab).toHaveBeenCalledWith("program");
    mockBuilder({ activeRightTab: "program", setActiveRightTab });
    view.rerender(<ActionBuilderRightSidebar />);
    expect(screen.getByText("节目编排内容")).toBeTruthy();
    expect(screen.queryByText("手动操作内容")).toBeNull();
  });

  it("does not show a trajectory switch in the right panel when nothing is selected", () => {
    mockBuilder({
      sequence: {
        id: 1,
        name: "Seq",
        trajectoryMode: false,
        blocks: [],
        segments: [],
      },
      selection: null,
    });
    render(<ActionBuilderRightSidebar />);
    expect(screen.queryByRole("switch", { name: "强制轨迹" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "循环" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "动作序列" })).toBeNull();
  });

  it("suspends panel motion during pose preview without replacing the manual form", () => {
    mockBuilder({ activeRightTab: "manual" });
    const view = render(<ActionBuilderRightSidebar />);
    const manual = screen.getByText("手动操作内容");
    expect(manual.dataset.hidden).toBe("false");
    mockBuilder({ activeRightTab: "manual", posePreview: { targets: targetsAt(2300, [8]), values: new Map([[8, { v1: 125 }]]) } });
    view.rerender(<ActionBuilderRightSidebar />);
    expect(manual.dataset.hidden).toBe("true");
    mockBuilder({ activeRightTab: "manual" });
    view.rerender(<ActionBuilderRightSidebar />);
    expect(screen.getByText("手动操作内容")).toBe(manual);
    expect(manual.dataset.hidden).toBe("false");
  });

  it("shows the preview properties and restores the previous panel when preview ends", () => {
    const handleCreatePose = vi.fn();
    const setActiveRightTab = vi.fn();
    const clearPosePreview = vi.fn();
    mockBuilder({
      activeRightTab: "program",
      setActiveRightTab,
      handleCreatePose,
      clearPosePreview,
      posePreview: { targets: targetsAt(2300, [8]), values: new Map([[8, { v1: 125 }]]) },
    });
    const view = render(<ActionBuilderRightSidebar />);

    expect(screen.getByRole("tab", { name: "属性", selected: true })).toBeTruthy();
    const preview = within(screen.getByRole("region", { name: "新位姿" }));
    expect(preview.getByText("2.3 s")).toBeTruthy();
    expect(preview.getByLabelText("虚轴1").textContent).toContain("125");
    expect(preview.queryByText("多选")).toBeNull();
    fireEvent.click(preview.getByRole("button", { name: "添加位姿" }));
    expect(handleCreatePose).toHaveBeenCalledWith([8]);
    expect(setActiveRightTab).not.toHaveBeenCalled();
    // 和其它属性一样有返回：放弃这次调整
    fireEvent.click(preview.getByRole("button", { name: "返回" }));
    expect(clearPosePreview).toHaveBeenCalledOnce();

    mockBuilder({ activeRightTab: "program" });
    view.rerender(<ActionBuilderRightSidebar />);
    expect(screen.queryByRole("region", { name: "新位姿" })).toBeNull();
    expect(screen.getByRole("tab", { name: "节目管理", selected: true })).toBeTruthy();
    expect(screen.getByText("节目编排内容")).toBeTruthy();
  });

  it("edits mixed previews using absolute values and signed relative increments", () => {
    const handlePreviewPoseAxisWrite = vi.fn();
    const getTimelineObject = (id: number) => ({
      name: `模型 ${id}`,
      enabledAxes: ["v1"],
      rangeByAxis: { v1: { min: 0, max: 101 } },
      controlType: "singlePointMove",
      liftSign: -1,
    });
    mockBuilder({
      getTimelineObject,
      handlePreviewPoseAxisWrite,
      posePreview: { targets: targetsAt(2300, [8, 9]), values: new Map([[8, { v1: 100 }], [9, { v1: 101 }]]) },
    });
    const view = render(<ActionBuilderRightSidebar propertiesOnly />);
    const preview = within(screen.getByRole("region", { name: "新位姿" }));
    expect(preview.getByLabelText("虚轴1").textContent).toContain("--");
    // 一起调的模型不列名字（3D 视图和时间轴上看得到），只标多选和个数
    expect(preview.getByText("多选").textContent).toBe("多选2");
    expect(preview.queryByText(/模型 8/)).toBeNull();

    mockBuilder({
      getTimelineObject,
      handlePreviewPoseAxisWrite,
      posePreview: { targets: targetsAt(2300, [8]), values: new Map([[8, { v1: 100 }]]) },
    });
    view.rerender(<ActionBuilderRightSidebar propertiesOnly />);
    const singlePreview = within(screen.getByRole("region", { name: "新位姿" }));
    const numeric = singlePreview.getByLabelText("虚轴1").closest("[data-history-interaction='numeric']") as HTMLElement;
    fireEvent.mouseDown(within(numeric).getByRole("button", { name: "增加" }));
    expect(handlePreviewPoseAxisWrite).toHaveBeenLastCalledWith({ mode: "abs", axis: "v1", value: 101, objectIds: [8] });

    fireEvent.click(singlePreview.getByRole("tab", { name: "相对" }));
    // 升降往上为正，方向由写入时逐台换算
    fireEvent.click(singlePreview.getByRole("button", { name: "虚轴1 升高 1" }));
    expect(handlePreviewPoseAxisWrite).toHaveBeenLastCalledWith({ mode: "lift", axis: "v1", value: 1, objectIds: [8] });
  });

  it.each([{ objectIds: [8] }, { objectIds: [8, 9] }])("uses ordinary pose properties for $objectIds", ({ objectIds }) => {
    const handleCreatePose = vi.fn();
    const handlePreviewPoseAxisWrite = vi.fn();
    const handleReplaceTimelineBlock = vi.fn();
    const handleBatchEdit = vi.fn();
    mockBuilder({
      sequence: {
        id: 1, name: "Seq", trajectoryMode: false, segments: [],
        blocks: objectIds.map((objectId) => ({
          id: String(objectId), kind: "pose", objectId, atMs: 2300, pose: { v1: 100 },
        })),
      },
      selection: null,
      getTimelineObject: (id: number) => ({
        name: `模型 ${id}`, enabledAxes: ["v1"], controlType: "singlePointMove", liftSign: -1,
      }),
      posePreview: {
        targets: targetsAt(2300, objectIds, { 8: "8", 9: "9" }), values: new Map(objectIds.map((id) => [id, { v1: 125 }])),
      },
      handleCreatePose,
      handlePreviewPoseAxisWrite,
      handleReplaceTimelineBlock,
      handleBatchEdit,
    });
    render(<ActionBuilderRightSidebar propertiesOnly />);

    expect(screen.queryByRole("region", { name: "新位姿" })).toBeNull();
    expect(screen.getByRole("heading", { name: objectIds.length === 1 ? "模型 8" : "模型 2 台" })).toBeTruthy();
    const absolute = screen.getByLabelText("虚轴1");
    expect(absolute.textContent).toContain("125");
    const numeric = absolute.closest("[data-history-interaction='numeric']") as HTMLElement;
    fireEvent.mouseDown(within(numeric).getByRole("button", { name: "增加" }));
    expect(handlePreviewPoseAxisWrite).toHaveBeenLastCalledWith({ mode: "abs", axis: "v1", value: 126, objectIds });

    fireEvent.click(screen.getByRole("tab", { name: "相对" }));
    fireEvent.click(screen.getByRole("button", { name: "虚轴1 升高 50" }));
    expect(handlePreviewPoseAxisWrite).toHaveBeenLastCalledWith({ mode: "lift", axis: "v1", value: 50, objectIds });
    expect(handleReplaceTimelineBlock).not.toHaveBeenCalled();
    expect(handleBatchEdit).not.toHaveBeenCalled();
    // 已经有位姿，写回它们
    fireEvent.click(screen.getByRole("button", { name: `更新 ${objectIds.length} 个位姿` }));
    expect(handleCreatePose).toHaveBeenCalledWith(objectIds);
  });

  it("limits the preview properties to the current object while adding every previewed pose", () => {
    const sequence: ActionSequenceConfig = {
      id: 1,
      name: "Seq",
      trajectoryMode: false,
      segments: [],
      blocks: [{ id: "pose-a", kind: "pose", objectId: 8, atMs: 2300, pose: { v1: 100 } }],
    };
    const handleCreatePose = vi.fn();
    const getTimelineObject = (id: number) => ({
      name: `模型 ${id}`, enabledAxes: ["v1"], controlType: "singlePointMove",
    });
    const showPreview = (values: ReadonlyMap<number, { v1: number }>, activeObjectIds: number[]) =>
      mockBuilder({
        sequence,
        selection: null,
        getTimelineObject,
        handleCreatePose,
        posePreview: { targets: targetsAt(2300, [...values.keys()], { 8: "pose-a" }), values, activeObjectIds },
      });

    showPreview(new Map([[8, { v1: 125 }]]), [8]);
    const view = render(<ActionBuilderRightSidebar propertiesOnly />);
    expect(screen.getByRole("heading", { name: "模型 8" })).toBeTruthy();
    expect(screen.getByLabelText("虚轴1").textContent).toContain("125");

    const pending = new Map([[8, { v1: 125 }], [9, { v1: 240 }]]);
    showPreview(pending, [9]);
    view.rerender(<ActionBuilderRightSidebar propertiesOnly />);
    const preview = within(screen.getByRole("region", { name: "新位姿" }));
    expect(preview.queryByText("多选")).toBeNull();
    expect(preview.getByLabelText("虚轴1").textContent).toContain("240");
    // 按一下连先改的那台一起定下来，按钮上按全部写
    fireEvent.click(preview.getByRole("button", { name: "更新 1 个、添加 1 个位姿" }));
    expect(handleCreatePose).toHaveBeenLastCalledWith([8, 9]);

    showPreview(pending, [8]);
    view.rerender(<ActionBuilderRightSidebar propertiesOnly />);
    expect(screen.queryByRole("region", { name: "新位姿" })).toBeNull();
    expect(screen.getByRole("heading", { name: "模型 8" })).toBeTruthy();
    expect(screen.getByLabelText("虚轴1").textContent).toContain("125");
    fireEvent.click(screen.getByRole("button", { name: "更新 1 个、添加 1 个位姿" }));
    expect(handleCreatePose).toHaveBeenLastCalledWith([8, 9]);
  });

  it("选着错峰的位姿时拖手柄，右侧改的就是它们，不看游标在哪", () => {
    mockBuilder({
      sequence: {
        id: 1, name: "Seq", trajectoryMode: false, segments: [],
        blocks: [8, 9].map((objectId, i) => ({ id: String(objectId), kind: "pose", objectId, atMs: 2000 + i * 500, pose: { v1: 100 } })),
      },
      selection: { kind: "multi-block", blockIds: ["8", "9"] },
      getTimelineObject: (id: number) => ({ name: `模型 ${id}`, enabledAxes: ["v1"], liftSign: -1 }),
      posePreview: {
        targets: new Map([[8, { blockId: "8", atMs: 2000 }], [9, { blockId: "9", atMs: 2500 }]]),
        values: new Map([[8, { v1: 90 }], [9, { v1: 90 }]]),
      },
    });
    render(<ActionBuilderRightSidebar propertiesOnly />);
    expect(screen.queryByRole("region", { name: "新位姿" })).toBeNull();
    expect(screen.getByRole("button", { name: "更新 2 个位姿" })).toBeTruthy();
    expect(screen.getAllByLabelText("虚轴1")[0]!.textContent).toContain("90");
  });
});
