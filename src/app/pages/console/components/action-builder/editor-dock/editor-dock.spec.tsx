// @vitest-environment jsdom
import { DisplayDocumentContext } from "@/app/display/display-document";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { editPanelField } from "@/app/panel/panel-keypad";
import { resolvePanelEditorCommand } from "@/app/panel/panel-editor-commands";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import { getViz3DEngine } from "@/app/viz3d";
import type { TimelineEditorProps } from "../timeline/timeline-editor";
import type { ContextType } from "react";
import { singlePointFixture } from "@/app/project/action-sequence/nearest-start.fixture";
import { setupObjectToTimelineObject } from "@/app/project/motion-adapters";
import { createEmptyDocument } from "@/app/project/project-document-empty";
import type { MotorConfig } from "@/app/project/project-document-types";
import { ProjectContext } from "@/app/project/project-provider";
import { createChannelTransitionDraft, createPairTransitionDraft, selectChannelInterval } from "../channel-transition-draft";
import { channelTransitionTimeline, transitionMarkerId } from "../channel-transition-timeline";
import { EditorDock } from "./editor-dock";
import { TransitionFooter } from "./transition-footer";
import { ActionWorkspace } from "../../triple-display/action-workspace";

/** 绑在模型 1 上的电机：绑了才有速度上限可超 */
const boundMotor: MotorConfig = {
  id: 3, productModel: "M", plcId: 1, busNo: 0, axisType: 0, nodeAddress: null,
  controlledObjectId: 1, axisKey: "0", params: { maxAxisVelocity: 500 },
};

const sequence: ActionSequenceConfig = {
  id: 1,
  name: "Seq",
  trajectoryMode: false,
  blocks: [],
  segments: [],
};

const { builderState, capturedEditor, selectionState, replaceSelection, runningActions, toastWarning } =
  vi.hoisted(() => ({
    builderState: { current: {} as Record<string, unknown> },
    capturedEditor: { current: null as TimelineEditorProps | null },
    selectionState: { ids: [] as number[] },
    replaceSelection: vi.fn(),
    runningActions: { ids: new Set<number>() },
    toastWarning: vi.fn(),
  }));

vi.mock("../../../hooks/action-run", () => ({
  useRunningActionIds: () => runningActions.ids,
}));

vi.mock("@/app/project/use-project", () => ({ useProject: () => ({ currentProject: null }) }));
vi.mock("../../../hooks/use-sequence-preview", () => ({ useSequencePreview: () => ({ sequenceId: null }) }));
vi.mock("../content-library/content-library-panel", () => ({ ContentLibraryPanel: () => null }));
vi.mock("../action-builder-right-sidebar", () => ({ ActionBuilderRightSidebar: () => null }));

