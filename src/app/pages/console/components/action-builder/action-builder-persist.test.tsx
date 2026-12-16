// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { ProjectProvider } from "@/app/project/project-provider";
import {
  installMemoryProjectAPI,
  uninstallMemoryProjectAPI,
} from "@/app/project/install-memory-project-api";
import { nextNewSequenceName } from "@/app/project/action-sequence/sequence-name";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import { GZ_2025_RECORD } from "@/app/project/test-fixtures";
import { ActionBuilderProvider } from "./action-builder-context";
import { useActionBuilder } from "./use-action-builder";
import { ProgramProvider, useProgram } from "@/app/pages/console/hooks/use-program";
import { ProjectStoreProvider, useProjectStore } from "@/app/pages/console/hooks/use-project-store";
import { useProject } from "@/app/project/use-project";

const referencedObjectNumericId = 7;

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
      createElement(
        ProgramProvider,
        null,
        createElement(ActionBuilderProvider, null, children),
      ),
    ),
  );

const renderBuilderProjectAndStore = () =>
  renderHook(
    () => ({
      builder: useActionBuilder(),
      program: useProgram(),
      store: useProjectStore(),
      project: useProject(),
    }),
    { wrapper },
  );

const openFixtureProject = async (
  result: ReturnType<typeof renderBuilderProjectAndStore>["result"],
) => {
  await waitFor(() => expect(result.current.project.loading).toBe(false));
  await act(async () => {
    await result.current.project.openProject(GZ_2025_RECORD.folderName);
  });
  await waitFor(() => {
    expect(result.current.project.currentProject?.document).toBeTruthy();
  });
};

