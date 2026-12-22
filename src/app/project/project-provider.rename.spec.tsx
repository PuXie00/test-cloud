// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installMemoryProjectAPI, uninstallMemoryProjectAPI } from "./install-memory-project-api";
import { ProjectProvider } from "./project-provider";
import { getStoredCurrentFolderName } from "./project-storage";
import { GZ_2025_RECORD, SH_BALLET_RECORD } from "./test-fixtures";
import { useProject } from "./use-project";

const toast = vi.hoisted(() => ({ warning: vi.fn(), success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const OLD = GZ_2025_RECORD.folderName;
const openOnController = vi.fn(async (_items: { projectPath: string }[]) => ({ ok: true, data: { success: true } }));
const wrapper = ({ children }: { children: ReactNode }) => createElement(ProjectProvider, null, children);

beforeEach(() => {
  installMemoryProjectAPI();
  window.csocketApi = { openProject: openOnController } as unknown as Window["csocketApi"];
});
afterEach(() => {
  cleanup();
  uninstallMemoryProjectAPI();
  vi.clearAllMocks();
});

const renderOpened = async () => {
  const { result } = renderHook(() => useProject(), { wrapper });
  await waitFor(() => expect(result.current.loading).toBe(false));
  await act(async () => { await result.current.openProject(OLD); });
  openOnController.mockClear();
  return result;
};
const folders = (result: { current: ReturnType<typeof useProject> }) =>
  result.current.projects.map((project) => project.folderName).sort();

it("renames the open project in place and reopens it under the new folder", async () => {
  const result = await renderOpened();
  act(() => {
    result.current.runTrackedDocumentUpdate("改组", (document) => ({
      ...document, setup: { ...document.setup, scene: { groups: [{ id: "g", name: "灯架", objectIds: [] }] } },
    }));
  });
  await act(async () => { await result.current.saveCurrentProject(); });
  const { setup } = result.current.currentProject!.document!;

  await act(async () => { await result.current.renameProject(OLD, " 首演版 "); });
  expect(result.current.currentProject).toMatchObject({ id: GZ_2025_RECORD.id, name: "首演版", folderName: "首演版" });
  expect(result.current.currentProject?.document?.meta.name).toBe("首演版");
  expect(result.current.currentProject?.document?.setup).toBe(setup);
  expect(result.current.canUndo).toBe(true);
  expect(result.current.isDirty).toBe(false);
  expect(folders(result)).toEqual(["首演版", SH_BALLET_RECORD.folderName].sort());
  expect(getStoredCurrentFolderName()).toBe("首演版");
  expect(openOnController.mock.calls).toEqual([[[{ projectPath: "/tmp/Project/首演版" }]]]);

  await act(async () => { await result.current.saveCurrentProject(); });
  await act(async () => { await result.current.refreshProjects(); });
  expect(folders(result)).toEqual(["首演版", SH_BALLET_RECORD.folderName].sort());
});

it("renames another project without disturbing the open one", async () => {
  const result = await renderOpened();
  await act(async () => { await result.current.renameProject(SH_BALLET_RECORD.folderName, "芭蕾"); });
  expect(folders(result)).toEqual([OLD, "芭蕾"].sort());
  expect(result.current.currentProject?.folderName).toBe(OLD);
  expect(openOnController).not.toHaveBeenCalled();
});

it("refuses to rename the open project while it is unsaved, running or the name is taken", async () => {
  const result = await renderOpened();
  const failure = async (name: string) => {
    let reason: unknown;
    await act(async () => { await result.current.renameProject(OLD, name).catch((err: unknown) => { reason = err; }); });
    return (reason as Error | undefined)?.message;
  };
  expect(await failure(SH_BALLET_RECORD.folderName)).toContain("工程已存在");

  act(() => result.current.setRunningSequenceIds(new Set([1])));
  expect(await failure("首演版")).toContain("请先停止正在运行的动作");
  act(() => result.current.setRunningSequenceIds(new Set()));

  act(() => {
    result.current.runTrackedDocumentUpdate("改组", (document) => ({
      ...document, setup: { ...document.setup, scene: { groups: [{ id: "g", name: "灯架", objectIds: [] }] } },
    }));
  });
  expect(await failure("首演版")).toContain("请先保存当前工程");
  expect(result.current.currentProject?.folderName).toBe(OLD);
  expect(result.current.isDirty).toBe(true);
  expect(openOnController).not.toHaveBeenCalled();
});
