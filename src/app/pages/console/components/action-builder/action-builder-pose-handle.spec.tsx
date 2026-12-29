// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { ProjectProvider } from "@/app/project/project-provider";
import {
  installMemoryProjectAPI,
  uninstallMemoryProjectAPI,
} from "@/app/project/install-memory-project-api";
import type { PoseBlock, TimelineBlock } from "@/app/project/action-sequence/types";
import { GZ_2025_RECORD } from "@/app/project/test-fixtures";
import { useProject } from "@/app/project/use-project";
import { ProgramProvider } from "@/app/pages/console/hooks/use-program";
import { ProjectStoreProvider } from "@/app/pages/console/hooks/use-project-store";
import type { ActionBuilderContextValue } from "./action-builder-context-types";
import { ActionBuilderProvider } from "./action-builder-context";
import { useActionBuilder } from "./use-action-builder";

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const stubCsocketOpenProject = () => {
  const ok = async () => ({ ok: true as const, data: { success: true as const } });
  window.csocketApi = {
    openProject: ok,
    addModelWithDefaultValues: ok,
    modifyModelType: ok,
    configureModelParamModel: ok,
    deleteModelPlc: ok,
  } as unknown as Window["csocketApi"];
};

const handles: { current: { builder: ActionBuilderContextValue; project: ReturnType<typeof useProject> } | null } = {
  current: null,
};

const Harness = () => {
  handles.current = { builder: useActionBuilder(), project: useProject() };
  return null;
};

const renderHarness = () =>
  render(
    <ProjectProvider>
      <ProjectStoreProvider>
        <ProgramProvider>
          <ActionBuilderProvider>
            <Harness />
          </ActionBuilderProvider>
        </ProgramProvider>
      </ProjectStoreProvider>
    </ProjectProvider>,
  );

const builder = () => handles.current!.builder;

const openWithSequence = async () => {
  await waitFor(() => expect(handles.current?.project.loading).toBe(false));
  await act(async () => {
    await handles.current!.project.openProject(GZ_2025_RECORD.folderName);
  });
  await waitFor(() => expect(handles.current?.project.currentProject?.document).toBeTruthy());
  act(() => builder().handleCreateSequence([]));
};

const pose = (id: string, objectId: number, atMs: number, v1 = 0): TimelineBlock => ({
  id,
  kind: "pose",
  objectId,
  atMs,
  pose: { v1, v2: 0, v3: 0 },
});

const insert = (block: TimelineBlock) => act(() => void builder().handleInsertTimelineBlock(block));

const posesOf = (objectId: number) =>
  builder()
    .sequence!.blocks.filter((block): block is PoseBlock => block.kind === "pose" && block.objectId === objectId)
    .map((block) => ({ atMs: block.atMs, v1: block.pose.v1 }));

const undoCount = () => {
  let count = 0;
  while (builder().canUndoEdit) {
    act(() => void builder().handleUndoEdit());
    count += 1;
  }
  return count;
};

