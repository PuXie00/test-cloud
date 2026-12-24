// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CreateProjectBackupDialog, RestoreProjectVersionDialog } from "./project-backup-dialogs";
import { ProjectRecoveryDialog } from "./project-recovery-dialog";
import { TestPermissionsProvider } from "@/app/auth/permissions";
import { ProjectIpcError } from "@/app/project/project-ipc";
import { GZ_2025_RECORD } from "@/app/project/test-fixtures";
import type { ProjectRecord, ProjectVersionEntry } from "@/app/project/project-types";

const actions = vi.hoisted(() => ({
  createProjectBackup: vi.fn(),
  currentProject: null,
  openProject: vi.fn(),
  restoreProjectBackup: vi.fn(),
  restoreVersion: vi.fn(),
  restoreUnopenableVersion: vi.fn(),
  resolveProjectRecovery: vi.fn(),
  pendingRecovery: {
    point: { id: "p1", createdAt: new Date(2026, 11, 1, 16, 36, 42).toISOString(), draftCount: 1 },
    officialReadable: true,
    busy: false,
  },
}));
vi.mock("@/app/project/use-project", () => ({ useProject: () => actions }));
vi.mock("@/app/auth/use-auth", () => ({ useAuth: () => ({ isAuthenticated: true }) }));
const entry: ProjectVersionEntry = {
  kind: "manual", historyId: "m1", version: "联排前", date: "2026-12-24 18:52",
  createdAt: new Date(2026, 11, 24, 18, 52).toISOString(),
};

beforeEach(() => {
  actions.pendingRecovery.officialReadable = true;
  actions.pendingRecovery.busy = false;
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it("当前编辑版本可以留空名称备份，无须先保存", async () => {
  const close = vi.fn();
  render(<CreateProjectBackupDialog name="测试工程" onClose={close} />);
  const input = screen.getByRole("textbox", { name: "备份名称（选填）" });
  expect(input.getAttribute("placeholder")).toBe("备份名称（选填）");
  expect(screen.queryByText("备份名称（选填）")).toBeNull();
  expect(screen.queryByText("测试工程")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "创建备份" }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(actions.createProjectBackup).toHaveBeenCalledWith("测试工程", undefined);
});

const restoreDialog = (patch: Partial<ProjectRecord> = {}, version: ProjectVersionEntry = entry) => {
  const close = vi.fn();
  render(<RestoreProjectVersionDialog project={{ ...GZ_2025_RECORD, folderName: "测试工程", name: "测试工程", ...patch }}
    entry={version} onClose={close} />);
  return close;
};
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

it("恢复手动备份：写明恢复到哪一刻，点一次「恢复」就完成", async () => {
  const close = restoreDialog();
  expect(screen.getByRole("alertdialog", {
    name: "恢复到该版本",
    description: /将工程「测试工程」恢复到「2026年12月24日 星期四 18:52」的版本「联排前」。\s*当前版本会先自动备份。/,
  })).toBeTruthy();
  click("恢复");
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(actions.restoreProjectBackup.mock.calls).toEqual([["测试工程", "m1", false]]);
});

it("只有取消和恢复两个按钮，取消不恢复", () => {
  const close = restoreDialog();
  expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["取消", "恢复"]);
  click("取消");
  expect(close).toHaveBeenCalledOnce();
  expect(actions.restoreProjectBackup).not.toHaveBeenCalled();
});

it("恢复失败时原因留在弹窗里，可以再试", async () => {
  actions.restoreProjectBackup.mockRejectedValueOnce(new Error("请先停止正在运行的动作"));
  const close = restoreDialog();
  click("恢复");
  expect((await screen.findByRole("alert")).textContent).toBe("请先停止正在运行的动作");
  expect(close).not.toHaveBeenCalled();
  click("恢复");
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
});

it("工程打不开时，说明会新建副本，按钮不变", async () => {
  const close = restoreDialog({ compat: "invalid" });
  expect(screen.getByRole("alertdialog", { name: "恢复为副本", description: /无法直接恢复，.*新建一个副本，原工程不变/ })).toBeTruthy();
  expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["取消", "恢复"]);
  click("恢复");
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(actions.restoreProjectBackup.mock.calls).toEqual([["测试工程", "m1", true]]);
});

