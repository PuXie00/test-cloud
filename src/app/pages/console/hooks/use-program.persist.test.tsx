// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { toast } from "sonner";
import { ProjectProvider } from "@/app/project/project-provider";
import {
  installMemoryProjectAPI,
  uninstallMemoryProjectAPI,
} from "@/app/project/install-memory-project-api";
import { nextNewSequenceName } from "@/app/project/action-sequence/sequence-name";
import { GZ_2025_RECORD } from "@/app/project/test-fixtures";
import { ProgramProvider, useProgram } from "./use-program";
import { useProject } from "@/app/project/use-project";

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
    createElement(ProgramProvider, null, children),
  );

describe("ProgramProvider document persist", () => {
  beforeEach(() => {
    installMemoryProjectAPI();
    stubCsocketOpenProject();
  });

  afterEach(() => {
    uninstallMemoryProjectAPI();
    delete window.csocketApi;
  });

  it("addSequence appends an action sequence and a program ref, not a position cue", async () => {
    const { result } = renderHook(
      () => ({ program: useProgram(), project: useProject() }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.project.loading).toBe(false));

    await act(async () => {
      await result.current.project.openProject(GZ_2025_RECORD.folderName);
    });
    await waitFor(() => {
      expect(result.current.project.currentProject?.document).toBeTruthy();
    });

    if (!result.current.program.program.chapters[0]?.id) {
      act(() => {
        result.current.program.addChapter();
      });
    }
    const chapterId = result.current.program.program.chapters[0]!.id;
    const seqBefore =
      result.current.project.currentProject?.document?.motion.actionSequences.length ?? 0;
    act(() => {
      result.current.program.addSequence(chapterId);
    });
    expect(result.current.project.currentProject?.document?.motion.actionSequences.length).toBe(
      seqBefore + 1,
    );
    expect(result.current.program.pageItems.sequences).toHaveLength(1);
    expect(result.current.program).not.toHaveProperty("addCue");
  });

  it("exposes channel transitions, keeps them on reversal and clears them after moving an endpoint", async () => {
    const { result } = renderHook(() => ({ program: useProgram(), project: useProject() }), { wrapper });
    await waitFor(() => expect(result.current.project.loading).toBe(false));
    await act(async () => { await result.current.project.openProject(GZ_2025_RECORD.folderName); });
    const chapterId = result.current.program.program.chapters[0]!.id;
    act(() => result.current.program.addSequence(chapterId));
    act(() => result.current.program.addSequence(chapterId));
    const [from, to] = result.current.program.pageItems.sequences;
    const transition = {
      channelIndex: 0, fromEntryId: from!.entryId, toEntryId: to!.entryId,
      durationMs: 0, profilesByObject: {},
    };
    act(() => {
      const saved = result.current.project.updateCurrentDocument((document) => {
        const motion = structuredClone(document.motion);
        motion.programs[0]!.chapters[0]!.channelTransitions = [transition];
        return { ...document, motion };
      }, "motion");
      expect(saved.ok).toBe(true);
    });
    expect(result.current.program.pageItems.channelTransitions).toEqual([transition]);
    act(() => result.current.program.setItemRunOptions(chapterId, 1, { reverse: true }, to!.entryId));
    expect(result.current.program.pageItems.channelTransitions).toEqual([transition]);
    const warning = vi.spyOn(toast, "warning");
    act(() => result.current.program.moveItemToChannel(chapterId, 1, chapterId, 2, to!.entryId));
    expect(warning).toHaveBeenCalledWith("已丢弃 1 个自定义通道过渡");
    warning.mockRestore();
    expect(result.current.program.pageItems.channelTransitions).toBeUndefined();
    expect(result.current.project.currentProject!.document!.motion.programs[0]!.chapters[0])
      .not.toHaveProperty("channelTransitions");
  });

  it("moving an annotated item across chapters and changing its run options preserves its note", async () => {
    const { result } = renderHook(() => ({ program: useProgram(), project: useProject() }), { wrapper });
    await waitFor(() => expect(result.current.project.loading).toBe(false));
    await act(async () => { await result.current.project.openProject(GZ_2025_RECORD.folderName); });

    const { id, chapters } = result.current.program.program;
    const source = chapters[0]!.id;
    const destination = chapters[1]!.id;
    act(() => result.current.program.addSequence(source));
    const refId = result.current.program.program.chapters[0]!.items[0]!.sequence.id;
    act(() => {
      expect(result.current.program.setProgramItemNote(id, source, 0, refId + 1, "过期动作")).toBe(false);
      expect(result.current.program.setProgramItemNote(id, source, 0, refId, "等灯光")).toBe(true);
    });
    act(() => result.current.program.moveItemToChannel(source, 0, destination, 4));
    act(() => result.current.program.setItemRunOptions(destination, 0, { reverse: true }));

    const stored = result.current.project.currentProject!.document!.motion.programs[0]!.chapters;
    expect(stored[0]!.items).toEqual([]);
    expect(stored[1]!.items).toEqual([{
      kind: "sequence", refId, entryId: expect.any(String), channelIndex: 4,
      note: "等灯光", runOptions: { reverse: true },
    }]);
  });

  it.each([false, true])("首存位姿时一起创建章节和动作，已有节目 %s", async (hasProgram) => {
    const { result } = renderHook(() => ({ program: useProgram(), project: useProject() }), { wrapper });
    await waitFor(() => expect(result.current.project.loading).toBe(false));
    await act(async () => { await result.current.project.openProject(GZ_2025_RECORD.folderName); });
    act(() => {
      result.current.project.updateCurrentDocument((document) => ({
        ...document,
        motion: {
          ...document.motion,
          programs: hasProgram ? [{ ...document.motion.programs[0]!, chapters: [] }] : [],
        },
      }), "motion");
    });
    const document = () => result.current.project.currentProject!.document!;
    const before = document().motion;
    const objectId = document().setup.controlledObjects[0]!.id;
    const request = { objectIds: [objectId], poseForObject: () => ({ v1: 125, v2: 0, v3: 0 }) };
    const placement = { createFirstChapter: true, name: "首个影子", channelIndex: 1 };
    expect(result.current.program.isProgramEmpty).toBe(true);
    act(() => {
      const save = result.current.program.addCapturedPoseSequence;
      expect(save(request, { chapterId: "deleted" }).saved).toBe(false);
      expect(save({ ...request, poseForObject: () => null }, placement).saved).toBe(false);
    });
    expect(document().motion).toBe(before);
    act(() => {
      expect(result.current.program.addCapturedPoseSequence(request, placement)).toMatchObject({
        saved: true, name: "首个影子", chapterName: "新建章节-1", channelIndex: 1,
      });
    });
    const { programs, actionSequences } = document().motion;
    expect(programs).toHaveLength(1);
    if (hasProgram) expect(programs[0]!.id).toBe(before.programs[0]!.id);
    const chapter = programs[0]!.chapters[0]!;
    expect(actionSequences).toHaveLength(before.actionSequences.length + 1);
    const pose = actionSequences.at(-1)!;
    expect(pose.blocks[0]).toMatchObject({ kind: "pose", pose: { v1: 125 } });
    expect(chapter.items).toEqual([expect.objectContaining({ refId: pose.id, channelIndex: 1 })]);
    expect(result.current.program.currentChapterId).toBe(chapter.id);
    expect(result.current.program.isProgramEmpty).toBe(false);
  });

  it("addCapturedPoseSequence appends a t=0 pose sequence to the current chapter", async () => {
    const { result } = renderHook(
      () => ({ program: useProgram(), project: useProject() }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.project.loading).toBe(false));
    await act(async () => {
      await result.current.project.openProject(GZ_2025_RECORD.folderName);
    });
    await waitFor(() => {
      expect(result.current.project.currentProject?.document).toBeTruthy();
    });
    if (!result.current.program.program.chapters[0]?.id) {
      act(() => result.current.program.addChapter());
    }
    const seqBefore =
      result.current.project.currentProject!.document!.motion.actionSequences.length;
    const itemsBefore = result.current.program.program.chapters[0]!.items.length;
    let saved: ReturnType<typeof result.current.program.addCapturedPoseSequence> | undefined;
    act(() => {
      saved = result.current.program.addCapturedPoseSequence({
        objectIds: [result.current.project.currentProject!.document!.setup.controlledObjects[0]!.id],
        poseForObject: () => ({ v1: 42, v2: 0, v3: 0 }),
      });
    });
    const sequences = result.current.project.currentProject!.document!.motion.actionSequences;
    expect(sequences).toHaveLength(seqBefore + 1);
    const created = sequences[sequences.length - 1]!;
    expect(saved).toEqual({
      saved: true, sequenceId: created.id, name: created.name, channelIndex: 0,
      chapterName: result.current.program.program.chapters[0]!.name,
    });
    expect(created.name).toBe(
      nextNewSequenceName(sequences.slice(0, -1).map((sequence) => sequence.name)),
    );
    expect(created.blocks).toEqual([
      expect.objectContaining({ kind: "pose", atMs: 0, pose: { v1: 42, v2: 0, v3: 0 } }),
    ]);
    expect(result.current.program.program.chapters[0]!.items).toHaveLength(itemsBefore + 1);
  });

  it("位姿按选定的名字、通道和位置加入；控制页可换序、移除", async () => {
    const { result } = renderHook(() => ({ program: useProgram(), project: useProject() }), { wrapper });
    await waitFor(() => expect(result.current.project.loading).toBe(false));
    await act(async () => { await result.current.project.openProject(GZ_2025_RECORD.folderName); });
    const chapterId = result.current.program.program.chapters[1]!.id;
    const chapter = () => result.current.project.currentProject!.document!.motion.programs[0]!.chapters[1]!;
    const names = () => {
      const { motion } = result.current.project.currentProject!.document!;
      return chapter().items.filter((item) => item.channelIndex === 3)
        .map((item) => motion.actionSequences.find((sequence) => sequence.id === item.refId)!.name);
    };
    const objectId = result.current.project.currentProject!.document!.setup.controlledObjects[0]!.id;
    const save = (name: string, beforeEntryId?: string) => {
      let saved: ReturnType<typeof result.current.program.addCapturedPoseSequence> | undefined;
      act(() => {
        saved = result.current.program.addCapturedPoseSequence(
          { objectIds: [objectId], poseForObject: () => ({ v1: 42, v2: 0, v3: 0 }) },
          { name, chapterId, channelIndex: 3, beforeEntryId },
        );
      });
      return saved;
    };
    expect(save("甲")).toMatchObject({ saved: true, name: "甲", channelIndex: 3 });
    save("丙");
    const [first, last] = chapter().items.filter((item) => item.channelIndex === 3);
    const transition = { channelIndex: 3, fromEntryId: first!.entryId, toEntryId: last!.entryId, durationMs: 0, profilesByObject: {} };
    act(() => {
      result.current.project.updateCurrentDocument((document) => {
        const motion = structuredClone(document.motion);
        motion.programs[0]!.chapters[1]!.channelTransitions = [transition];
        return { ...document, motion };
      }, "motion");
    });
    save("乙", last!.entryId);
    expect(names()).toEqual(["甲", "乙", "丙"]);
    // 插在中间断开了甲到丙，工程和界面都不再留着旧过渡
    expect(chapter()).not.toHaveProperty("channelTransitions");
    expect(result.current.program.program.chapters[1]).not.toHaveProperty("channelTransitions");
    expect(save("乙")).toEqual({ saved: false, reason: "序列名已存在" });

    act(() => { expect(result.current.program.moveItemInChannel(chapterId, last!.entryId, -1)).toBe(true); });
    act(() => { expect(result.current.program.moveItemInChannel(chapterId, first!.entryId, -1)).toBe(false); });
    expect(names()).toEqual(["甲", "丙", "乙"]);
    act(() => { expect(result.current.program.removeItem(chapterId, first!.entryId)).toBe(true); });
    act(() => { expect(result.current.program.removeItem(chapterId, first!.entryId)).toBe(false); });
    expect(names()).toEqual(["丙", "乙"]);
    // 只移出节目，序列还在
    expect(result.current.project.currentProject!.document!.motion.actionSequences.some((sequence) => sequence.id === first!.refId)).toBe(true);
  });

  it("addCapturedPoseSequence appends to chapters[0] when currentChapterId is empty", async () => {
    const { result } = renderHook(
      () => ({ program: useProgram(), project: useProject() }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.project.loading).toBe(false));
    await act(async () => {
      await result.current.project.openProject(GZ_2025_RECORD.folderName);
    });
    await waitFor(() => {
      expect(result.current.project.currentProject?.document).toBeTruthy();
    });
    if (!result.current.program.program.chapters[0]?.id) {
      act(() => result.current.program.addChapter());
    }
    act(() => {
      result.current.program.setCurrentChapter("");
    });
    expect(result.current.program.currentChapterId).toBe("");
    expect(result.current.program.program.chapters[0]).toBeTruthy();
    const seqBefore =
      result.current.project.currentProject!.document!.motion.actionSequences.length;
    const itemsBefore = result.current.program.program.chapters[0]!.items.length;
    act(() => {
      result.current.program.addCapturedPoseSequence({
        objectIds: [result.current.project.currentProject!.document!.setup.controlledObjects[0]!.id],
        poseForObject: () => ({ v1: 7, v2: 0, v3: 0 }),
      });
    });
    expect(result.current.project.currentProject!.document!.motion.actionSequences).toHaveLength(
      seqBefore + 1,
    );
    expect(result.current.program.program.chapters[0]!.items).toHaveLength(itemsBefore + 1);
  });

  it("addCapturedPoseSequence writes nothing when every pose is missing", async () => {
    const { result } = renderHook(
      () => ({ program: useProgram(), project: useProject() }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.project.loading).toBe(false));
    await act(async () => {
      await result.current.project.openProject(GZ_2025_RECORD.folderName);
    });
    await waitFor(() => {
      expect(result.current.project.currentProject?.document).toBeTruthy();
    });
    if (!result.current.program.program.chapters[0]?.id) {
      act(() => result.current.program.addChapter());
    }
    const seqBefore =
      result.current.project.currentProject!.document!.motion.actionSequences.length;
    let saved: ReturnType<typeof result.current.program.addCapturedPoseSequence> | undefined;
    act(() => {
      saved = result.current.program.addCapturedPoseSequence({
        objectIds: [1],
        poseForObject: () => null,
      });
    });
    expect(saved).toEqual({ saved: false, reason: "所选物体没有位置数据" });
    expect(result.current.project.currentProject!.document!.motion.actionSequences).toHaveLength(
      seqBefore,
    );
  });
});