describe("ActionBuilderProvider / ProgramProvider document persist", () => {
  beforeEach(() => {
    installMemoryProjectAPI();
    stubCsocketOpenProject();
  });

  afterEach(() => {
    uninstallMemoryProjectAPI();
    delete window.csocketApi;
  });

  it("handleCreateSequence does not persist positionCues on the document", async () => {
    const { result } = renderBuilderProjectAndStore();
    await openFixtureProject(result);

    const before = result.current.builder.sequences.length;

    act(() => {
      result.current.builder.handleCreateSequence([]);
    });

    expect(result.current.builder.sequences.length).toBe(before + 1);
    expect(result.current.project.currentProject?.document?.motion).not.toHaveProperty(
      "positionCues",
    );
  });

  it("handleDeleteSequence removes the selected sequence and program refs", async () => {
    const { result } = renderBuilderProjectAndStore();
    await openFixtureProject(result);

    act(() => result.current.builder.handleCreateSequence([]));
    const keepId = result.current.builder.selectedSequenceId!;
    act(() => result.current.builder.handleCreateSequence([]));
    const deleteId = result.current.builder.selectedSequenceId!;
    expect(deleteId).not.toBe(keepId);

    act(() => {
      result.current.builder.handleProgramItemInsert("ch-01", {
        kind: "sequence",
        refId: deleteId,
      });
    });
    expect(
      result.current.project.currentProject!.document!.motion.programs.some((program) =>
        program.chapters.some((chapter) =>
          chapter.items.some((item) => item.kind === "sequence" && item.refId === deleteId),
        ),
      ),
    ).toBe(true);

    act(() => result.current.builder.handleDeleteSequence());

    expect(result.current.builder.lastPersistError).toBeNull();
    expect(result.current.builder.sequences.some((sequence) => sequence.id === deleteId)).toBe(
      false,
    );
    expect(result.current.builder.selectedSequenceId).toBe(keepId);
    const document = result.current.project.currentProject!.document!;
    expect(document.motion.actionSequences.some((sequence) => sequence.id === deleteId)).toBe(
      false,
    );
    expect(
      document.motion.programs.some((program) =>
        program.chapters.some((chapter) =>
          chapter.items.some((item) => item.kind === "sequence" && item.refId === deleteId),
        ),
      ),
    ).toBe(false);
  });

  it("supports adding a pose to the selected sequence", async () => {
    const { result } = renderBuilderProjectAndStore();
    await openFixtureProject(result);
    const objectId =
      result.current.project.currentProject?.document?.setup.controlledObjects[0]?.id;
    expect(objectId).toBeTruthy();

    act(() => result.current.builder.handleCreateSequence([]));
    const sequenceId = result.current.builder.selectedSequenceId;
    expect(sequenceId).toBeTruthy();
    const poseCountBefore =
      result.current.builder.sequences.find((item) => item.id === sequenceId)?.blocks.filter(
        (block) => block.kind === "pose",
      ).length ?? 0;

    act(() => result.current.builder.handleCreatePose([objectId!]));
    expect(
      result.current.builder.sequences
        .find((item) => item.id === sequenceId)
        ?.blocks.filter((block) => block.kind === "pose").length,
    ).toBe(poseCountBefore + 1);
  });

  it("默认过渡只修改序列草稿，支持撤销、重做、保存和清除自定义参数", async () => {
    const { result } = renderBuilderProjectAndStore();
    await openFixtureProject(result);
    const objectId = referencedObjectNumericId;
    act(() => result.current.builder.handleCreateSequence([]));
    act(() => result.current.builder.handleCreatePose([objectId]));
    const id = result.current.builder.sequence!.id;
    const document = () => result.current.project.currentProject!.document!;
    const saved = () => document().motion.actionSequences.find((entry) => entry.id === id)!;
    const setupBefore = structuredClone(document().setup);
    const current = () => result.current.builder.sequence!.transitionDefaultsByObject?.[objectId];
    const resolved = resolveActionSequence(result.current.builder.sequence!);
    const rates = result.current.builder.getTransitionDefaults(resolved, objectId)!;
    expect(rates.defaults).toMatchObject({ speed: 50, acceleration: 25 });
    const value = { speed: 35, acceleration: 18 };
    const change = (next?: typeof value) => result.current.builder.handleTransitionDefaultsChange(objectId, next);
    act(() => {
      expect(change({ ...value, speed: 0 })).toBe(false);
      expect(change({ ...value, acceleration: rates.limits.acceleration + 1 })).toBe(false);
      expect(change(value)).toBe(true);
    });
    expect(current()).toEqual(value);
    expect(saved().transitionDefaultsByObject).toBeUndefined();
    act(() => { result.current.builder.handleUndoEdit(); });
    expect(current()).toBeUndefined();
    act(() => { result.current.builder.handleRedoEdit(); });
    expect(current()).toEqual(value);
    act(() => result.current.builder.handleSave());
    expect(saved().transitionDefaultsByObject?.[objectId]).toEqual(value);
    act(() => { change(); });
    expect(current()).toBeUndefined();
    expect(saved().transitionDefaultsByObject?.[objectId]).toEqual(value);
    act(() => result.current.builder.handleSave());
    expect(saved().transitionDefaultsByObject).toBeUndefined();
    expect(document().setup).toEqual(setupBefore);
  });

  it("clears setup history after an independent sequence edit", async () => {
    const { result } = renderBuilderProjectAndStore();
    await openFixtureProject(result);
    act(() => result.current.store.addObjectFromShape("cube"));
    expect(result.current.project.canUndo).toBe(true);
    act(() => result.current.builder.handleCreateSequence([]));
    expect(result.current.project.canUndo).toBe(false);
  });

  it("clears setup history after a program edit", async () => {
    const { result } = renderBuilderProjectAndStore();
    await openFixtureProject(result);
    act(() => result.current.store.addObjectFromShape("cube"));
    expect(result.current.project.canUndo).toBe(true);
    const chapterId = result.current.program.program.chapters[0]!.id;
    act(() => result.current.program.renameChapter(chapterId, "边界章节"));
    expect(result.current.project.canUndo).toBe(false);
    expect(result.current.project.documentRevision.origin).toBe("program");
  });

  it("does not reset ActionBuilder local interaction on own-origin motion persist", async () => {
    const { result } = renderBuilderProjectAndStore();
    await openFixtureProject(result);
    act(() => result.current.builder.handleCreateSequence([]));
    const firstSequenceId = result.current.builder.selectedSequenceId!;
    act(() => result.current.builder.handleCreateSequence([]));
    const secondSequenceId = result.current.builder.selectedSequenceId!;
    act(() => {
      result.current.builder.handleSequenceSelect(firstSequenceId);
    });
    const objectId =
      result.current.project.currentProject?.document?.setup.controlledObjects[0]?.id;
    act(() => {
      result.current.builder.handleCreatePose([objectId!]);
    });
    expect(result.current.builder.selectedSequenceId).toBe(firstSequenceId);
    expect(result.current.builder.sequences.find((item) => item.id === secondSequenceId)?.blocks).toEqual(
      [],
    );
  });

  it("does not reset Program chapter selection on own-origin program persist", async () => {
    const { result } = renderBuilderProjectAndStore();
    await openFixtureProject(result);
    act(() => result.current.program.setCurrentChapter("ch-02"));
    act(() => result.current.program.renameChapter("ch-02", "高潮改"));
    expect(result.current.program.currentChapterId).toBe("ch-02");
    expect(result.current.program.program.chapters.find((ch) => ch.id === "ch-02")?.name).toBe(
      "高潮改",
    );
  });

  it("renames only the chapter in the requested program when two programs reuse a chapter ID", async () => {
    const { result } = renderBuilderProjectAndStore();
    await openFixtureProject(result);
    const initial = result.current.project.currentProject!.document!.motion.programs[0]!;
    const chapter = initial.chapters[0]!;
    act(() => {
      result.current.project.updateCurrentDocument((document) => ({
        ...document,
        motion: {
          ...document.motion,
          programs: [...document.motion.programs, { ...initial, id: "encore", name: "返场" }],
        },
      }), "program");
    });
    act(() => {
      expect(result.current.builder.handleChapterRename("encore", chapter.id, "  返场第一章 ")).toBe(true);
    });
    const programs = result.current.project.currentProject!.document!.motion.programs;
    expect(programs.find((program) => program.id === initial.id)?.chapters[0]).toEqual(chapter);
    expect(programs.find((program) => program.id === "encore")?.chapters[0]).toEqual({
      ...chapter,
      name: "返场第一章",
    });
  });

  it("rehydrates ActionBuilder when Program writes motion with program origin", async () => {
    const { result } = renderBuilderProjectAndStore();
    await openFixtureProject(result);
    const before = result.current.builder.sequences.length;
    const chapterId = result.current.program.program.chapters[0]!.id;
    act(() => result.current.program.addSequence(chapterId));
    expect(result.current.project.documentRevision.origin).toBe("program");
    expect(result.current.builder.sequences.length).toBe(before + 1);
    const motionAfter = result.current.project.currentProject!.document!.motion;
    const revisionAfter = result.current.project.documentRevision.value;
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.project.currentProject!.document!.motion).toBe(motionAfter);
    expect(result.current.project.documentRevision.value).toBe(revisionAfter);
    expect(result.current.project.documentRevision.origin).toBe("program");
  });

  it("rehydrates Program when ActionBuilder writes motion with motion origin", async () => {
    const { result } = renderBuilderProjectAndStore();
    await openFixtureProject(result);
    act(() => {
      result.current.builder.handleCreateSequence([]);
    });
    const localSequenceId = result.current.builder.selectedSequenceId!;
    const objectId =
      result.current.project.currentProject?.document?.setup.controlledObjects[0]?.id;
    act(() => {
      result.current.builder.handleCreatePose([objectId!]);
    });
    expect(result.current.project.documentRevision.origin).toBe("motion");
    expect(
      result.current.builder.sequences
        .find((item) => item.id === localSequenceId)
        ?.blocks.some((block) => block.kind === "pose"),
    ).toBe(true);
    const motionAfter = result.current.project.currentProject!.document!.motion;
    const revisionAfter = result.current.project.documentRevision.value;
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.project.currentProject!.document!.motion).toBe(motionAfter);
    expect(result.current.project.documentRevision.value).toBe(revisionAfter);
    expect(result.current.project.documentRevision.origin).toBe("motion");
  });

  it("refreshes timelineObjects on setup add/rename/delete without rewriting motion", async () => {
    const { result } = renderBuilderProjectAndStore();
    await openFixtureProject(result);

    act(() => {
      result.current.builder.handleCreateSequence([]);
      result.current.builder.handleObjectSelect(referencedObjectNumericId);
    });
    const localSequenceId = result.current.builder.selectedSequenceId!;
    act(() => {
      result.current.builder.handleSequenceSelect(localSequenceId);
    });

    const motionBeforeAdd = result.current.project.currentProject!.document!.motion;
    const revisionBeforeAdd = result.current.project.documentRevision.value;
    act(() => result.current.store.addObjectFromShape("cube"));
    expect(result.current.project.documentRevision.origin).toBe("setup");
    expect(result.current.project.currentProject!.document!.motion).toBe(motionBeforeAdd);
    expect(result.current.project.documentRevision.value).toBeGreaterThan(revisionBeforeAdd);
    const addedId = result.current.store.objects.at(-1)!.id;
    expect(result.current.builder.timelineObjects.some((object) => object.id === addedId)).toBe(
      true,
    );
    expect(result.current.builder.selectedSequenceId).toBe(localSequenceId);

    const motionBeforeRename = result.current.project.currentProject!.document!.motion;
    const revisionBeforeRename = result.current.project.documentRevision.value;
    act(() => result.current.store.updateObject(referencedObjectNumericId, { name: "升降灯架-改名" }));
    expect(result.current.project.documentRevision.origin).toBe("setup");
    expect(result.current.project.currentProject!.document!.motion).toBe(motionBeforeRename);
    expect(result.current.project.documentRevision.value).toBeGreaterThan(revisionBeforeRename);
    expect(
      result.current.builder.timelineObjects.find((object) => object.id === referencedObjectNumericId)
        ?.name,
    ).toBe("升降灯架-改名");
    expect(result.current.builder.selectedSequenceId).toBe(localSequenceId);

    act(() => result.current.builder.handleObjectsSelect([referencedObjectNumericId, addedId]));
    const revisionBeforeDelete = result.current.project.documentRevision.value;
    act(() => result.current.store.removeObject(addedId));
    expect(result.current.project.documentRevision.origin).toBe("project-command");
    expect(result.current.project.documentRevision.value).toBeGreaterThan(revisionBeforeDelete);
    expect(result.current.builder.timelineObjects.some((object) => object.id === addedId)).toBe(
      false,
    );
    expect(result.current.builder.selectedObjectIds).toEqual([referencedObjectNumericId]);
    expect(result.current.builder.selectedSequenceId).toBe(localSequenceId);

    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.project.documentRevision.value).toBeGreaterThan(revisionBeforeDelete);
    expect(result.current.project.documentRevision.origin).toBe("project-command");
  });

  it("rehydrates sequences after project-command, undo, and redo without persisting back", async () => {
    const { result } = renderBuilderProjectAndStore();
    await openFixtureProject(result);
    const sequenceId = 41;
    act(() => {
      result.current.project.updateCurrentDocument(
        (document) => ({
          ...document,
          motion: {
            ...document.motion,
            actionSequences: [
              ...document.motion.actionSequences,
              {
                id: sequenceId,
                name: "跨域序列",
                trajectoryMode: false,
                blocks: [
                  {
                    id: "cascade-pose",
                    kind: "pose" as const,
                    objectId: referencedObjectNumericId,
                    atMs: 1000,
                    pose: { v1: 100, v2: 0, v3: 0 },
                  },
                ],
                segments: [],
              },
            ],
          },
        }),
        "motion",
      );
    });
    act(() => {
      result.current.project.runTrackedDocumentUpdate(
        "模拟跨域命令",
        (document) => ({
          ...document,
          motion: {
            ...document.motion,
            actionSequences: document.motion.actionSequences.map((sequence) =>
              sequence.id === sequenceId
                ? {
                    ...sequence,
                    blocks: sequence.blocks.filter(
                      (block) =>
                        !(block.kind === "pose" && block.objectId === referencedObjectNumericId),
                    ),
                  }
                : sequence,
            ),
          },
        }),
        "project-command",
      );
    });
    const afterCommandMotion =
      result.current.project.currentProject!.document!.motion;
    expect(
      result.current.builder.sequences
        .find((sequence) => sequence.id === sequenceId)
        ?.blocks.some(
          (block) => block.kind === "pose" && block.objectId === referencedObjectNumericId,
        ),
    ).toBe(false);

    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.project.currentProject!.document!.motion).toBe(afterCommandMotion);

    act(() => result.current.project.undoProjectConfiguration());
    expect(
      result.current.builder.sequences
        .find((sequence) => sequence.id === sequenceId)
        ?.blocks.some(
          (block) => block.kind === "pose" && block.objectId === referencedObjectNumericId,
        ),
    ).toBe(true);

    act(() => result.current.project.redoProjectConfiguration());
    expect(
      result.current.builder.sequences
        .find((sequence) => sequence.id === sequenceId)
        ?.blocks.some(
          (block) => block.kind === "pose" && block.objectId === referencedObjectNumericId,
        ),
    ).toBe(false);
  });

  it("rehydrates Program chapter refs after same-length project-command motion change", async () => {
    const { result } = renderBuilderProjectAndStore();
    await openFixtureProject(result);
    act(() => {
      result.current.project.runTrackedDocumentUpdate(
        "同长度改名",
        (document) => ({
          ...document,
          motion: {
            ...document.motion,
            programs: document.motion.programs.map((program) => ({
              ...program,
              chapters: program.chapters.map((chapter) =>
                chapter.id === "ch-01" ? { ...chapter, name: "第一章-同长" } : chapter,
              ),
            })),
          },
        }),
        "project-command",
      );
    });
    expect(result.current.program.program.chapters.find((ch) => ch.id === "ch-01")?.name).toBe(
      "第一章-同长",
    );
  });

  it("keeps local projection unchanged when non-tracked persist is rejected", async () => {
    const { result } = renderBuilderProjectAndStore();
    await openFixtureProject(result);
    const cueCount = result.current.builder.sequences.length;
    const chapterName = result.current.program.program.chapters[0]!.name;

    act(() => {
      result.current.project.beginTrackedEdit("field:x", "修改 X");
    });

    act(() => {
      result.current.builder.handleCreateSequence([]);
    });
    expect(result.current.builder.sequences.length).toBe(cueCount);
    expect(result.current.builder.lastPersistError).toMatch(/活动事务/);

    act(() => {
      result.current.program.renameChapter("ch-01", "不应落地");
    });
    expect(result.current.program.program.chapters[0]!.name).toBe(chapterName);
    expect(result.current.program.lastPersistError).toMatch(/活动事务/);
  });

  it("同一动作的两次出场各有备注，跨通道移动、换序和重开后仍对应各自的条目", async () => {
    const { result } = renderBuilderProjectAndStore();
    await openFixtureProject(result);
    const { id: programId, chapters, note: programNote } = result.current.program.program;
    const chapterId = chapters[0]!.id;
    act(() => result.current.builder.handleCreateSequence([]));
    const refId = result.current.builder.selectedSequenceId!;
    act(() => result.current.builder.handleProgramItemInsert(chapterId, { kind: "sequence", refId, channelIndex: 5 }, 0));
    act(() => result.current.builder.handleProgramItemInsert(chapterId, { kind: "sequence", refId, channelIndex: 5 }, 1));
    const firstNote = "第一次出场";
    const secondNote = "返场\n等场务确认";
    const controlChapter = () => result.current.program.program.chapters.find((ch) => ch.id === chapterId)!;
    const builderChapter = () => result.current.builder.programs.find((p) => p.id === programId)!
      .children!.find((ch) => ch.id === chapterId)!;

    act(() => { result.current.builder.handleProgramItemNoteChange(programId, chapterId, 0, refId, firstNote); });
    expect(controlChapter().items.slice(0, 2).map((item) => item.note)).toEqual([firstNote, undefined]);
    act(() => { result.current.program.setProgramItemNote(programId, chapterId, 1, refId, secondNote); });
    expect(builderChapter().children!.slice(0, 2).map((item) => item.note)).toEqual([firstNote, secondNote]);
    const ids = controlChapter().items.slice(0, 2).map((item) => item.entryId);
    expect(new Set(ids).size).toBe(2);
    expect(ids.every(Boolean)).toBe(true);
    act(() => result.current.program.setItemRunOptions(chapterId, 1, { reverse: true }, ids[1]));
    // 按下“移动”后行序可能刷新；确认时仍移动同一出场条目。
    act(() => result.current.builder.handleProgramItemMove(chapterId, 0, 0, 7, programId, ids[1]));
    act(() => {
      expect(result.current.builder.handleProgramItemNoteChange(programId, chapterId, 0, refId, "错位修改", ids[0])).toBe(false);
      expect(result.current.program.setProgramItemNote(programId, chapterId, 0, refId, "错位修改", ids[0])).toBe(false);
    });
    act(() => { expect(result.current.builder.handleChannelNoteChange(programId, chapterId, 7, "候场信号")).toBe(true); });
    act(() => { result.current.program.renameChapter(chapterId, "换景准备"); });

    await act(async () => { await result.current.project.saveCurrentProject(); });
    await act(async () => { await result.current.project.closeProject(); });
    await openFixtureProject(result);

    expect(controlChapter().name).toBe("换景准备");
    expect(controlChapter().channelNotes?.[7]).toBe("候场信号");
    expect(controlChapter().items.slice(0, 2).map((item) => item.channelIndex)).toEqual([7, 5]);
    expect(controlChapter().items.slice(0, 2).map((item) => item.runOptions?.reverse)).toEqual([true, undefined]);
    expect(controlChapter().items.slice(0, 2).map((item) => item.entryId)).toEqual(ids.reverse());
    expect(controlChapter().items.slice(0, 2).map((item) => item.note)).toEqual([secondNote, firstNote]);
    expect(builderChapter().children!.slice(0, 2).map((item) => item.note)).toEqual([secondNote, firstNote]);
    act(() => { result.current.program.setProgramItemNote(programId, chapterId, 0, refId, ""); });
    expect(builderChapter().children!.slice(0, 2).map((item) => item.note)).toEqual([undefined, firstNote]);
    expect(result.current.program.program.note).toBe(programNote);
    expect(result.current.builder.sequences.find((seq) => seq.id === refId)?.note).toBeUndefined();
  });

  it("编排页保存动作备注时不会覆盖尚未显示的远端动作序列更新", async () => {
    const { result } = renderBuilderProjectAndStore();
    await openFixtureProject(result);
    const { id, chapters } = result.current.program.program;
    const chapterId = chapters[0]!.id;
    act(() => result.current.builder.handleCreateSequence([]));
    const refId = result.current.builder.selectedSequenceId!;
    act(() => result.current.builder.handleProgramItemInsert(chapterId, { kind: "sequence", refId }, 0));
    const saveNote = () => result.current.builder.handleProgramItemNoteChange(id, chapterId, 0, refId, "等灯光");

    act(() => {
      const remoteUpdate = result.current.project.applyRemoteDocument((document) => ({
        ...document,
        motion: {
          ...document.motion,
          actionSequences: document.motion.actionSequences.map((sequence) =>
            sequence.id === refId ? { ...sequence, name: "远端重命名" } : sequence
          ),
        },
      }), { check: true });
      expect(remoteUpdate.ok).toBe(true);
      expect(saveNote()).toBe(false);
    });

    act(() => { expect(saveNote()).toBe(true); });
    const motion = result.current.project.getCurrentDocument()!.motion;
    expect(motion.actionSequences.find((sequence) => sequence.id === refId)?.name).toBe("远端重命名");
    expect(motion.programs[0]?.chapters[0]?.items[0]?.note).toBe("等灯光");
  });

  it("Program addSequence persists ActionSequenceConfig and a program ref", async () => {
    const { result } = renderBuilderProjectAndStore();
    await openFixtureProject(result);
    const chapterId = result.current.program.program.chapters[0]!.id;
    const beforeIds = new Set(
      result.current.project.currentProject!.document!.motion.actionSequences.map(
        (sequence) => sequence.id,
      ),
    );

    act(() => {
      result.current.program.addSequence(chapterId);
    });

    expect(result.current.program.lastPersistError).toBeNull();
    const document = result.current.project.currentProject!.document!;
    const created = document.motion.actionSequences.find(
      (sequence) => !beforeIds.has(sequence.id),
    );
    const expectedName = nextNewSequenceName(
      document.motion.actionSequences
        .filter((sequence) => beforeIds.has(sequence.id))
        .map((sequence) => sequence.name),
    );
    expect(created).toMatchObject({
      name: expectedName,
      trajectoryMode: false,
      loop: false,
      blocks: [],
      segments: [],
    });
    expect(created).not.toHaveProperty("initialPoses");
    expect(created?.id).toEqual(expect.any(Number));
    const programItem = result.current.program.program.chapters
      .find((chapter) => chapter.id === chapterId)
      ?.items.find(
        (item) => item.kind === "sequence" && item.sequence.id === created!.id,
      );
    expect(programItem).toMatchObject({
      kind: "sequence",
      sequence: { id: created!.id, name: expectedName },
    });
    expect(
      document.motion.programs.some((program) =>
        program.chapters.some((chapter) =>
          chapter.items.some(
            (item) => item.kind === "sequence" && item.refId === created!.id,
          ),
        ),
      ),
    ).toBe(true);
  });
});
