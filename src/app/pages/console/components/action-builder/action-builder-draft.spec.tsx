// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { ProjectContext, ProjectProvider } from "@/app/project/project-provider";
import {
  installMemoryProjectAPI,
  uninstallMemoryProjectAPI,
} from "@/app/project/install-memory-project-api";
import type { TimelineBlock } from "@/app/project/action-sequence/types";
import { GZ_2025_RECORD } from "@/app/project/test-fixtures";
import { useProject } from "@/app/project/use-project";
import { ProgramProvider } from "@/app/pages/console/hooks/use-program";
import { ProjectStoreProvider } from "@/app/pages/console/hooks/use-project-store";
import { ActionBuilderProvider } from "./action-builder-context";
import { moveBlocks } from "./batch-ops";
import { useActionBuilder } from "./use-action-builder";

const toast = vi.hoisted(() => ({
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("sonner", () => ({ toast }));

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

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(
    ProjectProvider,
    null,
    createElement(
      ProjectStoreProvider,
      null,
      createElement(ProgramProvider, null, createElement(ActionBuilderProvider, null, children)),
    ),
  );

const renderBuilder = () =>
  renderHook(() => ({ builder: useActionBuilder(), project: useProject() }), { wrapper });

const renderRecoveryBuilder = () => {
  type Bridge = Parameters<ReturnType<typeof useProject>["registerSequenceDraftRecovery"]>[0];
  let bridge: Bridge | undefined;
  const registerSequenceDraftRecovery = (registration: Bridge) => {
    bridge = registration;
    return () => { bridge = undefined; };
  };
  const notifySequenceDraftChange = vi.fn();

  const ObserveRecovery = ({ children }: { children: ReactNode }) => {
    const project = useProject();
    return createElement(ProjectContext.Provider, {
      value: { ...project, registerSequenceDraftRecovery, notifySequenceDraftChange },
    }, children);
  };

  const rendered = renderHook(() => ({ builder: useActionBuilder(), project: useProject() }), {
    wrapper: ({ children }) => createElement(ProjectProvider, null,
      createElement(ObserveRecovery, null,
        createElement(ProjectStoreProvider, null,
          createElement(ProgramProvider, null, createElement(ActionBuilderProvider, null, children)),
        ),
      ),
    ),
  });
  return { ...rendered, bridge: () => bridge!, notifySequenceDraftChange };
};

type Rendered = ReturnType<typeof renderBuilder>["result"];

const openFixtureProject = async (result: Rendered) => {
  await waitFor(() => expect(result.current.project.loading).toBe(false));
  await act(async () => {
    await result.current.project.openProject(GZ_2025_RECORD.folderName);
  });
  await waitFor(() => expect(result.current.project.currentProject?.document).toBeTruthy());
};

const pose = (id: string, objectId: number, atMs: number, v1: number): TimelineBlock => ({
  id,
  kind: "pose",
  objectId,
  atMs,
  pose: { v1, v2: 0, v3: 0 },
});

/** 工程里已保存的版本 */
const saved = (result: Rendered, id: number) =>
  result.current.project.currentProject!.document!.motion.actionSequences.find((item) => item.id === id)!;

const createWithTwoPoses = (result: Rendered) => {
  act(() => result.current.builder.handleCreateSequence([]));
  act(() => {
    result.current.builder.handleInsertTimelineBlock(pose("a", 7, 1000, 0));
    result.current.builder.handleInsertTimelineBlock(pose("b", 7, 11_000, 100));
  });
  return result.current.builder.selectedSequenceId!;
};

describe("action builder drafts", () => {
  beforeEach(() => {
    Object.values(toast).forEach((spy) => spy.mockClear());
    installMemoryProjectAPI();
    stubCsocketOpenProject();
  });

  afterEach(() => {
    uninstallMemoryProjectAPI();
    delete window.csocketApi;
  });

  it("captures only completed draft edits and restores them without promoting them to the saved sequence", async () => {
    const { result, bridge, notifySequenceDraftChange } = renderRecoveryBuilder();
    await openFixtureProject(result);
    const id = createWithTwoPoses(result);
    const before = bridge().capture();
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({ sequenceId: id, base: { blocks: [] } });

    notifySequenceDraftChange.mockClear();
    act(() => void result.current.builder.handleBatchEdit((current) => moveBlocks(current, ["a"], 1000), { live: true }));
    expect(result.current.builder.sequence!.blocks[0]).toMatchObject({ id: "a", atMs: 2000 });
    expect(bridge().capture()).toEqual(before);
    expect(notifySequenceDraftChange).not.toHaveBeenCalled();

    act(() => result.current.builder.handleBatchEditEnd());
    expect(bridge().capture()[0]!.draft).toMatchObject({ blocks: [{ atMs: 2000 }, { atMs: 11_000 }] });
    expect(notifySequenceDraftChange).toHaveBeenCalledTimes(1);

    act(() => bridge().restore(JSON.parse(JSON.stringify(before))));
    expect(result.current.builder.sequence!.blocks[0]).toMatchObject({ id: "a", atMs: 1000 });
    expect(result.current.builder.draftSequenceIds.has(id)).toBe(true);
    expect(saved(result, id).blocks).toEqual([]);
  });

  it("reports draft conflicts when the saved sequence baseline has changed", async () => {
    const { result, bridge } = renderRecoveryBuilder();
    await openFixtureProject(result);
    const id = createWithTwoPoses(result);
    const entries = bridge().capture();

    act(() => result.current.builder.handleSave());
    act(() => bridge().restore(entries));

    expect(result.current.builder.draftSequenceIds.has(id)).toBe(false);
    expect(saved(result, id).blocks.map((block) => block.id)).toEqual(["a", "b"]);
    expect(toast.warning).toHaveBeenCalledWith("1 个动作草稿与当前工程不匹配", expect.anything());
  });

  it("recovers the embedded content of a reference after its source sequence has been removed", async () => {
    const { result, bridge } = renderRecoveryBuilder();
    await openFixtureProject(result);
    const sourceId = createWithTwoPoses(result);
    act(() => result.current.builder.handleSave());
    act(() => result.current.builder.handleCreateSequence([]));
    const draftId = result.current.builder.selectedSequenceId!;
    act(() => result.current.builder.handleInsertSequenceRef(sourceId));
    const entries = JSON.parse(JSON.stringify(bridge().capture()));

    act(() => result.current.builder.handleSequenceSelect(sourceId));
    act(() => result.current.builder.handleDeleteSequence());
    act(() => bridge().restore(entries));

    expect(saved(result, sourceId)).toBeUndefined();
    expect(result.current.builder.selectedSequenceId).toBe(draftId);
    expect(result.current.builder.sequence!.blocks).toEqual([
      expect.objectContaining({ kind: "sequence-ref", sequenceId: sourceId, content: expect.any(Object) }),
    ]);
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it("keeps content edits as a draft until saved, then applies them to the project", async () => {
    const { result } = renderBuilder();
    await openFixtureProject(result);
    const id = createWithTwoPoses(result);

    expect(result.current.builder.sequence!.blocks.map((block) => block.id)).toEqual(["a", "b"]);
    expect(result.current.builder.draftSequenceIds.has(id)).toBe(true);
    expect(saved(result, id).blocks).toEqual([]);
    expect(result.current.builder.collisionSource?.savedBatch).toBeNull();

    act(() => result.current.builder.handleSave());

    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining("节目列表已更新"));
    expect(result.current.builder.draftSequenceIds.has(id)).toBe(false);
    expect(saved(result, id).blocks.map((block) => block.id)).toEqual(["a", "b"]);
    expect(result.current.builder.sequence!.blocks.map((block) => block.id)).toEqual(["a", "b"]);
    const batch = result.current.builder.collisionSource?.savedBatch;
    expect(batch?.sequences).toEqual([result.current.builder.sequence]);
    act(() => result.current.builder.handleSave());
    expect(result.current.builder.collisionSource?.savedBatch).toBe(batch);
  });

  it("refuses to save an unrepaired draft and asks to repair it first", async () => {
    const { result } = renderBuilder();
    await openFixtureProject(result);
    const id = createWithTwoPoses(result);
    act(() => result.current.builder.handleSave());
    const batch = result.current.builder.collisionSource?.savedBatch;
    // 2 秒走 1000 万 mm，必然超速
    act(() => result.current.builder.handleInsertTimelineBlock(pose("c", 7, 13_000, 10_000_000)));

    act(() => result.current.builder.handleSave());

    expect(toast.warning).toHaveBeenCalledWith("动作序列有待修复的问题，请先修复再保存");
    expect(result.current.builder.draftSequenceIds.has(id)).toBe(true);
    expect(saved(result, id).blocks.map((block) => block.id)).toEqual(["a", "b"]);
    expect(result.current.builder.collisionSource?.savedBatch).toBe(batch);
  });

  it("asks to arrange an emptied sequence before saving", async () => {
    const { result } = renderBuilder();
    await openFixtureProject(result);
    const id = createWithTwoPoses(result);
    act(() => result.current.builder.handleSave());
    act(() => result.current.builder.handleSelectionChange({ kind: "multi-block", blockIds: ["a", "b"] }));
    act(() => result.current.builder.handleBlockDelete());

    act(() => result.current.builder.handleSave());

    expect(toast.warning).toHaveBeenCalledWith("动作序列为空，请先编排再保存");
    expect(saved(result, id).blocks).toHaveLength(2);
  });

  it("saves every savable draft at once and keeps the unrepaired ones", async () => {
    const { result } = renderBuilder();
    await openFixtureProject(result);
    const good = createWithTwoPoses(result);
    const bad = createWithTwoPoses(result);
    act(() => result.current.builder.handleRenameSequence("待修复的"));
    // 2 秒走 1000 万 mm，必然超速
    act(() => result.current.builder.handleInsertTimelineBlock(pose("c", 7, 13_000, 10_000_000)));
    expect([...result.current.builder.draftSequenceIds].sort()).toEqual([good, bad].sort());

    let outcome: ReturnType<typeof result.current.builder.handleSaveAll> | undefined;
    act(() => {
      outcome = result.current.builder.handleSaveAll();
    });

    expect(outcome).toEqual({ saved: 1, blocked: ["待修复的"], running: [] });
    expect(saved(result, good).blocks.map((block) => block.id)).toEqual(["a", "b"]);
    expect(saved(result, bad).blocks).toEqual([]);
    expect([...result.current.builder.draftSequenceIds]).toEqual([bad]);
    expect(result.current.builder.collisionSource?.savedBatch?.sequences.map(item => item.id)).toEqual([good]);
    expect(toast.warning).toHaveBeenCalledWith("「待修复的」待修复，没有保存");
  });

  it("drops the draft when edits return to the saved content", async () => {
    const { result } = renderBuilder();
    await openFixtureProject(result);
    act(() => result.current.builder.handleCreateSequence([]));
    const id = result.current.builder.selectedSequenceId!;
    act(() => result.current.builder.handleTrajectoryModeChange(true));
    expect(result.current.builder.draftSequenceIds.has(id)).toBe(true);
    act(() => result.current.builder.handleTrajectoryModeChange(false));
    expect(result.current.builder.draftSequenceIds.has(id)).toBe(false);

    act(() => result.current.builder.handleSave());
    expect(toast.info).toHaveBeenCalledWith("没有未保存的修改");
  });

  it("keeps the draft across sequence switches, renames it, and drops it on delete", async () => {
    const { result } = renderBuilder();
    await openFixtureProject(result);
    const id = createWithTwoPoses(result);
    act(() => result.current.builder.handleCreateSequence([]));
    const other = result.current.builder.selectedSequenceId!;
    expect(other).not.toBe(id);

    act(() => result.current.builder.handleSequenceSelect(id));
    expect(result.current.builder.sequence!.blocks).toHaveLength(2);

    act(() => {
      expect(result.current.builder.handleRenameSequence("改名后")).toBeNull();
    });
    expect(saved(result, id).name).toBe("改名后");
    expect(result.current.builder.sequence!.name).toBe("改名后");
    expect(result.current.builder.draftSequenceIds.has(id)).toBe(true);

    act(() => result.current.builder.handleDeleteSequence());
    expect(result.current.builder.draftSequenceIds.has(id)).toBe(false);
  });
});
