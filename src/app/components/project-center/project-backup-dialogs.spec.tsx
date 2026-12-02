// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CreateProjectBackupDialog, RestoreProjectBackupDialog } from "./project-backup-dialogs";
import { ProjectRecoveryDialog } from "./project-recovery-dialog";
import { TestPermissionsProvider } from "@/app/auth/permissions";

const actions = vi.hoisted(() => ({
  createProjectBackup: vi.fn(),
  restoreProjectBackup: vi.fn(),
  resolveProjectRecovery: vi.fn(),
  pendingRecovery: {
    point: { id: "p1", createdAt: new Date(2026, 11, 1, 16, 36, 42).toISOString(), draftCount: 1 },
    officialReadable: true,
    busy: false,
  },
}));
vi.mock("@/app/project/use-project", () => ({ useProject: () => actions }));
vi.mock("@/app/auth/use-auth", () => ({ useAuth: () => ({ isAuthenticated: true }) }));
const entry = { historyId: "m1", version: "联排前", date: "2026-12-01 16:36" };
const confirm = vi.fn();

beforeEach(() => {
  vi.stubGlobal("toolAPI", { confirm });
  actions.pendingRecovery.officialReadable = true;
  actions.pendingRecovery.busy = false;
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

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

it("取消覆盖可继续将手动备份恢复为副本", async () => {
  confirm.mockResolvedValue(false);
  render(<RestoreProjectBackupDialog name="测试工程" entry={entry} onClose={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "覆盖原工程" }));
  const asCopy = screen.getByRole("button", { name: "恢复为副本" }) as HTMLButtonElement;
  await waitFor(() => expect(asCopy.disabled).toBe(false));
  expect(actions.restoreProjectBackup).not.toHaveBeenCalled();
  fireEvent.click(asCopy);
  expect(actions.restoreProjectBackup).toHaveBeenCalledWith("测试工程", "m1", true);
});

it("恢复选择只显示上次编辑时间，并按顺序提供三个操作", () => {
  render(<ProjectRecoveryDialog />);
  expect(screen.getByRole("alertdialog", { name: "继续上次编辑？", description: /上次编辑时间\s*2026-12-01 16:36/ })).toBeTruthy();
  expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["继续", "忽略", "取消"]);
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
