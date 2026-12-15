// @vitest-environment jsdom
import { createElement, type ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installMemoryProjectAPI, uninstallMemoryProjectAPI } from "@/app/project/install-memory-project-api";
import type { SafetyGroupConfig } from "@/app/project/project-document-types";
import { ProjectProvider } from "@/app/project/project-provider";
import { GZ_2025_RECORD, SH_BALLET_RECORD } from "@/app/project/test-fixtures";
import { useProject } from "@/app/project/use-project";
import { ProjectStoreProvider, useProjectStore } from "./use-project-store";
import { nextSafetyGroupId, useSafetyGroupSync } from "./safety-group-sync";

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(ProjectProvider, null, createElement(ProjectStoreProvider, null, children));

const write = vi.fn();
const addModel = vi.fn();
const ok = { success: true };
const first: SafetyGroupConfig = { groupId: 1, name: "前区", enable: 1, modelList: [7, 8] };
const second: SafetyGroupConfig = { groupId: 2, name: "侧台", enable: 0, modelList: [7] };
const deletion = { groupId: 1, enable: 0, modelList: [] };
const open = async () => {
  const { result } = renderHook(() => {
    const project = useProject();
    const sync = useSafetyGroupSync(project.currentProject?.id);
    return { store: useProjectStore(), project, sync };
  }, { wrapper });
  await waitFor(() => expect(result.current.project.loading).toBe(false));
  const load = async (folder = GZ_2025_RECORD.folderName) => {
    await act(async () => { await result.current.project.openProject(folder); });
  };
  await load();
  const edit = async (groups: SafetyGroupConfig[]) => {
    await act(async () => {
      const response = result.current.project.runTrackedDocumentUpdate("安全组", doc => ({
        ...doc, setup: { ...doc.setup, safetyGroup: groups },
      }), "project-command");
      expect(response.ok).toBe(true);
    });
  };
  return { result, edit, load };
};

beforeEach(() => {
  installMemoryProjectAPI();
  localStorage.clear();
  write.mockReset().mockResolvedValue(ok);
  addModel.mockReset().mockResolvedValue(ok);
  const succeed = async () => ok;
  window.csocketApi = {
    openProject: succeed, writeSafetyGroupPlc: write,
    addModelWithDefaultValues: addModel, deleteModelPlc: succeed, configureModelParamModel: succeed,
    syncMotorPlc: succeed, configureAxisParamMotor: succeed,
  } as unknown as Window["csocketApi"];
});
afterEach(() => {
  cleanup();
  uninstallMemoryProjectAPI();
  localStorage.clear();
  Reflect.deleteProperty(window, "csocketApi");
});