describe("3D pose handles in the action editor", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    installMemoryProjectAPI();
    stubCsocketOpenProject();
  });

  afterEach(() => {
    cleanup();
    uninstallMemoryProjectAPI();
    Reflect.deleteProperty(window, "csocketApi");
    handles.current = null;
  });

  it("keeps the drag and relative adjustments temporary until the common add-pose command", async () => {
    renderHarness();
    await openWithSequence();
    insert(pose("a", 7, 1000, 100));
    act(() => builder().handleCursorChange(3000));
    const before = builder().sequence;
    act(() => {
      const current = builder();
      expect(current.handlePosePreviewDragStart(new Map([[7, { v1: 100 }]]))).toBe(true);
      current.handlePosePreviewDrag([{ objectId: 7, values: { v1: 120 } }]);
      current.handlePosePreviewDragEnd(true);
    });
    act(() => {
      builder().handlePreviewPoseAxisWrite({ mode: "abs", axis: "v1", value: 130 });
      builder().handlePreviewPoseAxisWrite({ mode: "rel", axis: "v1", value: 5 });
    });
    expect(builder().posePreview?.targets.get(7)).toEqual({ blockId: null, atMs: 3000 });
    expect(builder().posePreview?.values.get(7)).toEqual({ v1: 135 });
    expect(builder().sequence).toBe(before);
    act(() => builder().handleCreatePose([]));
    expect(posesOf(7)).toEqual([{ atMs: 1000, v1: 100 }, { atMs: 3000, v1: 135 }]);
    expect(builder().posePreview).toBeNull();
    act(() => void builder().handleUndoEdit());
    expect(posesOf(7)).toEqual([{ atMs: 1000, v1: 100 }]);
  });

  it("updates the existing pose without setting an untouched pass-through axis", async () => {
    renderHarness();
    await openWithSequence();
    insert({ id: "a", kind: "pose", atMs: 1000, objectId: 7, pose: { v1: 100 } });
    act(() => builder().handleCursorChange(1000));
    act(() => void builder().handlePosePreviewDragStart(new Map([[7, { v1: 100, v2: 4, v3: 6 }]])));
    act(() => builder().handlePosePreviewDrag([{ objectId: 7, values: { v1: 140 } }]));
    act(() => builder().handlePosePreviewDragEnd(true));
    expect(builder().sequence?.blocks[0]).toMatchObject({ id: "a", pose: { v1: 100 } });
    act(() => builder().handleCreatePose([7]));
    expect(builder().sequence?.blocks).toHaveLength(1);
    const block = builder().sequence?.blocks[0] as PoseBlock;
    expect(block.id).toBe("a");
    expect(block.pose).toEqual({ v1: 140 });
  });

  it("keeps trials for separately selected models and saves them together in a single undo step", async () => {
    renderHarness();
    await openWithSequence();
    insert(pose("a", 7, 1000, 100));
    insert(pose("b", 8, 1000, 200));
    act(() => builder().handleCursorChange(3000));
    const before = builder().sequence;

    act(() => builder().handleObjectsSelect([7]));
    act(() => {
      const current = builder();
      expect(current.handlePosePreviewDragStart(new Map([[7, { v1: 100 }]]))).toBe(true);
      current.handlePosePreviewDrag([{ objectId: 7, values: { v1: 120 } }]);
      current.handlePosePreviewDragEnd(true);
    });
    act(() => builder().handlePreviewPoseAxisWrite({ mode: "abs", axis: "v1", value: 130 }));
    expect(builder().posePreview?.values.get(7)).toEqual({ v1: 130 });

    act(() => builder().handleObjectsSelect([8]));
    act(() => {
      const current = builder();
      expect(current.handlePosePreviewDragStart(new Map([[8, { v1: 200 }]]))).toBe(true);
      current.handlePosePreviewDrag([{ objectId: 8, values: { v1: 220 } }]);
      current.handlePosePreviewDragEnd(true);
    });
    expect(Array.from(builder().posePreview?.activeObjectIds ?? [])).toEqual([8]);
    act(() => builder().handlePreviewPoseAxisWrite({ mode: "rel", axis: "v1", value: 5 }));
    expect(builder().posePreview?.values).toEqual(new Map([[7, { v1: 130 }], [8, { v1: 225 }]]));
    expect(builder().sequence).toBe(before);

    act(() => builder().handleCreatePose([8]));
    expect(posesOf(7)).toEqual([{ atMs: 1000, v1: 100 }, { atMs: 3000, v1: 130 }]);
    expect(posesOf(8)).toEqual([{ atMs: 1000, v1: 200 }, { atMs: 3000, v1: 225 }]);
    expect(builder().posePreview).toBeNull();
    act(() => void builder().handleUndoEdit());
    expect(posesOf(7)).toEqual([{ atMs: 1000, v1: 100 }]);
    expect(posesOf(8)).toEqual([{ atMs: 1000, v1: 200 }]);
  });

  it("restores the preceding model's trial after cancelling a second model's drag", async () => {
    renderHarness();
    await openWithSequence();
    insert(pose("a", 7, 1000, 100));
    insert(pose("b", 8, 1000, 200));
    act(() => builder().handleCursorChange(1000));

    act(() => builder().handleObjectsSelect([7]));
    act(() => {
      const current = builder();
      expect(current.handlePosePreviewDragStart(new Map([[7, { v1: 100 }]]))).toBe(true);
      current.handlePosePreviewDrag([{ objectId: 7, values: { v1: 130 } }]);
      current.handlePosePreviewDragEnd(true);
    });
    const previousTrial = builder().posePreview;
    expect(previousTrial?.values.get(7)).toEqual({ v1: 130 });

    act(() => builder().handleObjectsSelect([8]));
    act(() => void builder().handlePosePreviewDragStart(new Map([[8, { v1: 200 }]])));
    act(() => builder().handlePosePreviewDrag([{ objectId: 8, values: { v1: 240 } }]));
    expect(builder().posePreview?.values).toEqual(new Map([[7, { v1: 130 }], [8, { v1: 240 }]]));
    act(() => builder().handlePosePreviewDragEnd(false));
    expect(builder().posePreview).toBe(previousTrial);
  });

  it("drops the preview when the playhead changes and keeps the previous selection", async () => {
    renderHarness();
    await openWithSequence();
    insert(pose("a", 7, 1000, 100));
    act(() => builder().handleSelectionChange({ kind: "block", blockId: "a" }));
    act(() => void builder().handlePosePreviewDragStart(new Map([[7, { v1: 100 }]])));
    act(() => builder().handlePosePreviewDrag([{ objectId: 7, values: { v1: 140 } }]));
    act(() => builder().handleCursorChange(2000));
    expect(builder().posePreview).toBeNull();
    expect(builder().selection).toEqual({ kind: "block", blockId: "a" });
    act(() => builder().handlePosePreviewDragEnd(false));
    act(() => builder().handleCursorChange(1000));
    expect(builder().posePreview).toBeNull();
    expect(posesOf(7)).toEqual([{ atMs: 1000, v1: 100 }]);
  });

  it("warns on a preset-owned frame and leaves its trial values available", async () => {
    renderHarness();
    await openWithSequence();
    insert({
      id: "preset", kind: "static-preset", atMs: 1000,
      presetId: "static-flat", orderedObjectIds: [7, 8], params: { v1: 100 },
    });
    act(() => builder().handleCursorChange(1000));
    const before = builder().sequence;
    expect(before?.blocks[0]?.kind).toBe("static-preset");
    act(() => void builder().handlePosePreviewDragStart(new Map([[7, { v1: 100 }]])));
    act(() => builder().handlePosePreviewDrag([{ objectId: 7, values: { v1: 140 } }]));
    act(() => builder().handlePosePreviewDragEnd(true));
    act(() => builder().handleCreatePose([7]));
    expect(toast.warning).toHaveBeenCalledWith(expect.stringContaining("先拆开预设"));
    expect(builder().posePreview?.values.get(7)).toEqual({ v1: 140 });
    expect(builder().sequence).toBe(before);
  });

  it("adds the missing pose through the direct-write route used by live editing", async () => {
    renderHarness();
    await openWithSequence();
    insert(pose("a", 7, 1000));
    act(() => builder().handleCursorChange(3000));
    const range = builder().getTimelineObject(7)?.rangeByAxis?.v1;
    const expected = Math.min(range?.max ?? Infinity, Math.max(range?.min ?? -Infinity, 250));

    act(() => void expect(builder().handlePoseHandleDragStart([{ objectId: 7, blockId: null, atMs: 3000 }])).toBe(true));
    act(() => builder().handlePoseHandleDrag([{ objectId: 7, values: { v1: 120 } }]));
    act(() => builder().handlePoseHandleDrag([{ objectId: 7, values: { v1: 250 } }]));
    act(() => builder().handlePoseHandleDragEnd(true));

    expect(posesOf(7)).toEqual([
      { atMs: 1000, v1: 0 },
      { atMs: 3000, v1: expected },
    ]);
    const added = builder().sequence!.blocks.find((block) => block.kind === "pose" && block.atMs === 3000)!;
    expect(builder().selection).toEqual({ kind: "block", blockId: added.id });

    act(() => void builder().handleUndoEdit());
    expect(posesOf(7)).toEqual([{ atMs: 1000, v1: 0 }]);
  });

  it("writes a whole formation (start, values, end at once) as one undo step", async () => {
    renderHarness();
    await openWithSequence();
    insert(pose("a", 7, 1000));
    insert(pose("b", 8, 1000));
    act(() => builder().handleCursorChange(3000));
    const clampFor = (objectId: number, value: number) => {
      const range = builder().getTimelineObject(objectId)?.rangeByAxis?.v1;
      return Math.min(range?.max ?? Infinity, Math.max(range?.min ?? -Infinity, value));
    };
    // 右键队形：引擎算好值后一次写完（同 Viz3DPoseHandleSync 收到 poseFormation）
    act(() => {
      const current = builder();
      expect(
        current.handlePoseHandleDragStart([
          { objectId: 7, blockId: null, atMs: 3000 },
          { objectId: 8, blockId: null, atMs: 3000 },
        ]),
      ).toBe(true);
      current.handlePoseHandleDrag([
        { objectId: 7, values: { v1: 300 } },
        { objectId: 8, values: { v1: 100 } },
      ]);
      current.handlePoseHandleDragEnd(true);
    });
    expect(posesOf(7)).toEqual([
      { atMs: 1000, v1: 0 },
      { atMs: 3000, v1: clampFor(7, 300) },
    ]);
    expect(posesOf(8)).toEqual([
      { atMs: 1000, v1: 0 },
      { atMs: 3000, v1: clampFor(8, 100) },
    ]);
    act(() => void builder().handleUndoEdit());
    expect(posesOf(7)).toEqual([{ atMs: 1000, v1: 0 }]);
    expect(posesOf(8)).toEqual([{ atMs: 1000, v1: 0 }]);
  });

  it("asks the timeline to show the cursor when it jumps from the 3D view", async () => {
    renderHarness();
    await openWithSequence();
    insert(pose("a", 7, 5000));
    const before = builder().cursorRevealRequestId;
    act(() => builder().handleCursorChange(2000));
    expect(builder().cursorRevealRequestId).toBe(before);
    act(() => builder().handleCursorChange(4000, { reveal: true }));
    expect(builder().cursorMs).toBe(4000);
    expect(builder().cursorRevealRequestId).toBe(before + 1);
    act(() => builder().handleViewportObjectDoubleClick(7));
    expect(builder().cursorMs).toBe(5000);
    expect(builder().cursorRevealRequestId).toBe(before + 2);
  });

  it("cancelling puts the sequence back without an undo step", async () => {
    renderHarness();
    await openWithSequence();
    insert(pose("a", 7, 1000));
    act(() => builder().handleCursorChange(3000));
    act(() => void builder().handlePoseHandleDragStart([{ objectId: 7, blockId: null, atMs: 3000 }]));
    act(() => builder().handlePoseHandleDrag([{ objectId: 7, values: { v1: 80 } }]));
    act(() => builder().handlePoseHandleDragEnd(false));
    expect(posesOf(7)).toEqual([{ atMs: 1000, v1: 0 }]);
    // 新建序列、插入
    expect(undoCount()).toBe(2);
  });

  it("edits the existing pose and moves several objects in one step", async () => {
    renderHarness();
    await openWithSequence();
    insert(pose("a", 7, 1000));
    insert(pose("b", 8, 1000));
    act(() => builder().handleCursorChange(1000));
    act(
      () =>
        void builder().handlePoseHandleDragStart([
          { objectId: 7, blockId: "a", atMs: 1000 },
          { objectId: 8, blockId: "b", atMs: 1000 },
        ]),
    );
    act(() =>
      builder().handlePoseHandleDrag([
        { objectId: 7, values: { v1: 30 } },
        { objectId: 8, values: { v1: 40 } },
      ]),
    );
    act(() => builder().handlePoseHandleDragEnd(true));
    expect([posesOf(7), posesOf(8)]).toEqual([[{ atMs: 1000, v1: 30 }], [{ atMs: 1000, v1: 40 }]]);
    expect(builder().selection).toEqual({ kind: "multi-block", blockIds: ["a", "b"] });
    expect(undoCount()).toBe(4);
  });

  it("对齐到其中一台时那台自己不动，选着的一批不少一台", async () => {
    renderHarness();
    await openWithSequence();
    insert(pose("a1", 1, 1000, 100));
    insert(pose("a2", 2, 1500, 200));
    insert(pose("a3", 3, 2000, 300));
    const ids = builder().sequence!.blocks.map((block) => block.id);
    act(() => builder().handleSelectionChange({ kind: "multi-block", blockIds: ids }));

    act(() => {
      builder().handlePoseHandleDragStart([
        { objectId: 2, blockId: ids[1]!, atMs: 1500 },
        { objectId: 3, blockId: ids[2]!, atMs: 2000 },
      ]);
      builder().handlePoseHandleDrag([
        { objectId: 2, values: { v1: 100 } },
        { objectId: 3, values: { v1: 100 } },
      ]);
      builder().handlePoseHandleDragEnd(true);
    });

    expect(builder().sequence!.blocks.map((block) => (block as PoseBlock).pose.v1)).toEqual([100, 100, 100]);
    expect(builder().selection).toEqual({ kind: "multi-block", blockIds: ids });
  });

  it("clicking an object in 3D selects its pose at the cursor and keeps it when the selection syncs back", async () => {
    renderHarness();
    await openWithSequence();
    insert(pose("a", 7, 1000));
    act(() => builder().handleCursorChange(1000));
    act(() => builder().handleViewportObjectsPick([7], true));
    expect(builder().selection).toEqual({ kind: "block", blockId: "a" });
    expect(builder().selectedObjectIds).toEqual([7]);
    act(() => builder().handleObjectsSelect([7]));
    expect(builder().selection).toEqual({ kind: "block", blockId: "a" });

    // 游标不在它的位姿上：只选物体（全局选中同步回来时清掉位姿）
    act(() => builder().handleCursorChange(1500));
    act(() => builder().handleViewportObjectsPick([7, 8], true));
    act(() => builder().handleObjectsSelect([8, 7]));
    expect(builder().selection).toBeNull();
    expect(builder().selectedObjectIds).toEqual([8, 7]);
  });

  it("double-clicking an object jumps to its nearest pose", async () => {
    renderHarness();
    await openWithSequence();
    insert(pose("a", 7, 1000));
    insert(pose("b", 7, 4000));
    act(() => builder().handleCursorChange(3000));
    act(() => builder().handleViewportObjectDoubleClick(7));
    expect(builder().cursorMs).toBe(4000);
    expect(builder().selection).toEqual({ kind: "block", blockId: "b" });
  });
});
