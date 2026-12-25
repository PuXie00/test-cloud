// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from "vitest";
import type { ProjectAPI } from "@/types/electron";
import type { ProjectRecoveryAPI } from "@shared/project/recovery";
import { installMemoryProjectAPI, uninstallMemoryProjectAPI } from "./install-memory-project-api";
import { historyToVersionEntries } from "./project-ipc";
import { ProjectProvider } from "./project-provider";
import { formatVersionMoment } from "./project-utils";
import { GZ_2025_RECORD } from "./test-fixtures";
import { useProject } from "./use-project";

const NAME = GZ_2025_RECORD.folderName;
const wrapper = ({ children }: { children: ReactNode }) => createElement(ProjectProvider, null, children);
const backup = vi.fn();
let api: ProjectAPI;
let restoreHistory: MockInstance<ProjectAPI["restoreHistory"]>;

beforeEach(() => {
  api = installMemoryProjectAPI();
  backup.mockResolvedValue({ ok: true, data: {} });
  api.recovery = { latest: async () => ({ ok: true, data: null }), backup } as unknown as ProjectRecoveryAPI;
  restoreHistory = vi.spyOn(api, "restoreHistory").mockImplementation(async () => {
    const opened = await api.open({ name: NAME });
    return opened.ok ? { ok: true, data: opened.data.document } : opened;
  });
  window.csocketApi = {
    openProject: async () => ({ ok: true, data: { success: true } }),
  } as unknown as Window["csocketApi"];
});
afterEach(() => {
  cleanup();
  uninstallMemoryProjectAPI();
  vi.clearAllMocks();
});

const renderOpened = async () => {
  const { result } = renderHook(() => useProject(), { wrapper });
  await waitFor(() => expect(result.current.loading).toBe(false));
  await act(async () => { await result.current.openProject(NAME); });
  return result;
};
const edit = (result: { current: ReturnType<typeof useProject> }) => act(() => {
  result.current.runTrackedDocumentUpdate("改组", (document) => ({
    ...document, setup: { ...document.setup, scene: { groups: [{ id: "g", name: "灯架", objectIds: [] }] } },
  }));
});

it("恢复旧版历史前，先把没保存的修改另存一份", async () => {
  const result = await renderOpened();
  edit(result);
  expect(result.current.isDirty).toBe(true);
  await act(async () => { await result.current.restoreVersion("h1"); });
  expect(backup).toHaveBeenCalledOnce();
  expect(backup.mock.calls[0][0]).toMatchObject({
    name: NAME, label: "恢复前备份", capture: { document: { setup: { scene: { groups: [{ name: "灯架" }] } } } },
  });
  expect(backup.mock.invocationCallOrder[0]).toBeLessThan(restoreHistory.mock.invocationCallOrder[0]);
  expect(result.current.isDirty).toBe(false);
});

it("没有未保存的修改时不多备份", async () => {
  const result = await renderOpened();
  await act(async () => { await result.current.restoreVersion("h1"); });
  expect(backup).not.toHaveBeenCalled();
  expect(restoreHistory).toHaveBeenCalledOnce();
});

it("备份没成功就不恢复，修改还在", async () => {
  backup.mockResolvedValue({ ok: false, code: "RECOVERY_FAILED", message: "磁盘已满" });
  const result = await renderOpened();
  edit(result);
  await act(async () => { await expect(result.current.restoreVersion("h1")).rejects.toThrow("磁盘已满"); });
  expect(restoreHistory).not.toHaveBeenCalled();
  expect(result.current.isDirty).toBe(true);
});

it("动作运行中不恢复", async () => {
  const result = await renderOpened();
  act(() => result.current.setRunningSequenceIds(new Set([1])));
  await act(async () => { await expect(result.current.restoreVersion("h1")).rejects.toThrow("请先停止正在运行的动作"); });
  expect(restoreHistory).not.toHaveBeenCalled();
});

it("版本列表：时间都到分钟，旧版自动备份显示中文名", () => {
  const at = new Date(2026, 11, 24, 18, 52);
  const createdAt = at.toISOString();
  expect(historyToVersionEntries([
    { id: "a", label: "auto-before-restore", createdAt },
    { id: "b", label: "联排前", createdAt, kind: "manual", draftCount: 2 },
  ])).toEqual([
    { version: "恢复前备份", date: "2026-12-24 18:52", createdAt, historyId: "a" },
    { version: "联排前", date: "2026-12-24 18:52", createdAt, historyId: "b", kind: "manual", draftCount: 2 },
  ]);
  expect(formatVersionMoment(at)).toBe("2026年12月24日 星期四 18:52");
});