vi.mock("sonner", () => ({
  toast: { warning: toastWarning, success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("../timeline/timeline-editor", async (importActual) => {
  const { TimelineEditor } = await importActual<typeof import("../timeline/timeline-editor")>();
  return {
    TimelineEditor: (props: TimelineEditorProps) => {
      capturedEditor.current = props;
      if (props.readOnlyRefs) return <TimelineEditor {...props} />;
      return (
        <div data-testid="timeline-editor">
          <button type="button" data-block-id="pose-1">
            位姿 pose-1
          </button>
          <button type="button" data-from-ref="a1" data-to-ref="b1">
            区间 a1
          </button>
        </div>
      );
    },
  };
});

const estimateState = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("../../../hooks/use-single-frame-estimate", () => ({ useSingleFrameEstimate: () => estimateState.current, useReferencePreview: () => null }));

vi.mock("../use-action-builder", () => ({
  useActionBuilder: () => builderState.current,
}));

vi.mock("../../../hooks/use-selection", () => ({
  useSelection: () => ({
    replaceSelection,
    selectedId: null,
    multiSelectedIds: selectionState.ids,
  }),
}));

vi.mock("@/app/project/display-length-unit-provider", () => ({
  useSessionDisplayLengthUnit: () => "mm" as const,
}));

const handleSelectionChange = vi.fn();
const handleObjectsFollow = vi.fn();
const handleResizeDynamicPreset = vi.fn();

const timelineObjects = [
  {
    id: 7,
    name: "模型 7",
    currentPosition: 0,
    unit: "mm",
    axisLabel: "H",
    enabled: true,
    enabledAxes: ["v1", "v2", "v3"],
  },
  {
    id: 8,
    name: "模型 8",
    currentPosition: 0,
    unit: "mm",
    axisLabel: "H",
    enabled: true,
    enabledAxes: ["v1", "v2", "v3"],
  },
];

const mockBuilder = (overrides: Record<string, unknown> = {}) => {
  builderState.current = {
    sequence,
    selection: null,
    selectedObjectIds: [7],
    timelineObjects,
    cursorMs: 500,
    timelinePxPerSecond: 16,
    canPasteBlock: false,
    dockMode: "sequence",
    handleSelectionChange,
    handleObjectsFollow,
    handleCursorChange: vi.fn(),
    handlePlaybackCursorChange: vi.fn(),
    handleResizeDynamicPreset,
    handleBlockDelete: vi.fn(),
    sequences: [sequence],
    draftSequenceIds: new Set<number>(),
    handleRenameSequence: vi.fn(() => null),
    handleDeleteSequence: vi.fn(),
    handleBlockCopy: vi.fn(),
    handleBlockPaste: vi.fn(),
    handleTimelinePxPerSecondChange: vi.fn(),
    handleSave: vi.fn(),
    handleTrajectoryModeChange: vi.fn(),
    handleLoopChange: vi.fn(),
    sequenceIssues: [],
    timelineViewMode: "tracks",
    handleTimelineViewModeChange: vi.fn(),
    curveAxis: "v1",
    handleCurveAxisChange: vi.fn(),
    curveGraph: "position",
    handleCurveGraphChange: vi.fn(),
    ...overrides,
  };
};

// 缩放滑块要用
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

afterEach(() => {
  cleanup();
  capturedEditor.current = null;
});

describe("editor dock sequence editor", () => {
  beforeEach(() => {
    mockBuilder();
  });

  it("opens the motion report from the toolbar and locates the result without changing shared model selection", () => {
    const exactCursor = vi.fn();
    const draft: ActionSequenceConfig = { ...sequence, blocks: [
      { kind: "pose", id: "a", objectId: 7, atMs: 0, pose: { v1: 0 } },
      { kind: "pose", id: "b", objectId: 7, atMs: 6725, pose: { v1: 100 } },
    ] };
    mockBuilder({ sequence: draft, handlePlaybackCursorChange: exactCursor });
    selectionState.ids = [8, 7];
    replaceSelection.mockClear();
    render(<EditorDock />);
    const check = screen.getByRole("button", { name: "整体校验" });
    expect(check.dataset.panelCommand).toBe("Check");
    fireEvent.click(check);
    fireEvent.click(screen.getByRole("button", { name: "6.725" }));
    expect(exactCursor).toHaveBeenCalledWith(6725);
    expect(replaceSelection).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    selectionState.ids = [];
  });

  it("rewires TimelineEditor to authored selection and shared-preset handlers", () => {
    render(<EditorDock />);
    const props = capturedEditor.current;
    expect(props).not.toBeNull();
    expect(props!.sequence).toBe(sequence);
    expect(props!.resolved).toEqual(resolveActionSequence(sequence));
    expect(props!.selection).toBeNull();
    props!.onSelectionChange({ kind: "block", blockId: "pose-1" });
    expect(handleSelectionChange).toHaveBeenCalledWith({ kind: "block", blockId: "pose-1" });
    expect(props!.onDynamicPresetResize).toBe(handleResizeDynamicPreset);
    expect(props!.objects).toBe(timelineObjects);
  });

  it("moves the cursor to selected poses at one time, unless turned off", () => {
    const poses: ActionSequenceConfig = {
      ...sequence,
      blocks: [
        { id: "p1", kind: "pose", objectId: 7, atMs: 2000, pose: { v1: 0 } },
        { id: "p2", kind: "pose", objectId: 8, atMs: 2000, pose: { v1: 0 } },
        { id: "p3", kind: "pose", objectId: 7, atMs: 4000, pose: { v1: 10 } },
      ],
    };
    const handleCursorChange = vi.fn();
    mockBuilder({
      sequence: poses,
      selection: { kind: "multi-block", blockIds: ["p1", "p2"] },
      handleCursorChange,
      poseCursorFollow: true,
    });
    render(<EditorDock />);
    expect(handleCursorChange).toHaveBeenCalledWith(2000);
    cleanup();

    // 一个区间（两头时刻不同）不跳；关掉了也不跳
    handleCursorChange.mockClear();
    mockBuilder({
      sequence: poses,
      selection: { kind: "multi-block", blockIds: ["p1", "p3"] },
      handleCursorChange,
      poseCursorFollow: true,
    });
    render(<EditorDock />);
    cleanup();
    mockBuilder({
      sequence: poses,
      selection: { kind: "block", blockId: "p3" },
      handleCursorChange,
      poseCursorFollow: false,
    });
    render(<EditorDock />);
    expect(handleCursorChange).not.toHaveBeenCalled();
  });

  it("adds poses for the selected objects at the playhead with ＋位姿 or K", () => {
    const handleCreatePose = vi.fn();
    selectionState.ids = [7, 8];
    mockBuilder({ handleCreatePose });
    render(<EditorDock />);
    const record = screen.getByRole("button", { name: "加位姿" });
    expect(record.dataset.panelCommand).toBe("Record");
    fireEvent.click(record);
    fireEvent.keyDown(window, { key: "k" });
    expect(handleCreatePose).toHaveBeenNthCalledWith(1, [7, 8]);
    expect(handleCreatePose).toHaveBeenNthCalledWith(2, [7, 8]);
    // 双击轨道空白处：那一行的物体、双击的时刻
    replaceSelection.mockClear();
    capturedEditor.current!.onCreatePoseAt!([8], 3200);
    expect(replaceSelection).toHaveBeenCalledWith([8]);
    expect(handleCreatePose).toHaveBeenLastCalledWith([8], 3200);
    selectionState.ids = [];
  });

  it("adds the objects being adjusted with ＋位姿 or K", () => {
    const handleCreatePose = vi.fn();
    selectionState.ids = [7];
    mockBuilder({
      handleCreatePose,
      posePreview: { targets: new Map([[8, { blockId: null, atMs: 500 }]]), values: new Map([[8, { v1: 120 }]]) },
    });
    render(<EditorDock />);
    const record = screen.getByRole("button", { name: "加位姿" });
    expect(record.dataset.panelState).toBe("active");
    fireEvent.click(record);
    fireEvent.keyDown(window, { key: "k" });

    expect(handleCreatePose.mock.calls).toEqual([[[8]], [[8]]]);
    selectionState.ids = [];
  });

  it("does not offer an add-action control in the sequence editor header", () => {
    render(<EditorDock />);
    expect(screen.queryByRole("button", { name: /添加动作/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "添加位姿" })).toBeNull();
    expect(screen.queryByLabelText("关闭添加动作")).toBeNull();
  });

  it("does not show a dock-wide banner for angle-protection or motor-overspeed", () => {
    mockBuilder({
      sequenceIssues: [
        {
          severity: "error",
          code: "angle-protection",
          message: "当前高度 0 mm 下虚轴2 允许 [0, 0]°，实际 10°",
        },
        {
          severity: "error",
          code: "motor-overspeed",
          message:
            "在 t = 1.10s 处线速度达到 558.9 mm/s，超过电机限速 500 mm/s。建议将本段时长延长至 9.17s",
        },
        {
          severity: "error",
          code: "motor-overspeed",
          message:
            "在 t = 2.00s 处线速度达到 600 mm/s，超过电机限速 500 mm/s。建议将本段时长延长至 10.00s",
        },
      ],
    });
    render(<EditorDock />);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/等 2 处吊点电机超速/)).toBeNull();
    expect(screen.queryByText(/等 2 处角度保护/)).toBeNull();
  });

  it("keeps SequenceEditor toolbar when an unknown preset cannot resolve", () => {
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
    mockBuilder({ sequence: broken });
    expect(() => render(<EditorDock />)).not.toThrow();
    expect(screen.getByRole("button", { name: "整体校验" }).dataset.panelState).toBe("warning");
    expect(screen.queryByRole("button", { name: /添加动作/ })).toBeNull();
    expect(screen.getByRole("button", { name: "保存" })).not.toBeNull();
    expect(screen.getByText("预设无法解析，可继续编辑块")).not.toBeNull();
    expect(capturedEditor.current).not.toBeNull();
    expect(capturedEditor.current!.sequence).toBe(broken);
    expect(capturedEditor.current!.resolved.totalMs).toBe(0);
    expect(capturedEditor.current!.resolved.initialPoseByObject).toEqual(new Map());
  });

  it("enables 保存 only while the sequence has an unsaved draft", () => {
    const handleSave = vi.fn();
    mockBuilder({ handleSave });
    const { unmount } = render(<EditorDock />);
    expect((screen.getByRole("button", { name: "保存" }) as HTMLButtonElement).disabled).toBe(true);
    unmount();

    mockBuilder({ handleSave, draftSequenceIds: new Set([sequence.id]) });
    render(<EditorDock />);
    const save = screen.getByRole("button", { name: "保存" }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    expect(handleSave).toHaveBeenCalledTimes(1);
  });

  const channelFixture = () => {
    const action = (id: number, v1: number): ActionSequenceConfig => ({
      // 每台两个位姿：只有一个就是单帧，单帧前面没有过渡
      ...sequence, id, name: `动作 ${id}`,
      blocks: [7, 8].flatMap((objectId) => [0, 3000].map((atMs) => ({
        id: `p${id}-${objectId}-${atMs}`, kind: "pose" as const, objectId, atMs, pose: { v1 },
      }))),
    });
    const entries = [action(1, 10), action(2, 20), action(3, 20), action(4, 30)].map((source, index) => ({
      source, reverse: index === 1, entryId: `entry-${index}`,
    }));
    const channel = createChannelTransitionDraft(
      { programId: "show", chapterId: "ch", channelIndex: 2 },
      { entries, chapter: { id: "ch", name: "序章", type: "chapter" }, saved: [] },
      () => ({
        ...timelineObjects[0]!, enabledAxes: ["v1"], maxSpeedByAxis: { v1: 200 },
        minAccelTimeByAxis: { v1: 1 }, defaultSpeedByAxis: { v1: 10 }, defaultAccelByAxis: { v1: 10 },
      }),
    );
    const handlers = {
      handleSelectChannelTransition: vi.fn(), handleTimelinePlayingChange: vi.fn(),
      handlePlaybackCursorChange: vi.fn(), handleSaveChannelTransitions: vi.fn(),
      handleUndoEdit: vi.fn(), handleRedoEdit: vi.fn(), handleBlockCopy: vi.fn(), handleBlockPaste: vi.fn(),
      handleAddMarker: vi.fn(), handleCreatePose: vi.fn(), handleBlockDelete: vi.fn(), handleSave: vi.fn(),
    };
    const show = (index: number, objectId: number) => mockBuilder({
      ...handlers, channelTransitionDraft: selectChannelInterval(channel, index, objectId),
      sequence: channel.intervals[index]!.sequence, canUndoEdit: true, canPasteBlock: true,
      timelineViewMode: "curves", curveUnderlay: true, cursorMs: index === 1 ? 0 : 500,
    });
    show(0, 7);
    return { channel, show, ...handlers };
  };

  it("通道复用动作时间轴，点选跨引用的运动区间按条目和模型切换，游标使用区间局部时间", () => {
    const { channel, handleSelectChannelTransition, handlePlaybackCursorChange, handleSaveChannelTransitions } = channelFixture();
    render(<EditorDock />);
    expect(screen.getByText("序章 · F3")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "引用 动作 2 · 反向" })).toHaveLength(2);
    expect(screen.getByRole("button", { name: "适合窗口" })).toBeTruthy();
    expect(screen.queryByRole("slider", { name: "过渡预览进度" })).toBeNull();
    const props = capturedEditor.current!;
    expect(props.viewMode).toBe("tracks");
    expect(props.curveUnderlay).toBe(false);
    expect(props.cursorMs).toBe(3500);
    expect(props.sequence.blocks.map((block) => block.id)).toEqual(channel.entries.map((item) => item.entryId));
    expect(screen.getAllByRole("button", { name: /^运动区间 7 / })[0]!.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getAllByRole("button", { name: /^运动区间 8 / })[1]!);
    expect(handleSelectChannelTransition).toHaveBeenCalledWith(2, 8);
    expect(replaceSelection).toHaveBeenCalledWith([8]);
    act(() => props.onCursorChange(9000 + channel.intervals[0]!.durationMs + 250));
    expect(handleSelectChannelTransition).toHaveBeenLastCalledWith(2, 7);
    expect(handlePlaybackCursorChange).toHaveBeenLastCalledWith(250);
    const save = screen.getByRole("button", { name: "保存通道过渡" });
    expect(save.classList.contains("text-primary-foreground")).toBe(true);
    fireEvent.click(save);
    expect(handleSaveChannelTransitions).toHaveBeenCalledOnce();
  });

  it("按住同一游标先跨区间再拖回时，属性和局部预览回到原区间", () => {
    const { channel, show, handleSelectChannelTransition, handlePlaybackCursorChange } = channelFixture();
    const { rerender } = render(<EditorDock />);
    const drag = capturedEditor.current!.onCursorChange;
    act(() => drag(9000 + channel.intervals[0]!.durationMs + 250));
    expect(handleSelectChannelTransition).toHaveBeenLastCalledWith(2, 7);
    show(2, 7);
    rerender(<EditorDock />);
    act(() => drag(3600));
    expect(handleSelectChannelTransition).toHaveBeenLastCalledWith(0, 7);
    expect(handlePlaybackCursorChange).toHaveBeenLastCalledWith(600);
  });

  it("过渡可通过工具栏和底部选择零秒的相邻区间，不能播放零时长", () => {
    const { handleSelectChannelTransition, show, handleUndoEdit } = channelFixture();
    const { rerender } = render(<EditorDock />);
    fireEvent.click(screen.getByRole("button", { name: "撤销" }));
    expect(handleUndoEdit).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "下一个过渡" }));
    expect(handleSelectChannelTransition).toHaveBeenCalledWith(1, 7);
    show(1, 7);
    rerender(<EditorDock />);
    const footer = screen.getByRole("group", { name: "通道过渡" });
    expect(footer.textContent).toContain("同位");
    expect(footer.textContent).not.toContain("速度 0");
    expect((screen.getByRole("button", { name: "播放" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.pointerDown(within(footer).getByRole("button", { name: "选择过渡区间" }), { button: 0, ctrlKey: false });
    const options = screen.getAllByRole("menuitemradio");
    expect(options).toHaveLength(3);
    fireEvent.click(options[2]!);
    expect(handleSelectChannelTransition).toHaveBeenLastCalledWith(2, 7);
  });

  it("从工具栏、列表等入口换过渡时缩放到这一段；在时间轴上拖到别的过渡时不缩放", () => {
    const { channel, show } = channelFixture();
    const { rerender } = render(<EditorDock />);
    const { starts } = channelTransitionTimeline(channel.entries, channel.intervals);
    expect(capturedEditor.current!.focusRange).toEqual({
      id: 1, startMs: Math.max(0, starts[0]! - 2000), endMs: starts[0]! + channel.intervals[0]!.durationMs + 2000,
    });
    show(1, 7);
    rerender(<EditorDock />);
    expect(capturedEditor.current!.focusRange).toEqual({ id: 2, startMs: starts[1]! - 2000, endMs: starts[1]! + 2000 });
    // 零时长的过渡选中它在标尺上的标记
    expect(capturedEditor.current!.selection).toEqual({ kind: "markers", markerIds: [transitionMarkerId(1)] });
    expect(capturedEditor.current!.sequence.markers).toEqual([{ id: transitionMarkerId(1), atMs: starts[1], name: "同位" }]);
    act(() => capturedEditor.current!.onCursorChange(starts[2]! + 100));
    show(2, 7);
    rerender(<EditorDock />);
    expect(capturedEditor.current!.focusRange!.id).toBe(2);
  });

  it("改过的区间按工程重新校验，超限时底栏和区间列表都标出待修复", () => {
    const document = createEmptyDocument({ id: "p", name: "节目", author: "" });
    document.setup.controlledObjects = [singlePointFixture()];
    document.setup.motors = [boundMotor];
    const motion = (id: number, start: number, end: number): ActionSequenceConfig => ({
      id, name: `动作 ${id}`, trajectoryMode: true, segments: [],
      blocks: [
        { kind: "pose", id: "a", atMs: 0, objectId: 1, pose: { v1: start } },
        { kind: "pose", id: "b", atMs: 10000, objectId: 1, pose: { v1: end } },
      ],
    });
    document.motion.actionSequences = [motion(1, 300, 100), motion(2, 500, 900)];
    const entries = document.motion.actionSequences.map((source, index) => ({ source, reverse: false, entryId: `e${index}` }));
    const draft = createChannelTransitionDraft(
      { programId: "p", chapterId: "c", channelIndex: 0 },
      { entries, chapter: { id: "c", name: "开场", type: "chapter" }, saved: [] },
      (id) => setupObjectToTimelineObject(document.setup.controlledObjects.find((item) => item.id === id)!, document.setup.motors),
    );
    // 编辑后的区间不再带规划时的问题，过渡压到 0.5 s 会超速
    const tooFast = {
      channelIndex: 0, fromEntryId: "e0", toEntryId: "e1", durationMs: 500,
      profilesByObject: { 1: { v1: { kind: "trapezoid" as const, params: { accelMs: 100, decelMs: 100 } }, v2: { kind: "idle" as const }, v3: { kind: "idle" as const } } },
    };
    const channel = { ...draft, intervals: [{ ...draft.intervals[0]!, config: tooFast, durationMs: 500, issues: [] }] };
    mockBuilder({ channelTransitionDraft: channel, handleSaveChannelTransitions: vi.fn(), handleSelectChannelTransition: vi.fn() });
    const project = { currentProject: { id: "p", document } } as unknown as ContextType<typeof ProjectContext>;
    render(<ProjectContext.Provider value={project}><TransitionFooter /></ProjectContext.Provider>);
    expect(screen.getByRole("alert").textContent).toContain("「单点」的过渡时长或速度超出可用范围");
    expect((screen.getByRole("button", { name: "保存通道过渡" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.pointerDown(screen.getByRole("button", { name: "选择过渡区间" }), { button: 0, ctrlKey: false });
    expect(screen.getByRole("menuitemradio").textContent).toContain("待修复");
  });

  it("有未保存的通道过渡时，离开前可保存、放弃或继续编辑", () => {
    channelFixture();
    const handleResolveTransitionLeave = vi.fn();
    Object.assign(builderState.current, { transitionLeavePending: true, handleResolveTransitionLeave });
    render(<EditorDock />);
    const dialog = screen.getByRole("alertdialog", { name: "通道过渡还没保存" });
    expect(dialog.textContent).toContain("序章 · F3 的过渡修改还没保存");
    expect(within(dialog).getByRole("button", { name: "继续编辑" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "放弃修改" })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "保存并继续" }));
    expect(handleResolveTransitionLeave).toHaveBeenNthCalledWith(1, "save");
  });

  it("通道模式不提供源序列操作，右键和快捷键也不能写入或复制来源", () => {
    const handlers = channelFixture();
    render(<EditorDock />);
    for (const name of ["生成过渡动作", "加位姿", "标记", "删除序列", "保存", "整体校验"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(capturedEditor.current!.onBlocksShift).toBeUndefined();
    expect(capturedEditor.current!.onOpenSequence).toBeUndefined();
    expect(capturedEditor.current!.onDropSequence).toBeUndefined();
    fireEvent.contextMenu(screen.getAllByRole("button", { name: "引用 动作 1" })[0]!);
    expect(screen.queryByRole("menu")).toBeNull();
    for (const key of ["k", "m", "Delete", "c", "v"]) {
      fireEvent.keyDown(window, { key, ctrlKey: key === "c" || key === "v" });
    }
    for (const name of ["handleBlockCopy", "handleBlockPaste", "handleCreatePose", "handleAddMarker", "handleBlockDelete", "handleSave"] as const) {
      expect(handlers[name]).not.toHaveBeenCalled();
    }
  });

  it("双选两条序列复用过渡编辑器：来源只读、只有一段，底栏按生成时的校验标出问题", () => {
    const document = createEmptyDocument({ id: "p", name: "节目", author: "" });
    document.setup.controlledObjects = [singlePointFixture()];
    document.setup.motors = [boundMotor];
    const motion = (id: number, start: number, end: number): ActionSequenceConfig => ({
      id, name: `动作 ${id}`, trajectoryMode: true, segments: [],
      blocks: [
        { kind: "pose", id: "a", atMs: 0, objectId: 1, pose: { v1: start } },
        { kind: "pose", id: "b", atMs: 10000, objectId: 1, pose: { v1: end } },
      ],
    });
    document.motion.actionSequences = [motion(3, 300, 100), motion(1, 500, 900)];
    const objectOf = (id: number) =>
      setupObjectToTimelineObject(document.setup.controlledObjects.find((item) => item.id === id)!, document.setup.motors);
    const draft = createPairTransitionDraft(document.motion.actionSequences[0]!, document.motion.actionSequences[1]!, objectOf);
    const handleGenerateTransition = vi.fn(() => false);
    const handleCancelTransition = vi.fn();
    const handleSaveChannelTransitions = vi.fn();
    const show = (channel: typeof draft) => mockBuilder({
      transitionDraft: channel.pair, channelTransitionDraft: channel, sequence: channel.intervals[0]!.sequence,
      getTimelineObject: objectOf, handleGenerateTransition, handleCancelTransition, handleSaveChannelTransitions,
      handleSelectChannelTransition: vi.fn(), draftSequenceIds: new Set([sequence.id]),
    });
    const project = { currentProject: { id: "p", document } } as unknown as ContextType<typeof ProjectContext>;
    const view = () => <ProjectContext.Provider value={project}><EditorDock /></ProjectContext.Provider>;
    show(draft);
    const { rerender } = render(view());
    expect(screen.getByText("过渡动作")).toBeTruthy();
    for (const name of ["上一个过渡", "下一个过渡", "保存", "删除序列", "加位姿"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(capturedEditor.current!.readOnlyRefs).toBe(true);
    expect(capturedEditor.current!.onDropSequence).toBeUndefined();
    const bar = screen.getByRole("group", { name: "过渡动作" });
    expect(screen.getByTestId("timeline-viewport").compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(bar.textContent).toContain("动作 3到动作 1");
    expect(bar.textContent).toContain("默认");
    expect(within(bar).queryByRole("button", { name: "选择过渡区间" })).toBeNull();
    expect(within(bar).queryByRole("alert")).toBeNull();
    const generate = within(bar).getByRole("button", { name: "生成过渡动作" }) as HTMLButtonElement;
    expect(generate.disabled).toBe(false);
    expect(generate.classList.contains("text-primary-foreground")).toBe(true);
    fireEvent.click(generate);
    expect(handleGenerateTransition).toHaveBeenCalledTimes(1);
    expect(handleSaveChannelTransitions).not.toHaveBeenCalled();
    fireEvent.click(within(bar).getByRole("button", { name: "取消" }));
    expect(handleCancelTransition).toHaveBeenCalledTimes(1);

    // 压到 0.5 s 会超速：按生成时的校验当场标出，不能生成
    const tooFast = {
      channelIndex: 0, fromEntryId: "pair-from", toEntryId: "pair-to", durationMs: 500,
      profilesByObject: { 1: { v1: { kind: "trapezoid" as const, params: { accelMs: 100, decelMs: 100 } }, v2: { kind: "idle" as const }, v3: { kind: "idle" as const } } },
    };
    show({ ...draft, intervals: [{ ...draft.intervals[0]!, config: tooFast, durationMs: 500, issues: [] }] });
    rerender(view());
    const edited = screen.getByRole("group", { name: "过渡动作" });
    expect(within(edited).getByRole("alert").textContent).toContain("超出可用范围");
    expect((within(edited).getByRole("button", { name: "生成过渡动作" }) as HTMLButtonElement).disabled).toBe(true);

    // 还没生成就离开：按双选的说法确认
    const handleResolveTransitionLeave = vi.fn();
    Object.assign(builderState.current, { transitionLeavePending: true, handleResolveTransitionLeave });
    rerender(view());
    const dialog = screen.getByRole("alertdialog", { name: "过渡动作还没生成" });
    expect(dialog.textContent).toContain("「动作 3」到「动作 1」");
    fireEvent.click(within(dialog).getByRole("button", { name: "生成并继续" }));
    expect(handleResolveTransitionLeave).toHaveBeenCalledWith("save");
  });

  it("puts 撤销 / 重做 in the 视图 menu, enabled only when the editor history has steps", () => {
    const handleUndoEdit = vi.fn(() => true);
    const handleRedoEdit = vi.fn(() => true);
    mockBuilder({ handleUndoEdit, handleRedoEdit, canUndoEdit: true, canRedoEdit: false });
    render(<EditorDock />);
    expect(screen.queryByRole("button", { name: "撤销" })).toBeNull();
    fireEvent.pointerDown(screen.getByRole("button", { name: "视图" }), { button: 0, ctrlKey: false });
    const undoItem = screen.getByRole("menuitem", { name: /撤销/ });
    const redoItem = screen.getByRole("menuitem", { name: /重做/ });
    expect(undoItem.getAttribute("aria-disabled")).toBeNull();
    expect(redoItem.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(undoItem);
    expect(handleUndoEdit).toHaveBeenCalledTimes(1);
    expect(handleRedoEdit).not.toHaveBeenCalled();
    // 菜单不关，可以接着撤销
    expect(screen.getByRole("menuitem", { name: /撤销/ })).toBeTruthy();
  });

  it("toggles trajectory mode from the sequence editor header", () => {
    const handleTrajectoryModeChange = vi.fn();
    mockBuilder({ handleTrajectoryModeChange });
    render(<EditorDock />);
    const toggle = screen.getByRole("switch", { name: "强制轨迹" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    expect(handleTrajectoryModeChange).toHaveBeenCalledWith(true);
  });

  it("toggles trajectory mode from forced to non-forced in the sequence editor header", () => {
    const handleTrajectoryModeChange = vi.fn();
    mockBuilder({
      sequence: { ...sequence, trajectoryMode: true },
      handleTrajectoryModeChange,
    });
    render(<EditorDock />);
    const toggle = screen.getByRole("switch", { name: "强制轨迹" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    expect(handleTrajectoryModeChange).toHaveBeenCalledWith(false);
  });

  it("单帧自动标出，没有开关，循环让出位置；视图菜单一直在，加第二个位姿时按钮不会挪位", () => {
    const pose = (id: string, objectId: number, atMs: number) => ({ id, kind: "pose" as const, objectId, atMs, pose: { v1: atMs } });
    const show = (blocks: ActionSequenceConfig["blocks"]) => {
      cleanup();
      mockBuilder({ sequence: { ...sequence, segments: [], blocks }, handleCreatePose: vi.fn(), handleUndoEdit: vi.fn() });
      render(<EditorDock />);
      return {
        badge: screen.queryByText("单帧") !== null,
        loop: screen.queryByRole("switch", { name: "循环" }) !== null,
        before: screen.getAllByRole("button").map((button) => button.getAttribute("aria-label") ?? button.textContent).slice(0, 3),
      };
    };
    const before = ["视图", "加位姿", "标记"];
    expect(show([])).toEqual({ badge: false, loop: true, before });
    expect(show([pose("a", 7, 0), pose("b", 8, 4000)])).toEqual({ badge: true, loop: false, before });
    expect(screen.queryByRole("switch", { name: "单帧" })).toBeNull();
    expect(show([pose("a", 7, 0), pose("b", 8, 4000), pose("c", 7, 5000)])).toEqual({ badge: false, loop: true, before });
  });

  it("单帧的时间轴只到末次出发，不加估算的用时", () => {
    const pose = (id: string, objectId: number, atMs: number) => ({ id, kind: "pose" as const, objectId, atMs, pose: { v1: 100 } });
    estimateState.current = { status: "ready", run: { totalMs: 9000, sequence: { ...sequence, blocks: [] }, departures: [] } };
    mockBuilder({ sequence: { ...sequence, segments: [], blocks: [pose("a", 7, 0), pose("b", 8, 4000)] } });
    render(<EditorDock />);
    expect(capturedEditor.current!.resolved.totalMs).toBe(4000);
    cleanup();
    // 同一时刻出发的排在 0 s，时间轴长度是 0，仍能播放演示
    mockBuilder({ sequence: { ...sequence, segments: [], blocks: [pose("a", 7, 0)] } });
    render(<EditorDock />);
    expect((screen.getByRole("button", { name: "播放" }) as HTMLButtonElement).disabled).toBe(false);
    estimateState.current = null;
  });

  it("先后出发的单帧固定用轨道，曲线用不了；都在同一时刻的照常看曲线", () => {
    const pose = (id: string, objectId: number, atMs: number) => ({ id, kind: "pose" as const, objectId, atMs, pose: { v1: 100 } });
    const view = (blocks: ActionSequenceConfig["blocks"]) => {
      cleanup();
      mockBuilder({ sequence: { ...sequence, segments: [], blocks }, timelineViewMode: "curves" });
      render(<EditorDock />);
      return (capturedEditor.current as unknown as { viewMode: string }).viewMode;
    };
    expect(view([pose("a", 7, 0), pose("b", 8, 0)])).toBe("curves");
    expect(view([pose("a", 7, 0), pose("b", 8, 4000)])).toBe("tracks");
    expect(view([pose("a", 7, 0), pose("b", 8, 4000), pose("c", 7, 5000)])).toBe("curves");
  });

  it("disables 循环 when the sequence path is not closed", () => {
    const handleLoopChange = vi.fn();
    mockBuilder({ handleLoopChange });
    render(<EditorDock />);
    const toggle = screen.getByRole("switch", { name: "循环" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(toggle.getAttribute("data-disabled")).toBe("");
    fireEvent.click(toggle);
    expect(handleLoopChange).not.toHaveBeenCalled();
  });

  it("toggles 循环 on when start and end poses match", () => {
    const handleLoopChange = vi.fn();
    const closed: ActionSequenceConfig = {
      id: 1,
      name: "Closed",
      trajectoryMode: false,
      loop: false,
      blocks: [
        {
          id: "a",
          kind: "pose",
          objectId: 7,
          atMs: 0,
          pose: { v1: 0, v2: 0, v3: 0 },
        },
        {
          id: "b",
          kind: "pose",
          objectId: 7,
          atMs: 1000,
          pose: { v1: 100, v2: 0, v3: 0 },
        },
        {
          id: "c",
          kind: "pose",
          objectId: 7,
          atMs: 2000,
          pose: { v1: 0, v2: 0, v3: 0 },
        },
      ],
      segments: [],
    };
    mockBuilder({ sequence: closed, handleLoopChange });
    render(<EditorDock />);
    const toggle = screen.getByRole("switch", { name: "循环" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(toggle.getAttribute("data-disabled")).toBeNull();
    fireEvent.click(toggle);
    expect(handleLoopChange).toHaveBeenCalledWith(true);
  });

  it("deletes multi-selected timeline blocks on window Delete when the dock is unfocused", () => {
    const handleBlockDelete = vi.fn();
    mockBuilder({
      selection: { kind: "multi-block", blockIds: ["pose-a", "pose-b"] },
      handleBlockDelete,
    });
    render(<EditorDock />);
    fireEvent.keyDown(window, { key: "Delete" });
    expect(handleBlockDelete).toHaveBeenCalledTimes(1);
  });

  it("does not delete timeline blocks while typing in an input", () => {
    const handleBlockDelete = vi.fn();
    mockBuilder({
      selection: { kind: "multi-block", blockIds: ["pose-a", "pose-b"] },
      handleBlockDelete,
    });
    render(
      <>
        <input aria-label="到达时间" />
        <EditorDock />
      </>,
    );
    fireEvent.keyDown(screen.getByLabelText("到达时间"), { key: "Delete" });
    expect(handleBlockDelete).not.toHaveBeenCalled();
  });

  it("does not show the sequence name in the timeline toolbar", () => {
    mockBuilder();
    render(<EditorDock />);
    expect(screen.queryByText(sequence.name)).toBeNull();
    expect(screen.queryByRole("button", { name: "修改序列名" })).toBeNull();
  });

  it("toolbar 删除序列 deletes the current sequence even when blocks are selected", () => {
    const handleDeleteSequence = vi.fn();
    const handleBlockDelete = vi.fn();
    mockBuilder({
      selection: { kind: "multi-block", blockIds: ["pose-a", "pose-b"] },
      handleDeleteSequence,
      handleBlockDelete,
    });
    render(<EditorDock />);
    fireEvent.click(screen.getByRole("button", { name: "删除序列" }));
    expect(handleDeleteSequence).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    expect(handleDeleteSequence).toHaveBeenCalledTimes(1);
    expect(handleBlockDelete).not.toHaveBeenCalled();
  });

  it("asks before deleting and keeps the sequence on cancel", () => {
    const handleDeleteSequence = vi.fn();
    mockBuilder({
      handleDeleteSequence,
      programs: [
        {
          id: "p1",
          name: "节目",
          type: "program",
          children: [{ id: "c1", name: "章节", type: "chapter", children: [{ id: String(sequence.id), name: sequence.name, type: "sequence" }] }],
        },
      ],
    });
    render(<EditorDock />);
    fireEvent.click(screen.getByRole("button", { name: "删除序列" }));
    expect(screen.getByRole("alertdialog")).not.toBeNull();
    expect(screen.getByText(`删除动作序列「${sequence.name}」`)).not.toBeNull();
    expect(screen.getByText("节目中有 1 处用到这条序列，删除后会一并移除。确定删除吗？")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(handleDeleteSequence).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("toasts instead of asking to delete while the sequence's action is running", () => {
    runningActions.ids = new Set([sequence.id]);
    toastWarning.mockClear();
    mockBuilder();
    render(<EditorDock />);
    const deleteButton = screen.getByRole("button", { name: "删除序列" }) as HTMLButtonElement;
    expect(deleteButton.disabled).toBe(false);
    fireEvent.click(deleteButton);
    expect(toastWarning).toHaveBeenCalledWith(`「${sequence.name}」正在运行，停下后再删除`);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    runningActions.ids = new Set();
  });

  it("still asks to delete while another action is running", () => {
    runningActions.ids = new Set([sequence.id + 1]);
    mockBuilder();
    render(<EditorDock />);
    fireEvent.click(screen.getByRole("button", { name: "删除序列" }));
    expect(screen.getByRole("alertdialog")).not.toBeNull();
    runningActions.ids = new Set();
  });

  it("enables 删除序列 without a timeline block selection", () => {
    mockBuilder({ selection: null });
    render(<EditorDock />);
    expect(
      (screen.getByRole("button", { name: "删除序列" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("toggles 循环 off when it is already on", () => {
    const handleLoopChange = vi.fn();
    mockBuilder({
      sequence: {
        id: 1,
        name: "Closed",
        trajectoryMode: false,
        loop: true,
        blocks: [
          {
            id: "a",
            kind: "pose",
            objectId: 7,
            atMs: 0,
            pose: { v1: 40, v2: 0, v3: 0 },
          },
          {
            id: "b",
            kind: "pose",
            objectId: 7,
            atMs: 1000,
            pose: { v1: 40, v2: 0, v3: 0 },
          },
        ],
        segments: [],
      },
      handleLoopChange,
    });
    render(<EditorDock />);
    const toggle = screen.getByRole("switch", { name: "循环" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    expect(handleLoopChange).toHaveBeenCalledWith(false);
  });

  it("disables 播放 and the 视图 menu's 导出视频 when the sequence has no duration", async () => {
    render(<EditorDock />);
    expect((screen.getByRole("button", { name: "播放" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.queryByRole("button", { name: "导出视频" })).toBeNull();
    fireEvent.pointerDown(screen.getByRole("button", { name: "视图" }), { button: 0, ctrlKey: false });
    expect((await screen.findByRole("menuitem", { name: "导出视频" })).getAttribute("aria-disabled")).toBe("true");
  });

  it("keeps the video dialog open after the view menu closes and can retry or cancel capture", async () => {
    const playable: ActionSequenceConfig = { ...sequence, blocks: [{
      kind: "pose", id: "end", objectId: 7, atMs: 2000, pose: { v1: 100 },
    }] };
    mockBuilder({ sequence: playable });
    let signal: AbortSignal | undefined;
    const canvasDocument = vi.spyOn(getViz3DEngine(), "getCanvasDocument").mockReturnValue(document);
    const record = vi.spyOn(getViz3DEngine(), "recordEditorPreview")
      .mockRejectedValueOnce(new Error("导出中断"))
      .mockImplementationOnce((_ms, _frame, abort) => new Promise((_resolve, reject) => {
        signal = abort;
        abort.addEventListener("abort", () => reject(abort.reason), { once: true });
      }));
    try {
      render(<EditorDock />);
      fireEvent.pointerDown(screen.getByRole("button", { name: "视图" }), { button: 0, ctrlKey: false });
      fireEvent.click(await screen.findByRole("menuitem", { name: "导出视频" }));
      expect(await screen.findByText("导出中断")).toBeTruthy();
      expect(screen.queryByRole("menu")).toBeNull();
      expect(screen.getByRole("dialog", { name: "动作序列预览视频" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "重试" }));
      expect(record).toHaveBeenCalledTimes(2);
      fireEvent.click(screen.getByRole("button", { name: "取消生成" }));
      expect(signal?.aborted).toBe(true);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.body.style.pointerEvents).not.toBe("none");
    } finally {
      record.mockRestore();
      canvasDocument.mockRestore();
    }
  });

  it("disables 播放 when the sequence cannot resolve", () => {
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
    mockBuilder({ sequence: broken });
    render(<EditorDock />);
    expect((screen.getByRole("button", { name: "播放" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("pauses editor playback when the collision report locates a contact", () => {
    const playable: ActionSequenceConfig = { ...sequence, blocks: [{
      kind: "pose", id: "end", objectId: 7, atMs: 2000, pose: { v1: 100 },
    }] };
    mockBuilder({ sequence: playable });
    const { rerender } = render(<EditorDock />);
    fireEvent.click(screen.getByRole("button", { name: "播放" }));
    expect(capturedEditor.current?.isPlaying).toBe(true);
    mockBuilder({ sequence: playable, inspectingCollision: true, cursorRevealRequestId: 1 });
    rerender(<EditorDock />);
    expect(capturedEditor.current?.isPlaying).toBe(false);
  });

  it("toggles playback from the toolbar and Space, but not while typing", () => {
    const playable: ActionSequenceConfig = {
      id: 1,
      name: "Seq",
      trajectoryMode: false,
      blocks: [
        {
          id: "a",
          kind: "pose",
          objectId: 7,
          atMs: 0,
          pose: { v1: 0, v2: 0, v3: 0 },
        },
        {
          id: "b",
          kind: "pose",
          objectId: 7,
          atMs: 2000,
          pose: { v1: 100, v2: 0, v3: 0 },
        },
      ],
      segments: [],
    };
    mockBuilder({ sequence: playable });
    render(
      <>
        <input aria-label="到达时间" />
        <EditorDock />
      </>,
    );

    fireEvent.click(screen.getByRole("button", { name: "播放" }));
    expect(screen.getByRole("button", { name: "暂停" })).toBeTruthy();
    expect(capturedEditor.current?.isPlaying).toBe(true);

    fireEvent.keyDown(window, { key: " " });
    expect(screen.getByRole("button", { name: "播放" })).toBeTruthy();
    expect(capturedEditor.current?.isPlaying).toBe(false);

    fireEvent.keyDown(screen.getByLabelText("到达时间"), { key: " " });
    expect(screen.getByRole("button", { name: "播放" })).toBeTruthy();
    expect(capturedEditor.current?.isPlaying).toBe(false);
  });
});

describe("timeline copy / paste", () => {
  const handleBlockCopy = vi.fn();
  const handleBlockPaste = vi.fn();

  beforeEach(() => {
    handleBlockCopy.mockClear();
    handleBlockPaste.mockClear();
    handleSelectionChange.mockClear();
  });

  it("routes panel Copy and Paste to the current block selection and requires a paste target", () => {
    const prepared = { selection: { kind: "block", blockId: "pose-1" }, handleBlockCopy, handleBlockPaste, canPasteBlock: true };
    mockBuilder(prepared);
    const { rerender } = render(<EditorDock />);
    resolvePanelEditorCommand("Copy", document)?.run();
    resolvePanelEditorCommand("Paste", document)?.run();
    expect(handleBlockCopy).toHaveBeenCalledTimes(1);
    expect(handleBlockPaste).toHaveBeenCalledTimes(1);
    mockBuilder({ ...prepared, selection: null, selectedObjectIds: [] });
    rerender(<EditorDock />);
    expect(resolvePanelEditorCommand("Copy", document)).toBeUndefined();
    expect(resolvePanelEditorCommand("Paste", document)).toBeUndefined();
    expect(screen.getByRole("button", { name: "加位姿" }).dataset.panelCommand).toBeUndefined();
  });

  it("deletes only the currently selected blocks or markers with the physical Delete key", () => {
    const handleBlockDelete = vi.fn();
    const handleDeleteMarkers = vi.fn();
    const actions = { handleBlockDelete, handleDeleteMarkers };
    mockBuilder({ ...actions, selection: { kind: "block", blockId: "pose-1" } });
    const { rerender } = render(<EditorDock />);
    resolvePanelEditorCommand("Delete", document)?.run();
    expect(handleBlockDelete).toHaveBeenCalledOnce();
    mockBuilder({ ...actions, selection: { kind: "markers", markerIds: ["m1", "m3"] } });
    rerender(<EditorDock />);
    resolvePanelEditorCommand("Delete", document)?.run();
    expect(handleDeleteMarkers).toHaveBeenCalledWith(["m1", "m3"]);
    expect(handleBlockDelete).toHaveBeenCalledOnce();
    mockBuilder(actions);
    rerender(<EditorDock />);
    expect(resolvePanelEditorCommand("Delete", document)).toBeUndefined();
  });

  it("selects an unselected block on right-click and copies it from the menu", async () => {
    mockBuilder({ handleBlockCopy, handleBlockPaste, canPasteBlock: false });
    render(<EditorDock />);
    fireEvent.contextMenu(screen.getByRole("button", { name: "位姿 pose-1" }));
    expect(handleSelectionChange).toHaveBeenCalledWith({ kind: "block", blockId: "pose-1" });
    await screen.findByRole("menu");
    expect(
      screen.getByRole("menuitem", { name: /粘贴到播放头/ }).getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("copies and pastes the selected blocks from the menu", async () => {
    mockBuilder({
      handleBlockCopy,
      handleBlockPaste,
      canPasteBlock: true,
      selection: { kind: "block", blockId: "pose-1" },
    });
    render(<EditorDock />);
    fireEvent.contextMenu(screen.getByRole("button", { name: "位姿 pose-1" }));
    expect(handleSelectionChange).not.toHaveBeenCalled();
    await screen.findByRole("menu");
    fireEvent.click(screen.getByRole("menuitem", { name: /复制动作块/ }));
    expect(handleBlockCopy).toHaveBeenCalledTimes(1);
    fireEvent.contextMenu(screen.getByTestId("timeline-editor"));
    await screen.findByRole("menu");
    fireEvent.click(screen.getByRole("menuitem", { name: /粘贴到播放头/ }));
    expect(handleBlockPaste).toHaveBeenCalledTimes(1);
  });

  it("disables copy when no block is selected", async () => {
    mockBuilder({ handleBlockCopy, handleBlockPaste, canPasteBlock: true });
    render(<EditorDock />);
    fireEvent.contextMenu(screen.getByTestId("timeline-editor"));
    await screen.findByRole("menu");
    expect(
      screen.getByRole("menuitem", { name: /复制动作块/ }).getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("copies and pastes with Ctrl/⌘+C and V", () => {
    mockBuilder({
      handleBlockCopy,
      handleBlockPaste,
      canPasteBlock: true,
      selection: { kind: "block", blockId: "pose-1" },
    });
    render(<EditorDock />);
    const block = screen.getByRole("button", { name: "位姿 pose-1" });
    fireEvent.keyDown(block, { key: "c", ctrlKey: true });
    fireEvent.keyDown(block, { key: "v", metaKey: true });
    expect(handleBlockCopy).toHaveBeenCalledTimes(1);
    expect(handleBlockPaste).toHaveBeenCalledTimes(1);
  });

  it("handles workspace shortcuts only in its own window and leaves native text editing alone", () => {
    mockBuilder({ handleBlockCopy, handleBlockPaste, canPasteBlock: true,
      selection: { kind: "block", blockId: "pose-1" } });
    const frame = document.body.appendChild(document.createElement("iframe"));
    const doc = frame.contentDocument!;
    const { unmount } = render(
      <DisplayDocumentContext.Provider value={doc}><EditorDock /></DisplayDocumentContext.Provider>,
      { container: doc.body.appendChild(doc.createElement("div")) },
    );
    fireEvent.keyDown(window, { key: "c", ctrlKey: true });
    const input = doc.body.appendChild(doc.createElement("input"));
    expect(fireEvent.keyDown(input, { key: "c", ctrlKey: true })).toBe(true);
    expect(handleBlockCopy).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(doc.body, { key: "c", ctrlKey: true })).toBe(false);
    expect(handleBlockCopy).toHaveBeenCalledTimes(1);
    unmount();
    frame.remove();
  });

  it("leaves keys on a program channel and its portaled note dialog to those controls", () => {
    const handleBlockDelete = vi.fn();
    mockBuilder({
      sequence: { ...sequence, blocks: [
        { id: "pose-1", kind: "pose", objectId: 7, atMs: 1000, pose: { v1: 1 } },
      ] },
      programs: [{ id: "p1", type: "program", name: "演出", children: [
        { id: "c1", type: "chapter", name: "开场", children: [] },
      ] }],
      selection: { kind: "block", blockId: "pose-1" },
      handleBlockDelete, handleBlockPaste,
    });
    const frame = document.body.appendChild(document.createElement("iframe"));
    const doc = frame.contentDocument!;
    const { unmount } = render(
      <DisplayDocumentContext.Provider value={doc}><ActionWorkspace /></DisplayDocumentContext.Provider>,
      { container: doc.body.appendChild(doc.createElement("div")) },
    );
    const workbench = within(doc.body);
    expect(resolvePanelEditorCommand("Copy", document)).toBeUndefined();
    expect(resolvePanelEditorCommand("Copy", doc)).toBeDefined();
    const windowShortcut = vi.fn();
    doc.defaultView!.addEventListener("keydown", windowShortcut);
    const expectProgramKeys = (button: HTMLElement) => {
      button.focus();
      windowShortcut.mockClear();
      expect(fireEvent.keyDown(button, { key: "Delete" })).toBe(true);
      expect(fireEvent.keyDown(button, { key: "v", ctrlKey: true })).toBe(true);
      expect(fireEvent.keyDown(button, { key: " ", code: "Space" })).toBe(true);
      expect(windowShortcut).toHaveBeenCalledTimes(3);
      expect(handleBlockDelete).not.toHaveBeenCalled();
      expect(handleBlockPaste).not.toHaveBeenCalled();
    };
    expectProgramKeys(workbench.getByRole("button", { name: "F1" }));
    expect(resolvePanelEditorCommand("Copy", doc)).toBeUndefined();
    fireEvent.click(workbench.getByRole("button", { name: "编辑通道备注 开场 · F1" }));
    const dialog = workbench.getByRole("dialog", { name: "通道备注 · 开场 · F1" });
    const cancel = within(dialog).getByRole("button", { name: "取消" });
    expectProgramKeys(cancel);
    fireEvent.keyDown(cancel, { key: "Escape" });
    expect(workbench.queryByRole("dialog")).toBeNull();
    fireEvent.keyDown(workbench.getByRole("button", { name: "位姿 pose-1" }), { key: "Delete" });
    expect(handleBlockDelete).toHaveBeenCalledTimes(1);
    doc.defaultView!.removeEventListener("keydown", windowShortcut);
    unmount();
    frame.remove();
  });

  it("handles Ctrl/⌘+C and V on the window when the dock is unfocused", () => {
    mockBuilder({
      handleBlockCopy,
      handleBlockPaste,
      canPasteBlock: false,
      selection: { kind: "block", blockId: "pose-1" },
    });
    render(<EditorDock />);
    expect(fireEvent.keyDown(window, { key: "c", ctrlKey: true })).toBe(false);
    expect(fireEvent.keyDown(document.body, { key: "v", ctrlKey: true })).toBe(false);
    expect(handleBlockCopy).toHaveBeenCalledTimes(1);
    expect(handleBlockPaste).toHaveBeenCalledTimes(1);
  });

  it("leaves Ctrl/⌘+C alone without selected blocks, and keys already handled elsewhere", () => {
    mockBuilder({ handleBlockCopy, handleBlockPaste, canPasteBlock: true });
    render(<EditorDock />);
    expect(fireEvent.keyDown(window, { key: "c", ctrlKey: true })).toBe(true);
    const handled = new KeyboardEvent("keydown", { key: "v", ctrlKey: true, cancelable: true });
    handled.preventDefault();
    window.dispatchEvent(handled);
    expect(handleBlockCopy).not.toHaveBeenCalled();
    expect(handleBlockPaste).not.toHaveBeenCalled();
  });
});

describe("timeline navigation tools", () => {
  const navSequence: ActionSequenceConfig = {
    id: 2,
    name: "Nav",
    trajectoryMode: false,
    blocks: [
      { id: "a", kind: "pose", objectId: 7, atMs: 1000, pose: { v1: 0 } },
      { id: "b", kind: "pose", objectId: 7, atMs: 3000, pose: { v1: 100 } },
      { id: "c", kind: "pose", objectId: 8, atMs: 2000, pose: { v1: 0 } },
      { id: "d", kind: "pose", objectId: 8, atMs: 4000, pose: { v1: 100 } },
    ],
    segments: [],
  };

  afterEach(() => {
    selectionState.ids = [];
  });

  it("jumps between keyframes from the toolbar and with Alt+arrows", () => {
    const handleCursorChange = vi.fn();
    mockBuilder({ sequence: navSequence, cursorMs: 2000, handleCursorChange });
    render(<EditorDock />);
    fireEvent.click(screen.getByRole("button", { name: "下一个关键帧" }));
    expect(handleCursorChange).toHaveBeenLastCalledWith(3000);
    fireEvent.click(screen.getByRole("button", { name: "上一个关键帧" }));
    expect(handleCursorChange).toHaveBeenLastCalledWith(1000);
    fireEvent.keyDown(window, { key: "ArrowRight", altKey: true });
    expect(handleCursorChange).toHaveBeenLastCalledWith(3000);
    // 跳完要求时间轴把指针移回视野
    expect(capturedEditor.current?.revealCursorRequestId).toBe(3);
  });

  it("选着模型时 ⏮ ⏭ 在它的各下之间走：人不变，换时刻", () => {
    selectionState.ids = [8];
    const handleCursorChange = vi.fn();
    mockBuilder({ sequence: navSequence, cursorMs: 1500, handleCursorChange });
    render(<EditorDock />);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "上一个关键帧" }).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "下一个关键帧" }));
    expect(handleCursorChange).toHaveBeenLastCalledWith(2000);
    expect(handleSelectionChange).toHaveBeenLastCalledWith({ kind: "block", blockId: "c" });
    cleanup();
    // 选着某一下就从它往前后走，不看游标
    mockBuilder({ sequence: navSequence, cursorMs: 0, selection: { kind: "block", blockId: "c" }, handleCursorChange });
    render(<EditorDock />);
    fireEvent.keyDown(window, { key: "ArrowRight", altKey: true });
    expect(handleSelectionChange).toHaveBeenLastCalledWith({ kind: "block", blockId: "d" });
    expect(handleCursorChange).toHaveBeenLastCalledWith(4000);
  });

  it("fits the timeline and toggles snapping from the toolbar and keys", () => {
    mockBuilder({ sequence: navSequence });
    render(<EditorDock />);
    expect(capturedEditor.current?.fitRequestId).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "适合窗口" }));
    fireEvent.keyDown(window, { key: "\\", code: "Backslash" });
    expect(capturedEditor.current?.fitRequestId).toBe(2);

    expect(capturedEditor.current?.snapEnabled).toBe(true);
    expect(screen.getByRole("button", { name: "吸附" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.keyDown(window, { key: "s", code: "KeyS" });
    expect(capturedEditor.current?.snapEnabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "吸附" }));
    expect(capturedEditor.current?.snapEnabled).toBe(true);
  });
});

describe("curve view in the dock", () => {
  const liftSequence: ActionSequenceConfig = {
    id: 3,
    name: "Lift",
    trajectoryMode: false,
    blocks: [
      { id: "a", kind: "pose", objectId: 7, atMs: 0, pose: { v1: 0 } },
      { id: "b", kind: "pose", objectId: 7, atMs: 2000, pose: { v1: 100 } },
    ],
    segments: [],
  };

  const openViewMenu = async () => {
    fireEvent.pointerDown(screen.getByRole("button", { name: "视图" }), { button: 0, ctrlKey: false });
    await screen.findByRole("menu");
  };

  it("turns the curves on from the view menu through the session state", async () => {
    const handleTimelineViewModeChange = vi.fn();
    mockBuilder({ sequence: liftSequence, handleTimelineViewModeChange });
    render(<EditorDock />);
    expect(capturedEditor.current?.viewMode).toBe("tracks");
    await openViewMenu();
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "显示曲线" }));
    expect(handleTimelineViewModeChange).toHaveBeenCalledWith("curves");
  });

  it("shows the curves with the value drag wired when the session is in the curve view", async () => {
    const handleDragPoseAxis = vi.fn();
    const handleDragPoseAxisEnd = vi.fn();
    const handleCurveGraphChange = vi.fn();
    mockBuilder({
      sequence: liftSequence,
      timelineViewMode: "curves",
      curveGraph: "velocity",
      handleDragPoseAxis,
      handleDragPoseAxisEnd,
      handleCurveGraphChange,
    });
    render(<EditorDock />);
    expect(capturedEditor.current?.viewMode).toBe("curves");
    expect(capturedEditor.current?.curveAxis).toBe("v1");
    expect(capturedEditor.current?.curveGraph).toBe("velocity");
    expect(capturedEditor.current?.onPoseAxisDrag).toBe(handleDragPoseAxis);
    expect(capturedEditor.current?.onPoseAxisDragEnd).toBe(handleDragPoseAxisEnd);

    await openViewMenu();
    // 序列只动了虚轴 1
    fireEvent.click(screen.getByRole("menuitem", { name: "曲线设置" }));
    expect(screen.getByRole("menuitemradio", { name: /V2/ }).getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByRole("menuitemradio", { name: /V3/ }).getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "位置" }));
    expect(handleCurveGraphChange).toHaveBeenCalledWith("position");
  });

  it("falls back to an axis the shown objects move", async () => {
    mockBuilder({
      timelineViewMode: "curves",
      sequence: {
        ...liftSequence,
        blocks: [
          { id: "a", kind: "pose", objectId: 7, atMs: 0, pose: { v2: 0 } },
          { id: "b", kind: "pose", objectId: 7, atMs: 2000, pose: { v2: 10 } },
        ],
      },
    });
    render(<EditorDock />);
    expect(capturedEditor.current?.curveAxis).toBe("v2");
    await openViewMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "曲线设置" }));
    expect(screen.getByRole("menuitemradio", { name: "V2" }).getAttribute("aria-checked")).toBe("true");
  });
});

describe("explode presets from the timeline menu", () => {
  const withPreset: ActionSequenceConfig = {
    ...sequence,
    blocks: [
      { id: "pose-1", kind: "pose", objectId: 7, atMs: 0, pose: { v1: 0 } },
      {
        id: "flat",
        kind: "static-preset",
        presetId: "static-flat",
        atMs: 2000,
        orderedObjectIds: [7, 8],
        params: { v1: 50 },
      },
    ],
  };

  it("offers 拆解预设 when a preset is selected and explodes only the presets", async () => {
    const handleExplodePresets = vi.fn();
    mockBuilder({
      sequence: withPreset,
      sequences: [withPreset],
      selection: { kind: "multi-block", blockIds: ["pose-1", "flat"] },
      handleExplodePresets,
    });
    render(<EditorDock />);
    fireEvent.contextMenu(screen.getByTestId("timeline-editor"));
    await screen.findByRole("menu");
    fireEvent.click(screen.getByRole("menuitem", { name: "拆解预设" }));
    expect(handleExplodePresets).toHaveBeenCalledWith(["flat"]);
  });

  it("has no explode item without a selected preset", async () => {
    mockBuilder({
      sequence: withPreset,
      sequences: [withPreset],
      selection: { kind: "block", blockId: "pose-1" },
      handleExplodePresets: vi.fn(),
    });
    render(<EditorDock />);
    fireEvent.contextMenu(screen.getByTestId("timeline-editor"));
    await screen.findByRole("menu");
    expect(screen.queryByRole("menuitem", { name: /拆解/ })).toBeNull();
  });
});

describe("segment tools in the right-click menu", () => {
  // 模型 7：0→2 s 走到 200；模型 8：0→4 s 走到 400
  const twoSpans: ActionSequenceConfig = {
    ...sequence,
    blocks: [
      { id: "a1", kind: "pose", objectId: 7, atMs: 0, pose: { v1: 0 } },
      { id: "b1", kind: "pose", objectId: 7, atMs: 2000, pose: { v1: 200 } },
      { id: "a2", kind: "pose", objectId: 8, atMs: 0, pose: { v1: 0 } },
      { id: "b2", kind: "pose", objectId: 8, atMs: 4000, pose: { v1: 400 } },
    ],
  };
  const keys = resolveActionSequence(twoSpans).segments.map((segment) => segment.key);
  const tools = () => ({
    handleRetimeSegmentCurves: vi.fn(() => true),
    handleStaggerSegments: vi.fn(),
    handleScaleTimelineBlocks: vi.fn(() => true),
    handleScaleTimelineBlocksEnd: vi.fn(),
    handleInsertSpeedPoints: vi.fn(() => true),
    getTimelineObject: (id: number) => timelineObjects.find((object) => object.id === id),
  });
  const openMenu = async () => {
    render(<EditorDock />);
    fireEvent.contextMenu(screen.getByTestId("timeline-editor"));
    await screen.findByRole("menu");
  };
  const pressPanelKeys = (...controls: string[]) => {
    for (const control of controls) {
      act(() => { expect(editPanelField(control)).toBe(true); });
    }
  };

  it("unifies the selected segments' duration with a typed value", async () => {
    const handlers = tools();
    mockBuilder({
      sequence: twoSpans,
      sequences: [twoSpans],
      selection: { kind: "multi-block", blockIds: ["a1", "b1", "a2", "b2"], focus: "segments" },
      ...handlers,
    });
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "统一时长…" }));
    const input = (await screen.findByLabelText("每段时长")) as HTMLInputElement;
    // 不一样时先填最长的那段
    expect(input.value).toBe("4");
    const confirm = screen.getByRole<HTMLButtonElement>("button", { name: "确定" });
    pressPanelKeys("Digit0");
    expect(input.value).toBe("0");
    expect(confirm.disabled).toBe(true);
    pressPanelKeys("Decimal", "Digit1", "Enter");
    expect(input.value).toBe("0.1");
    expect(handlers.handleRetimeSegmentCurves).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    const [writes] = handlers.handleRetimeSegmentCurves.mock.calls[0]! as unknown as [Array<{ durationMs: number }>];
    expect(writes.map((write) => write.durationMs)).toEqual([100, 100]);
  });

  it("scales the selection to a typed total or a quick factor", async () => {
    const handlers = tools();
    mockBuilder({
      sequence: twoSpans,
      sequences: [twoSpans],
      selection: { kind: "multi-block", blockIds: ["a1", "b1", "a2", "b2"], focus: "segments" },
      ...handlers,
    });
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "整体缩放…" }));
    const total = (await screen.findByLabelText("总时长")) as HTMLInputElement;
    expect(total.value).toBe("4");
    fireEvent.click(screen.getByRole("button", { name: "×1.25" }));
    expect(total.value).toBe("5");
    fireEvent.click(screen.getByRole("checkbox", { name: "没选中的物体和标记也一起往后挪" }));
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    expect(handlers.handleScaleTimelineBlocks).toHaveBeenCalledWith({
      blockIds: ["a1", "b1", "a2", "b2"],
      durationMs: 5000,
      shiftAll: true,
    });
  });

  it("inserts speed points at the playhead in the selected segments it falls in", async () => {
    const handlers = tools();
    mockBuilder({
      sequence: twoSpans,
      sequences: [twoSpans],
      cursorMs: 3000,
      selection: { kind: "multi-block", blockIds: ["a1", "b1", "a2", "b2"], focus: "segments" },
      ...handlers,
    });
    await openMenu();
    // 游标 3 s 只在 模型 8 那段中间
    fireEvent.click(screen.getByRole("menuitem", { name: "在游标处插入变速点" }));
    expect(handlers.handleInsertSpeedPoints).toHaveBeenCalledWith([keys[1]]);
  });

  it("selects an unselected segment when right-clicking it", async () => {
    const handlers = tools();
    mockBuilder({ sequence: twoSpans, sequences: [twoSpans], ...handlers });
    render(<EditorDock />);
    fireEvent.contextMenu(screen.getByRole("button", { name: "区间 a1" }));
    await screen.findByRole("menu");
    expect(handleSelectionChange).toHaveBeenLastCalledWith({
      kind: "multi-block",
      blockIds: ["a1", "b1"],
      focus: "segments",
    });
  });

  it("passes the live scale drag to the context as one drag", () => {
    const handlers = tools();
    mockBuilder({ sequence: twoSpans, sequences: [twoSpans], ...handlers });
    render(<EditorDock />);
    capturedEditor.current?.onScaleSelection?.(["a1", "b1"], 3000);
    capturedEditor.current?.onScaleSelectionEnd?.();
    expect(handlers.handleScaleTimelineBlocks).toHaveBeenCalledWith({ blockIds: ["a1", "b1"], durationMs: 3000 }, true);
    expect(handlers.handleScaleTimelineBlocksEnd).toHaveBeenCalled();
  });

  it("staggers with a typed gap and has no 汇合", async () => {
    const handlers = tools();
    mockBuilder({
      sequence: twoSpans,
      sequences: [twoSpans],
      selection: { kind: "multi-block", blockIds: ["a1", "b1", "a2", "b2"], focus: "segments" },
      ...handlers,
    });
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "错峰…" }));
    const gap = (await screen.findByLabelText("每台比上一台晚")) as HTMLInputElement;
    expect(gap.value).toBe("1");
    pressPanelKeys("Digit2", "Decimal", "Digit5", "Enter");
    expect(gap.value).toBe("2.5");
    expect(handlers.handleStaggerSegments).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    expect(handlers.handleStaggerSegments).toHaveBeenCalledWith(keys, 2500);

    cleanup();
    await openMenu();
    expect(screen.queryByRole("menuitem", { name: /汇合/ })).toBeNull();
  });

  it("offers none of them without two selected segments", async () => {
    mockBuilder({
      sequence: twoSpans,
      sequences: [twoSpans],
      selection: { kind: "multi-block", blockIds: ["a1", "b1"], focus: "segments" },
      ...tools(),
    });
    await openMenu();
    expect(screen.queryByRole("menuitem", { name: /统一时长|错峰/ })).toBeNull();
  });
});

describe("sequence references in the dock", () => {
  const lifted: ActionSequenceConfig = {
    ...sequence,
    id: 2,
    name: "抬起",
    blocks: [{ id: "s0", kind: "pose", objectId: 7, atMs: 0, pose: { v1: 100 } }],
  };
  const withRef: ActionSequenceConfig = {
    ...sequence,
    blocks: [
      {
        id: "ref",
        kind: "sequence-ref",
        sequenceId: 2,
        atMs: 1000,
        durationMs: 0,
        orderedObjectIds: [7],
        content: { name: "抬起", trajectoryMode: false, blocks: lifted.blocks, segments: [] },
      },
    ],
  };

  it("expands or opens a selected reference from the right-click menu", async () => {
    const handleExplodeSequenceRefs = vi.fn();
    const handleSequenceSelect = vi.fn();
    mockBuilder({
      sequence: withRef,
      sequences: [withRef, lifted],
      selection: { kind: "block", blockId: "ref" },
      handleExplodeSequenceRefs,
      handleSequenceSelect,
    });
    render(<EditorDock />);
    fireEvent.contextMenu(screen.getByTestId("timeline-editor"));
    await screen.findByRole("menu");
    fireEvent.click(screen.getByRole("menuitem", { name: "展开引用（变成普通块）" }));
    expect(handleExplodeSequenceRefs).toHaveBeenCalledWith(["ref"]);

    cleanup();
    render(<EditorDock />);
    fireEvent.contextMenu(screen.getByTestId("timeline-editor"));
    await screen.findByRole("menu");
    fireEvent.click(screen.getByRole("menuitem", { name: "打开「抬起」" }));
    expect(handleSequenceSelect).toHaveBeenCalledWith(2);
  });

  it("passes the library names and a dropped sequence to the timeline", () => {
    const handleInsertSequenceRef = vi.fn(() => true);
    mockBuilder({ sequence: withRef, sequences: [withRef, lifted], handleInsertSequenceRef });
    render(<EditorDock />);
    expect(capturedEditor.current?.sequenceNames?.get(2)).toBe("抬起");
    capturedEditor.current?.onDropSequence?.(2, 3000);
    expect(handleInsertSequenceRef).toHaveBeenCalledWith(2, 3000);
  });
});

describe("timeline markers in the dock", () => {
  const withMarkers: ActionSequenceConfig = {
    ...sequence,
    markers: [
      { id: "m2", atMs: 3000, name: "演员入场" },
      { id: "m1", atMs: 1200, name: "灯光切换" },
    ],
  };

  it("adds a marker at the playhead with M without asking for a name", () => {
    const handleAddMarker = vi.fn(() => "m1");
    mockBuilder({
      sequence: withMarkers,
      sequences: [withMarkers],
      handleAddMarker,
      handleRenameMarker: vi.fn(() => true),
    });
    render(<EditorDock />);
    fireEvent.keyDown(window, { key: "m" });
    expect(handleAddMarker).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("textbox", { name: "标记名称" })).toBeNull();
  });

  it("renames the selected marker with F2 and deletes selected markers with Delete", () => {
    const handleRenameMarker = vi.fn(() => true);
    const handleDeleteMarkers = vi.fn();
    const handleBlockDelete = vi.fn();
    mockBuilder({
      sequence: withMarkers,
      sequences: [withMarkers],
      selection: { kind: "markers", markerIds: ["m2"] },
      handleRenameMarker,
      handleDeleteMarkers,
      handleBlockDelete,
    });
    render(<EditorDock />);
    fireEvent.keyDown(window, { key: "F2" });
    const input = screen.getByRole("textbox", { name: "标记名称" });
    fireEvent.change(input, { target: { value: "开场" } });
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    expect(handleRenameMarker).toHaveBeenCalledWith("m2", "开场");

    fireEvent.keyDown(window, { key: "Delete" });
    expect(handleDeleteMarkers).toHaveBeenCalledWith(["m2"]);
    expect(handleBlockDelete).not.toHaveBeenCalled();
  });

  it("lists markers in the toolbar menu and jumps to the one picked", async () => {
    const handleCursorChange = vi.fn();
    mockBuilder({
      sequence: withMarkers,
      sequences: [withMarkers],
      handleCursorChange,
      handleAddMarker: vi.fn(() => null),
    });
    render(<EditorDock />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "标记" }), { button: 0, ctrlKey: false });
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "添加标记M",
      "灯光切换1.2 s",
      "演员入场3.0 s",
    ]);
    fireEvent.click(screen.getByRole("menuitem", { name: /演员入场/ }));
    expect(handleSelectionChange).toHaveBeenCalledWith({ kind: "markers", markerIds: ["m2"] });
    expect(handleCursorChange).toHaveBeenCalledWith(3000);
  });
});

describe("objects follow a block clicked on the tracks", () => {
  const twoObjects: ActionSequenceConfig = {
    ...sequence,
    blocks: [
      { id: "a", kind: "pose", objectId: 7, atMs: 0, pose: { v1: 0 } },
      { id: "c", kind: "pose", objectId: 8, atMs: 0, pose: { v1: 0 } },
    ],
  };

  afterEach(() => {
    selectionState.ids = [];
    replaceSelection.mockClear();
    handleObjectsFollow.mockClear();
    handleSelectionChange.mockClear();
  });

  it("selects the block's object when it is not selected yet", () => {
    selectionState.ids = [7];
    mockBuilder({ sequence: twoObjects });
    render(<EditorDock />);
    capturedEditor.current?.onSelectionChange({ kind: "block", blockId: "c" }, "replace");
    expect(handleSelectionChange).toHaveBeenCalledWith({ kind: "block", blockId: "c" });
    expect(handleObjectsFollow).toHaveBeenCalledWith([8]);
    expect(replaceSelection).toHaveBeenCalledWith([8]);
  });

  it("leaves the objects alone for an already selected object or a curve-view pick", () => {
    selectionState.ids = [7, 8];
    mockBuilder({ sequence: twoObjects });
    render(<EditorDock />);
    capturedEditor.current?.onSelectionChange({ kind: "block", blockId: "c" }, "replace");
    selectionState.ids = [7];
    capturedEditor.current?.onSelectionChange({ kind: "block", blockId: "c" });
    expect(handleSelectionChange).toHaveBeenCalledTimes(2);
    expect(replaceSelection).not.toHaveBeenCalled();
    expect(handleObjectsFollow).not.toHaveBeenCalled();
  });
});
