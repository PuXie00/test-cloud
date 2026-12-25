// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isSingleFrame } from "@/app/project/action-sequence/single-frame-shape";
import { ProjectProvider } from "@/app/project/project-provider";
import { installMemoryProjectAPI, uninstallMemoryProjectAPI } from "@/app/project/install-memory-project-api";
import { GZ_2025_RECORD } from "@/app/project/test-fixtures";
import { useProject } from "@/app/project/use-project";
import { ProgramProvider } from "@/app/pages/console/hooks/use-program";
import { ProjectStoreProvider } from "@/app/pages/console/hooks/use-project-store";
import { ActionBuilderProvider } from "./action-builder-context";
import { useActionBuilder } from "./use-action-builder";

const toasts = vi.hoisted(() => ({ warning: vi.fn(), success: vi.fn(), info: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast: toasts }));

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(ProjectProvider, null, createElement(ProjectStoreProvider, null,
    createElement(ProgramProvider, null, createElement(ActionBuilderProvider, null, children))));

const open = async () => {
  const { result } = renderHook(() => ({ builder: useActionBuilder(), project: useProject() }), { wrapper });
  await waitFor(() => expect(result.current.project.loading).toBe(false));
  await act(async () => { await result.current.project.openProject(GZ_2025_RECORD.folderName); });
  await waitFor(() => expect(result.current.project.currentProject?.document).toBeTruthy());
  const builder = () => result.current.builder;
  act(() => builder().handleCreateSequence([]));
  const add = (objectId: number, atMs: number, v1: number) => act(() => {
    builder().handleInsertTimelineBlock({ id: `p-${objectId}-${atMs}`, kind: "pose", objectId, atMs, pose: { v1 } });
  });
  const single = () => isSingleFrame(builder().sequence);
  return { builder, add, single, saved: () => result.current.project.currentProject!.document!.motion.actionSequences.find((item) => item.id === builder().selectedSequenceId)! };
};
/** 提示里的「撤销」 */
const undoFromToast = () => (toasts.warning.mock.calls.at(-1)![1] as { action: { onClick: () => void } }).action.onClick();

describe("动作页自动判断单帧", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    installMemoryProjectAPI();
    const ok = async () => ({ ok: true as const, data: { success: true as const } });
    window.csocketApi = {
      openProject: ok, addModelWithDefaultValues: ok, modifyModelType: ok, configureModelParamModel: ok, deleteModelPlc: ok,
    } as unknown as Window["csocketApi"];
  });
  afterEach(() => {
    uninstallMemoryProjectAPI();
    Reflect.deleteProperty(window, "csocketApi");
  });

  it("每台只有起始帧就是单帧，加了第二个位姿就是多帧，删回去又是单帧；保存时说明是单帧", async () => {
    const { builder, add, single, saved } = await open();
    add(7, 0, 100);
    expect(single()).toBe(true);
    act(() => builder().handleSave());
    expect(toasts.success).toHaveBeenLastCalledWith(`已保存单帧「${builder().sequence!.name}」，节目列表已更新`);
    // 判断只看位姿，工程里不多存东西
    expect(saved()).not.toHaveProperty("singleFrame");

    add(7, 4000, 110);
    expect(single()).toBe(false);
    act(() => builder().handleSave());
    expect(toasts.success).toHaveBeenLastCalledWith(`已保存「${builder().sequence!.name}」，节目列表已更新`);
    act(() => builder().handleBlockDelete("p-7-4000"));
    expect(single()).toBe(true);
  });

  it("多帧照常编：第一步都在同一时刻，加第二个位姿时不打扰", async () => {
    const { builder, single } = await open();
    act(() => builder().handleCreatePose([7, 8], 0));
    act(() => builder().handleCreatePose([7, 8], 5000));
    expect(builder().sequence!.blocks).toHaveLength(4);
    expect(single()).toBe(false);
    expect(toasts.warning).not.toHaveBeenCalled();
  });

  it("各台先后出发的单帧加了第二个位姿：说明时刻的意思变了，可以直接撤销", async () => {
    const { builder, add, single } = await open();
    add(7, 0, 100);
    add(8, 100_000, 200);
    act(() => builder().handleCreatePose([8], 120_000));
    expect(single()).toBe(false);
    expect(toasts.warning).toHaveBeenLastCalledWith(
      expect.stringMatching(/^「.+」有了第二个位姿，改按多帧走，各台不再先后出发$/), expect.objectContaining({ action: expect.anything() }),
    );
    act(() => undoFromToast());
    expect(single()).toBe(true);
    expect(builder().sequence!.blocks).toHaveLength(2);

    // 之后又改过就不能一下撤到底，免得丢掉后来的修改
    act(() => builder().handleCreatePose([8], 120_000));
    act(() => builder().handleCreatePose([9], 0));
    act(() => undoFromToast());
    expect(toasts.info).toHaveBeenLastCalledWith("之后还有修改，请用撤销逐步恢复");
    expect(single()).toBe(false);
  });

  it("加指令也变成多帧，同样提示", async () => {
    const { builder, add, single } = await open();
    add(7, 0, 100);
    add(8, 5000, 200);
    act(() => builder().handleCreateSetEnabled([7], true));
    expect(single()).toBe(false);
    expect(toasts.warning).toHaveBeenLastCalledWith("加了指令，改按多帧走，各台不再先后出发", expect.anything());
  });

  it("改走到起始帧的速度：变成多帧后就是默认过渡", async () => {
    const { builder, add } = await open();
    add(7, 0, 100);
    const rates = { speed: 20, acceleration: 10 };
    act(() => { builder().handleMoveRatesChange("p-7-0", { v1: rates }); });
    add(7, 4000, 110);
    expect(builder().sequence!.transitionDefaultsByObject).toEqual({ 7: rates });
  });

  it("各台出发时间不同的单帧不能被引用，同一时刻出发的可以", async () => {
    const { builder, add } = await open();
    add(7, 0, 100);
    add(8, 5000, 200);
    act(() => builder().handleSave());
    const staggered = builder().sequence!;
    act(() => builder().handleCreateSequence([]));
    act(() => { expect(builder().handleInsertSequenceRef(staggered.id)).toBe(false); });
    expect(toasts.warning).toHaveBeenLastCalledWith(`「${staggered.name}」是单帧，各台出发时间不同，不能引用`);
    const parent = builder().selectedSequenceId!;
    act(() => builder().handleSequenceSelect(staggered.id));
    act(() => builder().handleMoveTimelineBlock("p-8-5000", 0));
    act(() => builder().handleSave());
    act(() => builder().handleSequenceSelect(parent));
    act(() => { expect(builder().handleInsertSequenceRef(staggered.id)).toBe(true); });
  });
});