describe("安全组按工程变更下发", () => {
  it("允许共享成员，只发变更组，单独改名、保存、重开和切工程均不发送", async () => {
    const { result, edit, load } = await open();
    await edit([first]);
    await edit([first, second]);
    expect(write.mock.calls).toEqual([
      [[{ groupId: 1, enable: 1, modelList: [7, 8] }]],
      [[{ groupId: 2, enable: 0, modelList: [7] }]],
    ]);
    const renamed = { ...first, name: "新名称" };
    await edit([renamed, second]);
    await act(async () => { await result.current.project.saveCurrentProject(); });
    await load(SH_BALLET_RECORD.folderName);
    await load();
    expect(result.current.project.currentProject?.document?.setup.safetyGroup).toEqual([renamed, second]);
    expect(write).toHaveBeenCalledTimes(2);
    await edit([{ ...renamed, enable: 0 }, second]);
    expect(write).toHaveBeenLastCalledWith([{ groupId: 1, enable: 0, modelList: [7, 8] }]);
    await act(async () => { result.current.project.undoProjectConfiguration(); });
    expect(write).toHaveBeenLastCalledWith([{ groupId: 1, enable: 1, modelList: [7, 8] }]);
    await act(async () => { result.current.project.redoProjectConfiguration(); });
    expect(write).toHaveBeenCalledTimes(5);
    expect(write).toHaveBeenLastCalledWith([{ groupId: 1, enable: 0, modelList: [7, 8] }]);
  });

  it("删模型更新所有关联组，撤销时等模型创建成功再恢复组", async () => {
    const { result, edit } = await open();
    await edit([first, second]);
    write.mockClear();
    await act(async () => { expect(result.current.store.removeObjects([7]).ok).toBe(true); });
    expect(write).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenCalledWith([{ groupId: 1, enable: 1, modelList: [8] }]);
    expect(write).toHaveBeenCalledWith([{ groupId: 2, enable: 0, modelList: [] }]);
    let complete!: (value: typeof ok) => void;
    addModel.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
    await act(async () => { result.current.project.undoProjectConfiguration(); });
    expect(addModel).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(2);
    await act(async () => { complete(ok); });
    expect(write).toHaveBeenCalledTimes(4);
    expect(write).toHaveBeenCalledWith([{ groupId: 2, enable: 0, modelList: [7] }]);
  });

  it("删除失败保留编号，切工程不会误发，重开后手动重试完成才释放", async () => {
    const { result, edit, load } = await open();
    await edit([first]);
    write.mockResolvedValueOnce({ success: false });
    await edit([]);
    expect(write).toHaveBeenLastCalledWith([deletion]);
    expect(result.current.sync.failedIds).toEqual([1]);
    expect(nextSafetyGroupId([], result.current.sync.pendingIds)).toBe(2);
    await load(SH_BALLET_RECORD.folderName);
    expect(result.current.sync.pendingIds).toEqual([]);
    await load();
    expect(write).toHaveBeenCalledTimes(2);
    expect(result.current.sync.failedIds).toEqual([1]);
    await act(async () => { result.current.sync.retry(1); });
    expect(write).toHaveBeenCalledTimes(3);
    expect(write).toHaveBeenLastCalledWith([deletion]);
    expect(nextSafetyGroupId([], result.current.sync.pendingIds)).toBe(1);
  });

  it("同组串行，过期失败应答不覆盖新配置，不重放已被替代的中间状态", async () => {
    const { result, edit } = await open();
    let complete!: (value: typeof ok) => void;
    write.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
    await edit([first]);
    await edit([{ ...first, enable: 0 }]);
    await edit([{ ...first, modelList: [9] }]);
    expect(write).toHaveBeenCalledTimes(1);
    await act(async () => { complete({ success: false }); });
    expect(write).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenLastCalledWith([{ groupId: 1, enable: 1, modelList: [9] }]);
    expect(result.current.sync.pendingIds).toEqual([]);
  });

  it("新建失败后放弃未保存的工程变更，不会把原来的新建指令误当成删除", async () => {
    const { result, edit, load } = await open();
    write.mockResolvedValueOnce({ success: false });
    await edit([first]);
    expect(result.current.sync.failedIds).toEqual([1]);
    await load(SH_BALLET_RECORD.folderName);
    await load();
    expect(result.current.sync.pendingIds).toEqual([]);
    await act(async () => { result.current.sync.retry(1); });
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("恢复模型失败时保留待同步状态，禁止发送引用未恢复设备的组", async () => {
    const { result, edit } = await open();
    await edit([first]);
    await act(async () => { result.current.store.removeObjects([7]); });
    write.mockClear();
    addModel.mockResolvedValueOnce({ success: false });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await act(async () => { result.current.project.undoProjectConfiguration(); });
      expect(addModel).toHaveBeenCalledOnce();
      expect(write).not.toHaveBeenCalled();
      expect(result.current.sync.failedIds).toEqual([1]);
    } finally {
      error.mockRestore();
    }
  });

  it("主备差异按组发送，重开工程和切换后不会重放旧队列", async () => {
    const { result, load } = await open();
    let complete!: (value: typeof ok) => void;
    write.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
    const receive = async (safetyGroup: SafetyGroupConfig[], reopen = false) => {
      await act(async () => {
        expect(result.current.project.applyRemoteDocument(
          doc => ({ ...doc, setup: { ...doc.setup, safetyGroup } }), { check: true, reopen },
        ).ok).toBe(true);
      });
    };
    await receive([first], true);
    expect(write).not.toHaveBeenCalled();
    await receive([first, second]);
    await receive([first]);
    expect(write).toHaveBeenCalledTimes(1);
    await load(SH_BALLET_RECORD.folderName);
    await act(async () => { complete(ok); });
    expect(write).toHaveBeenCalledTimes(1);
    expect(result.current.sync.pendingIds).toEqual([]);
  });
});
