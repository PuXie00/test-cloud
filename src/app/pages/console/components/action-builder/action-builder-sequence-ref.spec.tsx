// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { ProjectProvider } from "@/app/project/project-provider";
import {
  installMemoryProjectAPI,
  uninstallMemoryProjectAPI,
} from "@/app/project/install-memory-project-api";
import { GZ_2025_RECORD } from "@/app/project/test-fixtures";
import { useProject } from "@/app/project/use-project";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import { segmentDurationWrites } from "./right-panel/segment-retime";
import { planChannelTransition } from "./channel-transition-plan";
import type { SequenceRefBlock } from "@/app/project/action-sequence/types";
import { ProgramProvider } from "@/app/pages/console/hooks/use-program";
import { ProjectStoreProvider } from "@/app/pages/console/hooks/use-project-store";
import { ActionBuilderProvider } from "./action-builder-context";
import { useActionBuilder } from "./use-action-builder";

const { toastWarning, toastSuccess, toastInfo } = vi.hoisted(() => ({
  toastWarning: vi.fn(),
  toastSuccess: vi.fn(),
  toastInfo: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { success: toastSuccess, warning: toastWarning, error: vi.fn(), info: toastInfo },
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

type Rendered = ReturnType<typeof renderBuilder>["result"];

const openFixtureProject = async (result: Rendered) => {
  await waitFor(() => expect(result.current.project.loading).toBe(false));
  await act(async () => {
    await result.current.project.openProject(GZ_2025_RECORD.folderName);
  });
  await waitFor(() => expect(result.current.project.currentProject?.document).toBeTruthy());
};

/** 新建一条序列，物体 7 在给的时刻有给的 v1，保存，返回 id */
const createSaved = (result: Rendered, poses: Array<[number, number]>): number => {
  act(() => result.current.builder.handleCreateSequence([]));
  const id = result.current.builder.selectedSequenceId!;
  act(() => {
    for (const [atMs, v1] of poses) {
      result.current.builder.handleInsertTimelineBlock({
        id: `p-${id}-${atMs}`,
        kind: "pose",
        objectId: 7,
        atMs,
        pose: { v1 },
      });
    }
  });
  act(() => result.current.builder.handleSave());
  return id;
};

const refIn = (result: Rendered): SequenceRefBlock | undefined =>
  result.current.builder.sequence?.blocks.find(
    (block): block is SequenceRefBlock => block.kind === "sequence-ref",
  );

describe("referencing another sequence", () => {
  beforeEach(() => {
    toastWarning.mockClear();
    toastSuccess.mockClear();
    toastInfo.mockClear();
    installMemoryProjectAPI();
    stubCsocketOpenProject();
  });

  afterEach(() => {
    uninstallMemoryProjectAPI();
    Reflect.deleteProperty(window, "csocketApi");
  });

  it("通道按相邻条目独立编辑，保存和恢复默认只写节目，不写源序列", async () => {
    const { result } = renderBuilder();
    await openFixtureProject(result);
    const first = createSaved(result, [[0, 100], [4000, 110]]);
    const second = createSaved(result, [[0, 120], [4000, 120]]);
    const programId = result.current.builder.programs[0]!.id;
    const chapterId = result.current.builder.programs[0]!.children![0]!.id;
    const edit = () => result.current.builder.handleEditChannelTransitions(programId, chapterId, 10);
    const draft = () => result.current.builder.channelTransitionDraft!;
    const motion = () => result.current.project.currentProject!.document.motion;
    const saved = () => motion().programs[0]!.chapters[0]!.channelTransitions;
    for (const refId of [first, second, second]) {
      act(() => result.current.builder.handleProgramItemInsert(chapterId, { kind: "sequence", refId, channelIndex: 10 }));
    }
    const before = motion();
    act(() => { expect(edit()).toBe(true); });
    expect(draft().intervals).toHaveLength(2);
    expect(draft().intervals[1]).toMatchObject({ durationMs: 0, objects: [{ objectId: 7 }] });
    const { builder } = result.current;
    const interval = resolveActionSequence(builder.sequence!).segments[0]!;
    expect(interval).toMatchObject({ objectId: 7, fromPose: { v1: 110 }, toPose: { v1: 120 } });
    const nextMs = interval.durationMs + 2000;
    act(() => {
      expect(builder.handleInsertTimelineBlock({ kind: "pose", id: "extra", objectId: 7, atMs: nextMs, pose: { v1: 130 } })).toBe(false);
      expect(builder.handleGenerateTransition()).toBe(false);
      expect(builder.handleRetimeSegmentCurves(segmentDurationWrites(interval, builder.getTimelineObject(7), nextMs))).toBe(true);
    });
    expect(draft().intervals[0]!.durationMs).toBe(nextMs);
    act(() => result.current.builder.handleSelectChannelTransition(1, 7));
    expect(draft().index).toBe(1);
    expect(result.current.builder.sequence!.blocks).toHaveLength(1);
    act(() => { expect(result.current.builder.handleUndoEdit()).toBe(true); });
    expect(draft().intervals[0]!.config).toBeUndefined();
    act(() => { expect(result.current.builder.handleRedoEdit()).toBe(true); });
    expect(draft().index).toBe(0);
    expect(draft().intervals[0]!.config?.durationMs).toBe(nextMs);
    expect(motion()).toBe(before);
    const [a, b] = draft().entries;
    act(() => { expect(result.current.builder.handleSaveChannelTransitions()).toBe(true); });
    expect(saved()).toMatchObject([{
      channelIndex: 10, fromEntryId: a!.entryId, toEntryId: b!.entryId, durationMs: nextMs,
      profilesByObject: { 7: { v1: { kind: "trapezoid" }, v2: { kind: "idle" }, v3: { kind: "idle" } } },
    }]);
    expect(result.current.builder.channelTransitionDraft).toBeNull();
    expect(result.current.builder.activeRightTab).toBe("program");
    expect(motion().actionSequences).toEqual(before.actionSequences);
    act(() => { expect(edit()).toBe(true); });
    expect(draft().intervals[0]!.durationMs).toBe(nextMs);
    act(() => result.current.builder.handleResetChannelTransition());
    expect(draft().intervals[0]!.durationMs).toBe(interval.durationMs);
    act(() => result.current.builder.handleCancelTransition());
    expect(saved()).toHaveLength(1);
    act(() => { expect(edit()).toBe(true); });
    act(() => result.current.builder.handleResetChannelTransition());
    act(() => { expect(result.current.builder.handleSaveChannelTransitions()).toBe(true); });
    expect(saved()).toBeUndefined();
  });

  it("编辑期间锁定本通道条目；其他入口改了通道时拦住旧过渡", async () => {
    const { result } = renderBuilder();
    await openFixtureProject(result);
    const source = createSaved(result, [[0, 100]]);
    const program = result.current.builder.programs[0]!;
    const chapter = program.children![0]!;
    const items = () => result.current.project.currentProject!.document!.motion.programs[0]!.chapters[0]!.items;
    for (let i = 0; i < 2; i++) {
      act(() => result.current.builder.handleProgramItemInsert(chapter.id, { kind: "sequence", refId: source, channelIndex: 10 }, 0));
    }
    act(() => { expect(result.current.builder.handleEditChannelTransitions(program.id, chapter.id, 10)).toBe(true); });
    const count = items().length;
    act(() => result.current.builder.handleProgramItemRemove(chapter.id, 0, program.id));
    act(() => result.current.builder.handleProgramItemInsert(chapter.id, { kind: "sequence", refId: source, channelIndex: 10 }));
    expect(toastWarning).toHaveBeenCalledWith("正在编辑 F11 的通道过渡，保存或取消后再调整");
    expect(items()).toHaveLength(count);
    // 控制页等入口不经过编排页的锁
    const { entryId } = result.current.builder.channelTransitionDraft!.entries[0]!;
    act(() => {
      result.current.project.updateCurrentDocument((doc) => ({
        ...doc,
        motion: {
          ...doc.motion,
          programs: doc.motion.programs.map((item) => item.id !== program.id ? item : {
            ...item,
            chapters: item.chapters.map((node) => node.id !== chapter.id ? node : {
              ...node, items: node.items.filter((entry) => entry.entryId !== entryId),
            }),
          }),
        },
      }), "program");
    });
    act(() => { expect(result.current.builder.handleSaveChannelTransitions()).toBe(false); });
    expect(toastWarning).toHaveBeenCalledWith(expect.stringContaining("重新编辑"));
  });

  it("从过渡行打开时定位到所选区间；有未保存的修改时，切换序列前先确认", async () => {
    const { result } = renderBuilder();
    await openFixtureProject(result);
    const first = createSaved(result, [[0, 100], [4000, 110]]);
    const second = createSaved(result, [[0, 120], [4000, 100]]);
    const programId = result.current.builder.programs[0]!.id;
    const chapterId = result.current.builder.programs[0]!.children![0]!.id;
    for (const refId of [first, second, first]) {
      act(() => result.current.builder.handleProgramItemInsert(chapterId, { kind: "sequence", refId, channelIndex: 10 }));
    }
    const draft = () => result.current.builder.channelTransitionDraft;
    const saved = () => result.current.project.currentProject!.document!.motion.programs[0]!.chapters[0]!.channelTransitions;
    const open = (interval: number) => result.current.builder.handleEditChannelTransitions(programId, chapterId, 10, interval);
    act(() => { expect(open(1)).toBe(true); });
    expect(draft()!.index).toBe(1);
    act(() => { expect(open(0)).toBe(true); });
    expect(draft()!.index).toBe(0);
    // 没改过时直接切换
    act(() => result.current.builder.handleSequenceSelect(first));
    expect(draft()).toBeNull();

    const edit = () => {
      act(() => { expect(open(0)).toBe(true); });
      const { builder } = result.current;
      const interval = resolveActionSequence(builder.sequence!).segments[0]!;
      act(() => {
        expect(builder.handleRetimeSegmentCurves(segmentDurationWrites(interval, builder.getTimelineObject(7), interval.durationMs + 2000))).toBe(true);
      });
      return interval.durationMs + 2000;
    };
    edit();
    act(() => result.current.builder.handleSequenceSelect(second));
    expect(result.current.builder.transitionLeavePending).toBe(true);
    act(() => result.current.builder.handleResolveTransitionLeave("stay"));
    expect(result.current.builder.transitionLeavePending).toBe(false);
    expect(draft()).not.toBeNull();
    act(() => result.current.builder.handleSequenceSelect(second));
    act(() => result.current.builder.handleResolveTransitionLeave("discard"));
    expect(draft()).toBeNull();
    expect(result.current.builder.selectedSequenceId).toBe(second);
    expect(saved()).toBeUndefined();

    const durationMs = edit();
    // 换到别的通道同样先确认
    act(() => { expect(result.current.builder.handleEditChannelTransitions(programId, chapterId, 0)).toBe(true); });
    expect(result.current.builder.transitionLeavePending).toBe(true);
    act(() => result.current.builder.handleResolveTransitionLeave("stay"));
    expect(draft()?.channelIndex).toBe(10);
    act(() => result.current.builder.handleSequenceSelect(first));
    act(() => result.current.builder.handleResolveTransitionLeave("save"));
    expect(saved()).toMatchObject([{ channelIndex: 10, durationMs }]);
    expect(draft()).toBeNull();
    expect(result.current.builder.selectedSequenceId).toBe(first);
  });

  it("换序丢弃自定义过渡时提示，可直接撤销恢复", async () => {
    const { result } = renderBuilder();
    await openFixtureProject(result);
    const first = createSaved(result, [[0, 100], [4000, 110]]);
    const second = createSaved(result, [[0, 120], [4000, 120]]);
    const programId = result.current.builder.programs[0]!.id;
    const chapterId = result.current.builder.programs[0]!.children![0]!.id;
    for (const refId of [first, second]) {
      act(() => result.current.builder.handleProgramItemInsert(chapterId, { kind: "sequence", refId, channelIndex: 10 }));
    }
    const saved = () => result.current.project.currentProject!.document!.motion.programs[0]!.chapters[0]!.channelTransitions;
    act(() => { expect(result.current.builder.handleEditChannelTransitions(programId, chapterId, 10)).toBe(true); });
    const { builder } = result.current;
    const interval = resolveActionSequence(builder.sequence!).segments[0]!;
    act(() => {
      builder.handleRetimeSegmentCurves(segmentDurationWrites(interval, builder.getTimelineObject(7), interval.durationMs + 1000));
    });
    act(() => { expect(result.current.builder.handleSaveChannelTransitions()).toBe(true); });
    expect(saved()).toHaveLength(1);

    const children = result.current.builder.programs[0]!.children![0]!.children!;
    const last = children.length - 1;
    act(() => result.current.builder.handleProgramItemMove(chapterId, last, last - 1, 10, programId));
    expect(saved()).toBeUndefined();
    const call = toastWarning.mock.calls.find(([message]) => message === "已丢弃 1 个自定义通道过渡");
    expect(call).toBeTruthy();
    act(() => (call![1] as { action: { onClick: () => void } }).action.onClick());
    expect(saved()).toHaveLength(1);
  });

  it("inserts a reference at the playhead and follows the source when it is saved", async () => {
    const { result } = renderBuilder();
    await openFixtureProject(result);
    // 慢慢走一小段，不超过夹具里物体的速度上限
    const sourceId = createSaved(result, [
      [0, 100],
      [4000, 110],
    ]);
    const parentId = createSaved(result, [[0, 100]]);

    act(() => result.current.builder.handleCursorChange(2000));
    act(() => {
      result.current.builder.handleInsertSequenceRef(sourceId);
    });
    expect(toastWarning).not.toHaveBeenCalled();
    expect(refIn(result)).toMatchObject({ sequenceId: sourceId, atMs: 2000, durationMs: 4000 });
    act(() => result.current.builder.handleSave());

    // 不能再从源序列引用回来
    act(() => result.current.builder.handleSequenceSelect(sourceId));
    let inserted = true;
    act(() => {
      inserted = result.current.builder.handleInsertSequenceRef(parentId);
    });
    expect(inserted).toBe(false);
    expect(toastWarning).toHaveBeenLastCalledWith(expect.stringContaining("不能再引用回去"));

    // 源序列加长后保存：引用跟着变
    act(() => {
      result.current.builder.handleInsertTimelineBlock({
        id: "later",
        kind: "pose",
        objectId: 7,
        atMs: 8000,
        pose: { v1: 100 },
      });
    });
    act(() => result.current.builder.handleSave());
    expect(toastSuccess).toHaveBeenLastCalledWith(expect.stringContaining("引用它的 1 个序列跟着更新"));
    act(() => result.current.builder.handleSequenceSelect(parentId));
    expect(refIn(result)?.durationMs).toBe(8000);

    // 展开：变成普通块，和源序列不再关联
    act(() => result.current.builder.handleExplodeSequenceRefs([refIn(result)!.id]));
    expect(refIn(result)).toBeUndefined();
    expect(result.current.builder.sequence?.blocks.filter((block) => block.kind === "pose")).toHaveLength(4);
  });

  it("双选两条序列按通道过渡编辑：默认与通道一致，来源只读，生成时才新建「A→B」并与预览一致", async () => {
    const { result } = renderBuilder();
    await openFixtureProject(result);
    const firstId = createSaved(result, [[0, 100], [4000, 110]]);
    const secondId = createSaved(result, [[0, 120], [3000, 130]]);
    const before = result.current.builder.sequences;
    const document = result.current.project.currentProject!.document;
    const library = new Map(before.map((item) => [item.id, item]));
    act(() => { expect(result.current.builder.handleReferencePair(firstId, secondId)).toBe(true); });
    const builder = result.current.builder;
    const channel = builder.channelTransitionDraft!;
    expect(builder.sequences).toBe(before);
    expect(builder.draftSequenceIds.size).toBe(0);
    expect(builder.transitionDraft).toEqual({
      firstName: library.get(firstId)!.name, secondName: library.get(secondId)!.name,
    });
    expect(channel.pair).toEqual(builder.transitionDraft);
    expect(channel.intervals).toHaveLength(1);
    expect(builder.selectedSequenceId).toBeNull();
    expect(builder.canUndoEdit).toBe(false);
    expect(builder.activeRightTab).toBe("selection");
    // 与节目通道里同一对相邻条目的默认过渡一致：按默认速度，不是按上限最快
    const reference = planChannelTransition({
      from: library.get(firstId)!, to: library.get(secondId)!, objectOf: builder.getTimelineObject,
    });
    expect(channel.intervals[0]!.durationMs).toBe(reference.durationMs);
    const join = resolveActionSequence(builder.sequence!).segments[0]!;
    expect(join).toMatchObject({ objectId: 7, startMs: 0, fromPose: { v1: 110 }, toPose: { v1: 120 } });
    // 来源只读：只能改两端之间的曲线，也不会写进节目
    act(() => {
      expect(builder.handleInsertTimelineBlock({ kind: "pose", id: "extra", objectId: 7, atMs: 100, pose: { v1: 115 } })).toBe(false);
      expect(builder.handleSaveChannelTransitions()).toBe(false);
    });
    const nextMs = join.durationMs + 2000;
    act(() => {
      expect(builder.handleRetimeSegmentCurves(segmentDurationWrites(join, builder.getTimelineObject(7), nextMs))).toBe(true);
    });
    expect(result.current.builder.channelTransitionDraft!.intervals[0]!.durationMs).toBe(nextMs);
    act(() => {
      result.current.builder.handleSave();
      expect(result.current.builder.handleSaveAll()).toEqual({ saved: 0, blocked: [], running: [] });
    });
    expect(result.current.builder.sequences).toBe(before);
    expect(result.current.project.currentProject!.document).toBe(document);
    act(() => { expect(result.current.builder.handleUndoEdit()).toBe(true); });
    expect(result.current.builder.channelTransitionDraft!.intervals[0]!.durationMs).toBe(join.durationMs);
    act(() => { expect(result.current.builder.handleRedoEdit()).toBe(true); });
    const edited = result.current.builder.channelTransitionDraft!.intervals[0]!;
    expect(edited.durationMs).toBe(nextMs);

    act(() => {
      expect(result.current.builder.handleGenerateTransition()).toBe(true);
      expect(result.current.builder.handleGenerateTransition()).toBe(false);
    });
    expect(result.current.builder.transitionDraft).toBeNull();
    expect(result.current.builder.channelTransitionDraft).toBeNull();
    expect(result.current.builder.transitionLeavePending).toBe(false);
    expect(result.current.builder.sequences).toHaveLength(before.length + 1);
    expect(result.current.builder.draftSequenceIds.size).toBe(0);
    const id = result.current.builder.selectedSequenceId!;
    expect(id).toBeGreaterThan(0);
    const saved = result.current.project.currentProject!.document!.motion.actionSequences.find((item) => item.id === id)!;
    expect(saved.name).toBe(`${library.get(firstId)!.name}→${library.get(secondId)!.name}`);
    expect(saved.blocks).toMatchObject([
      { kind: "sequence-ref", sequenceId: firstId, atMs: 0, durationMs: 4000 },
      { kind: "sequence-ref", sequenceId: secondId, atMs: 4000 + nextMs, durationMs: 3000 },
    ]);
    // 生成的过渡就是编辑时的那段：同一时长、同一曲线
    const generated = resolveActionSequence(saved).segments.find((segment) => segment.objectId === 7 && segment.startMs === 4000);
    expect(generated).toMatchObject({ endMs: 4000 + nextMs, fromPose: { v1: 110 }, toPose: { v1: 120 } });
    expect(generated!.settings.profiles.v1).toEqual(edited.objects[0]!.profiles.v1);
    act(() => { expect(result.current.builder.handleUndoEdit()).toBe(true); });
    expect(result.current.builder.sequences).toEqual(before);
    expect(result.current.builder.transitionDraft).toBeNull();
    act(() => { expect(result.current.builder.handleRedoEdit()).toBe(true); });
    expect(result.current.builder.sequence?.id).toBe(id);
  });

  it("does not reuse an empty timeline and returns to it on cancel without touching the project", async () => {
    const { result } = renderBuilder();
    await openFixtureProject(result);
    const firstId = createSaved(result, [[0, 0]]);
    const secondId = createSaved(result, [[0, 500]]);
    act(() => result.current.builder.handleCreateSequence([]));
    const empty = result.current.builder.selectedSequenceId;
    const count = result.current.builder.sequences.length;
    const document = result.current.project.currentProject!.document;
    act(() => result.current.builder.handleCursorChange(1200));
    act(() => { expect(result.current.builder.handleReferencePair(firstId, secondId)).toBe(true); });
    expect(result.current.builder.selectedSequenceId).toBeNull();
    expect(result.current.builder.sequences).toHaveLength(count);
    expect(result.current.builder.channelTransitionDraft!.entries.map(({ source }) => source.id)).toEqual([firstId, secondId]);
    expect(result.current.builder.cursorMs).toBe(0);
    expect(result.current.builder.canUndoEdit).toBe(false);
    act(() => { expect(result.current.builder.handleUndoEdit()).toBe(false); });
    act(() => result.current.builder.handleCancelTransition());
    expect(result.current.builder.selectedSequenceId).toBe(empty);
    expect(result.current.builder.cursorMs).toBe(1200);
    // 双选不属于节目，取消后不跳到「节目管理」
    expect(result.current.builder.activeRightTab).toBe("selection");
    expect(result.current.builder.sequence!.blocks).toEqual([]);
    expect(result.current.builder.sequences).toHaveLength(count);
    expect(result.current.builder.canUndoEdit).toBe(true);
    expect(result.current.project.currentProject!.document).toBe(document);
    expect(result.current.builder.transitionDraft).toBeNull();
    act(() => { expect(result.current.builder.handleGenerateTransition()).toBe(false); });
  });

  it("never commits a partial pair and references the saved version without overwriting source drafts", async () => {
    const { result } = renderBuilder();
    await openFixtureProject(result);
    const firstId = createSaved(result, [[0, 100]]);
    act(() => result.current.builder.handleCreateSequence([]));
    const secondId = result.current.builder.selectedSequenceId!;
    const count = result.current.builder.sequences.length;
    act(() => { expect(result.current.builder.handleReferencePair(firstId, secondId)).toBe(false); });
    expect(result.current.builder.sequences).toHaveLength(count);
    expect(result.current.builder.sequence!.blocks).toEqual([]);
    expect(result.current.builder.channelTransitionDraft).toBeNull();
    act(() => { result.current.builder.handleInsertTimelineBlock({
      id: "one", kind: "pose", objectId: 7, atMs: 0, pose: { v1: 200 },
    }); });
    act(() => result.current.builder.handleSave());
    act(() => { result.current.builder.handleInsertTimelineBlock({
      id: "two", kind: "pose", objectId: 7, atMs: 3000, pose: { v1: 220 },
    }); });
    act(() => { expect(result.current.builder.handleReferencePair(firstId, secondId)).toBe(true); });
    // 引用已保存的版本：只有一帧
    expect(result.current.builder.channelTransitionDraft!.entries[1]!.source.blocks).toHaveLength(1);
    expect(result.current.builder.draftSequenceIds.has(secondId)).toBe(true);
    expect(toastInfo).toHaveBeenCalledWith(expect.stringContaining("已保存的版本"));
    act(() => result.current.builder.handleSequenceSelect(secondId));
    expect(result.current.builder.transitionDraft).toBeNull();
    expect(result.current.builder.sequences).toHaveLength(count);
    expect(result.current.builder.sequences.find((item) => item.id === secondId)?.blocks).toHaveLength(2);
  });

  it("有问题时不生成，留在编辑中且不在序列库留下空序列；恢复默认后可生成", async () => {
    const { result } = renderBuilder();
    await openFixtureProject(result);
    const firstId = createSaved(result, [[0, 100]]);
    const secondId = createSaved(result, [[0, 200]]);
    const before = result.current.builder.sequences;
    act(() => { expect(result.current.builder.handleReferencePair(firstId, secondId)).toBe(true); });
    const { builder } = result.current;
    const join = resolveActionSequence(builder.sequence!).segments[0]!;
    act(() => {
      expect(builder.handleRetimeSegmentCurves(segmentDurationWrites(join, builder.getTimelineObject(7), 300))).toBe(true);
    });
    act(() => { expect(result.current.builder.handleGenerateTransition()).toBe(false); });
    expect(toastWarning).toHaveBeenLastCalledWith(expect.stringMatching(/^过渡动作 · /));
    expect(result.current.builder.transitionDraft).not.toBeNull();
    expect(result.current.builder.sequences).toBe(before);
    act(() => result.current.builder.handleResetChannelTransition());
    act(() => { expect(result.current.builder.handleGenerateTransition()).toBe(true); });
    expect(result.current.builder.sequences).toHaveLength(before.length + 1);
  });

  it("双选改过还没生成时，切换序列前先确认；选「生成并继续」生成后再切换", async () => {
    const { result } = renderBuilder();
    await openFixtureProject(result);
    const firstId = createSaved(result, [[0, 100]]);
    const secondId = createSaved(result, [[0, 200]]);
    const before = result.current.builder.sequences;
    const open = () => {
      act(() => { expect(result.current.builder.handleReferencePair(firstId, secondId)).toBe(true); });
      const { builder } = result.current;
      const join = resolveActionSequence(builder.sequence!).segments[0]!;
      act(() => {
        expect(builder.handleRetimeSegmentCurves(segmentDurationWrites(join, builder.getTimelineObject(7), join.durationMs + 1000))).toBe(true);
      });
    };
    open();
    act(() => result.current.builder.handleSequenceSelect(firstId));
    expect(result.current.builder.transitionLeavePending).toBe(true);
    act(() => result.current.builder.handleResolveTransitionLeave("discard"));
    expect(result.current.builder.transitionDraft).toBeNull();
    expect(result.current.builder.selectedSequenceId).toBe(firstId);
    expect(result.current.builder.sequences).toBe(before);

    open();
    act(() => result.current.builder.handleSequenceSelect(secondId));
    act(() => result.current.builder.handleResolveTransitionLeave("save"));
    expect(result.current.builder.transitionDraft).toBeNull();
    expect(result.current.builder.sequences).toHaveLength(before.length + 1);
    expect(result.current.builder.selectedSequenceId).toBe(secondId);
  });

  it("编辑期间来源被别处更新时，按最新内容重新规划，确认后再生成", async () => {
    const { result } = renderBuilder();
    await openFixtureProject(result);
    const firstId = createSaved(result, [[0, 100]]);
    const secondId = createSaved(result, [[0, 200]]);
    act(() => { expect(result.current.builder.handleReferencePair(firstId, secondId)).toBe(true); });
    act(() => {
      result.current.project.updateCurrentDocument((doc) => ({
        ...doc,
        motion: {
          ...doc.motion,
          actionSequences: doc.motion.actionSequences.map((item) => item.id !== secondId ? item : {
            ...item,
            blocks: item.blocks.map((block) => block.kind === "pose" ? { ...block, pose: { v1: 150 } } : block),
          }),
        },
      }), "ai");
    });
    const count = result.current.builder.sequences.length;
    act(() => { expect(result.current.builder.handleGenerateTransition()).toBe(false); });
    expect(toastWarning).toHaveBeenLastCalledWith(expect.stringContaining("重新规划"));
    expect(result.current.builder.sequences).toHaveLength(count);
    expect(resolveActionSequence(result.current.builder.sequence!).segments[0]).toMatchObject({ toPose: { v1: 150 } });
    act(() => { expect(result.current.builder.handleGenerateTransition()).toBe(true); });
    expect(result.current.builder.sequences).toHaveLength(count + 1);
  });
});