it("恢复时才发现原工程盖不回去：改为新建副本，再点一次恢复", async () => {
  actions.restoreProjectBackup.mockRejectedValueOnce(new ProjectIpcError("RECOVERY_CONFLICT", "原工程无法覆盖，可恢复为副本"));
  const close = restoreDialog();
  click("恢复");
  await screen.findByRole("alertdialog", { name: "恢复为副本" });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(close).not.toHaveBeenCalled();
  click("恢复");
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(actions.restoreProjectBackup.mock.calls).toEqual([["测试工程", "m1", false], ["测试工程", "m1", true]]);
});

it.each([
  ["未打开的工程先打开再恢复", {}, true],
  ["打不开的工程直接恢复", { compat: "too-new" as const }, false],
])("旧版历史恢复到原工程：%s", async (_, patch, opens) => {
  const close = restoreDialog(patch, { ...entry, kind: undefined });
  click("恢复");
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(actions.openProject).toHaveBeenCalledTimes(opens ? 1 : 0);
  if (opens) expect(actions.restoreVersion).toHaveBeenCalledWith("m1");
  else expect(actions.restoreUnopenableVersion).toHaveBeenCalledWith("测试工程", "m1");
});

it("恢复选择只显示上次编辑时间，并提供三个操作", () => {
  render(<ProjectRecoveryDialog />);
  expect(screen.getByRole("alertdialog", { name: "继续上次编辑？", description: /上次编辑时间\s*2026-12-01 16:36/ })).toBeTruthy();
  expect(screen.getAllByRole("button")).toHaveLength(3);
  expect(screen.queryByText(/草稿|副本|工程保存/)).toBeNull();
});

it.each([
  ["继续", "resume"],
  ["忽略", "open"],
  ["取消", "cancel"],
] as const)("点击「%s」只触发对应的恢复选择", async (button, action) => {
  render(<ProjectRecoveryDialog />);
  fireEvent.click(screen.getByRole("button", { name: button }));
  await waitFor(() => expect(actions.resolveProjectRecovery).toHaveBeenCalledWith(action));
  expect(actions.resolveProjectRecovery).toHaveBeenCalledOnce();
});

it("已保存工程损坏时禁用忽略，仍可继续", () => {
  actions.pendingRecovery.officialReadable = false;
  render(<ProjectRecoveryDialog />);
  const ignore = screen.getByRole("button", { name: "忽略", description: "已保存的工程无法打开" }) as HTMLButtonElement;
  expect(ignore.disabled).toBe(true);
  fireEvent.click(ignore);
  expect(actions.resolveProjectRecovery).not.toHaveBeenCalled();
  expect((screen.getByRole("button", { name: "继续" }) as HTMLButtonElement).disabled).toBe(false);
});

it("无工程文件管理权限时禁用继续，仍可忽略或取消", () => {
  render(<TestPermissionsProvider permissions={[]}><ProjectRecoveryDialog /></TestPermissionsProvider>);
  const resume = screen.getByRole("button", { name: "继续", description: "需要工程文件管理权限" }) as HTMLButtonElement;
  expect(resume.disabled).toBe(true);
  fireEvent.click(resume);
  expect(actions.resolveProjectRecovery).not.toHaveBeenCalled();
  expect((screen.getByRole("button", { name: "忽略" }) as HTMLButtonElement).disabled).toBe(false);
  expect((screen.getByRole("button", { name: "取消" }) as HTMLButtonElement).disabled).toBe(false);
});

it("工程恢复进行中显示进度并禁止再次选择", () => {
  actions.pendingRecovery.busy = true;
  render(<ProjectRecoveryDialog />);
  const opening = screen.getByRole("button", { name: "正在打开…" }) as HTMLButtonElement;
  expect(opening.disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "忽略" }));
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(actions.resolveProjectRecovery).not.toHaveBeenCalled();
});
