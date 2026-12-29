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
import { actionClipboard } from "./action-clipboard";
import { moveBlocks, type BatchResult } from "./batch-ops";
import { usePoseEditStore, type PoseEditState, type PoseEditStore } from "./pose-edit-store";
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

type Handles = {
  builder: ActionBuilderContextValue;
  project: ReturnType<typeof useProject>;
  store: PoseEditStore;
};
const handles: { current: Handles | null } = { current: null };

const Harness = () => {
  handles.current = { builder: useActionBuilder(), project: useProject(), store: usePoseEditStore() };
  return null;
};

const builder = () => handles.current!.builder;
const poseEdit = (): PoseEditState => handles.current!.store.get();

const openWithSequence = async () => {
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

const insert = (...blocks: TimelineBlock[]) =>
  act(() => blocks.forEach((block) => void builder().handleInsertTimelineBlock(block)));

const posesOf = (objectId: number) =>
  builder()
    .sequence!.blocks.filter((block): block is PoseBlock => block.kind === "pose" && block.objectId === objectId)
    .map((block) => [block.id, block.atMs, block.pose.v1]);

const selectedIds = () => {
  const { selection } = builder();
  if (selection?.kind === "block") return [selection.blockId];
  return selection?.kind === "multi-block" ? selection.blockIds : [];
};

const raise = (ids: readonly string[], by: number) => (current: { blocks: TimelineBlock[] }): BatchResult => ({
  ok: true,
  clamped: [],
  sequence: {
    ...builder().sequence!,
    blocks: current.blocks.map((block) =>
      block.kind === "pose" && ids.includes(block.id) ? { ...block, pose: { ...block.pose, v1: (block.pose.v1 ?? 0) + by } } : block,
    ),
  },
});

describe("一批位姿一起改", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    actionClipboard.clear();
    installMemoryProjectAPI();
    stubCsocketOpenProject();
  });

  afterEach(() => {
    cleanup();
    uninstallMemoryProjectAPI();
    Reflect.deleteProperty(window, "csocketApi");
    actionClipboard.clear();
    handles.current = null;
  });

  describe("换人不换时刻", () => {
    const twoRounds = async () => {
      await openWithSequence();
      insert(pose("a1", 7, 1000), pose("a2", 7, 8000), pose("b1", 8, 1000), pose("b2", 8, 8600));
    };

    it("选着 7 的第二下，换到 8 还是第二下，哪怕它晚一点到；游标不在位姿上也认得", async () => {
      await twoRounds();
      act(() => builder().handleSelectionChange({ kind: "block", blockId: "a2" }));
      act(() => builder().handleCursorChange(8000));
      act(() => builder().handleObjectsSelect([8]));
      expect(selectedIds()).toEqual(["b2"]);
      act(() => builder().handleObjectsSelect([7, 8]));
      expect(selectedIds().sort()).toEqual(["a2", "b2"]);
    });

    it("3D 里换人也一样；清空选择后按游标", async () => {
      await twoRounds();
      act(() => builder().handleSelectionChange({ kind: "block", blockId: "a1" }));
      act(() => builder().handleCursorChange(1000));
      act(() => builder().handleViewportObjectsPick([8], true));
      expect(selectedIds()).toEqual(["b1"]);
      act(() => builder().handleObjectsSelect([]));
      expect(builder().selection).toBeNull();
      act(() => builder().handleCursorChange(8600));
      act(() => builder().handleObjectsSelect([7]));
      expect(selectedIds()).toEqual(["a2"]);
    });

    it("游标挪到两下中间再换人，只选模型，不把人拉回去", async () => {
      await twoRounds();
      act(() => builder().handleSelectionChange({ kind: "block", blockId: "a1" }));
      act(() => builder().handleCursorChange(4000));
      act(() => builder().handleObjectsSelect([8]));
      expect(builder().selection).toBeNull();
      expect(builder().selectedObjectIds).toEqual([8]);
    });
  });

  describe("批量修改", () => {
    it("改一次是一步撤销；没改成时说明原因，序列不动", async () => {
      await openWithSequence();
      insert(pose("a", 7, 1000, 100), pose("b", 8, 1000, 200));
      let result: BatchResult | null = null;
      act(() => { result = builder().handleBatchEdit(raise(["a", "b"], 50)); });
      expect(result).toMatchObject({ ok: true });
      expect([posesOf(7), posesOf(8)]).toEqual([[["a", 1000, 150]], [["b", 1000, 250]]]);
      act(() => void builder().handleUndoEdit());
      expect([posesOf(7), posesOf(8)]).toEqual([[["a", 1000, 100]], [["b", 1000, 200]]]);

      const before = builder().sequence;
      act(() => { result = builder().handleBatchEdit(() => ({ ok: false, reason: "crosses-neighbor" })); });
      expect(result).toEqual({ ok: false, reason: "crosses-neighbor" });
      expect(builder().sequence).toBe(before);
    });

    it("拖动中一直从开始那一刻算，松手记一步；拖回原位不留步", async () => {
      await openWithSequence();
      insert(pose("a", 7, 1000, 100));
      const steps = () => {
        let count = 0;
        while (builder().canUndoEdit) {
          act(() => void builder().handleUndoEdit());
          count += 1;
        }
        return count;
      };
      act(() => void builder().handleBatchEdit(raise(["a"], 10), { live: true }));
      act(() => void builder().handleBatchEdit(raise(["a"], 25), { live: true }));
      act(() => void builder().handleBatchEdit(raise(["a"], 40), { live: true }));
      act(() => builder().handleBatchEditEnd());
      expect(posesOf(7)).toEqual([["a", 1000, 140]]);
      act(() => void builder().handleUndoEdit());
      expect(posesOf(7)).toEqual([["a", 1000, 100]]);
      act(() => void builder().handleRedoEdit());
      act(() => void builder().handleBatchEdit(raise(["a"], 10), { live: true }));
      act(() => void builder().handleBatchEdit((current) => moveBlocks(current, ["a"], 0), { live: true }));
      act(() => builder().handleBatchEditEnd());
      expect(posesOf(7)).toEqual([["a", 1000, 140]]);
      // 建序列、放位姿、第一次拖
      expect(steps()).toBe(3);
    });

    it("有没保存的修改时能拿到已保存的那版", async () => {
      await openWithSequence();
      expect(builder().savedSequence).toBeNull();
      insert(pose("a", 7, 1000, 100));
      expect(builder().savedSequence).toMatchObject({ id: builder().sequence!.id, blocks: [] });
      act(() => void builder().handleSave());
      expect(builder().savedSequence).toBeNull();
      act(() => void builder().handleBatchEdit(raise(["a"], 5)));
      expect((builder().savedSequence!.blocks[0] as PoseBlock).pose.v1).toBe(100);
    });
  });

  it("选着的位姿错峰时，手柄调完写回各自那一个，不在游标处多出位姿", async () => {
    await openWithSequence();
    insert(pose("a", 7, 1000, 100), pose("b", 8, 1600, 200));
    act(() => builder().handleSelectionChange({ kind: "multi-block", blockIds: ["a", "b"] }));
    act(() => builder().handleObjectsFollow([7, 8]));
    act(() => builder().handleCursorChange(1000));
    act(() => void builder().handlePosePreviewDragStart(new Map([[7, { v1: 100 }], [8, { v1: 180 }]])));
    act(() => builder().handlePosePreviewDrag([{ objectId: 7, values: { v1: 90 } }, { objectId: 8, values: { v1: 170 } }]));
    act(() => builder().handlePosePreviewDragEnd(true));
    act(() => builder().handleCreatePose([]));
    expect([posesOf(7), posesOf(8)]).toEqual([[["a", 1000, 90]], [["b", 1600, 170]]]);
    expect(builder().posePreview).toBeNull();
    act(() => void builder().handleUndoEdit());
    expect([posesOf(7), posesOf(8)]).toEqual([[["a", 1000, 100]], [["b", 1600, 200]]]);
  });

  describe("粘贴", () => {
    const copied = async () => {
      await openWithSequence();
      insert(pose("a1", 7, 1000, 111), pose("a2", 7, 8000, 20), pose("b1", 8, 1000, 222), pose("b2", 8, 8600, 30));
      act(() => builder().handleObjectsFollow([7, 8]));
      act(() => builder().handleSelectionChange({ kind: "multi-block", blockIds: ["a1", "b1"] }));
      act(() => void builder().handleBlockCopy());
    };

    it("正选着同一批模型的另一下：只换数值，时刻和错峰不变", async () => {
      await copied();
      act(() => builder().handleSelectionChange({ kind: "multi-block", blockIds: ["a2", "b2"] }));
      act(() => builder().handleCursorChange(8600));
      act(() => builder().handleBlockPaste());
      expect([posesOf(7), posesOf(8)]).toEqual([
        [["a1", 1000, 111], ["a2", 8000, 111]],
        [["b1", 1000, 222], ["b2", 8600, 222]],
      ]);
      expect(toast.warning).not.toHaveBeenCalled();
    });

    it("游标挪开了，照旧贴到游标处", async () => {
      await copied();
      act(() => builder().handleSelectionChange({ kind: "multi-block", blockIds: ["a2", "b2"] }));
      act(() => builder().handleCursorChange(20000));
      act(() => builder().handleBlockPaste());
      expect(posesOf(7).map(([, atMs, v1]) => [atMs, v1])).toEqual([[1000, 111], [8000, 20], [20000, 111]]);
    });
  });

  it("拆开或打开原动作以后，接着选中同一批模型的同一下", async () => {
    await openWithSequence();
    insert(pose("a1", 7, 1000), pose("a2", 7, 8000), pose("b2", 8, 8600));
    const { id } = builder().sequence!;
    act(() => handles.current!.store.set({ pending: { sequenceId: id, objectIds: [7, 8], startMs: 8000, endMs: 8600 } }));
    expect(selectedIds().sort()).toEqual(["a2", "b2"]);
    expect(builder().cursorMs).toBe(8600);
    expect(poseEdit().pending).toBeNull();
  });

  it("换一条动作：指着的、画着的作废，“刚才改的”留着；内容一改就不再对比", async () => {
    await openWithSequence();
    insert(pose("a", 7, 1000));
    const recent = { batch: { blockIds: ["a"], objectIds: [7], startMs: 1000, endMs: 1000, name: null }, ops: [], repeated: false };
    act(() =>
      handles.current!.store.set({
        comparing: true, recent: recent as unknown as PoseEditState["recent"], trial: { sequence: builder().sequence! } as unknown as PoseEditState["trial"],
      }),
    );
    act(() => void builder().handleBatchEdit(raise(["a"], 5)));
    expect(poseEdit().comparing).toBe(false);
    act(() => builder().handleCreateSequence([]));
    expect(poseEdit().trial).toBeNull();
    expect(poseEdit().recent).not.toBeNull();
  });
});
