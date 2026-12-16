// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AppMenuPanel } from "@/app/components/ics/app-menu-panel";
import { readPanelFocus } from "@/app/panel/panel-focus";
import { AlignmentChecklistDialog } from "@/app/pages/console/components/drive-debug/alignment-checklist/alignment-checklist-dialog";
import { ProjectMismatchDialog } from "@/app/pages/console/components/system-status/project-mismatch-dialog";

const checklist = vi.hoisted(() => ({
  items: [], state: {}, dialogOpen: true, closeDialog: vi.fn(), confirmAll: vi.fn(), confirmedCount: 0, totalCount: 1,
}));
vi.mock("@/app/pages/console/components/drive-debug/alignment-checklist/alignment-checklist-provider", () => ({
  useAlignmentChecklist: () => checklist,
}));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

function pressReturnKey() {
  expect(readPanelFocus([window]).hasModal).toBe(true);
  fireEvent.keyDown(document.activeElement ?? document, { key: "Escape", code: "Escape" });
}

it("物理对齐清单阻断背景操作，返回只关闭清单", () => {
  render(<AlignmentChecklistDialog />);
  expect(screen.getByRole("dialog", { name: "物理对齐清单" })).toBeTruthy();
  pressReturnKey();
  expect(checklist.closeDialog).toHaveBeenCalledOnce();
  expect(checklist.confirmAll).not.toHaveBeenCalled();
});

it("工程不匹配时返回只取消提示，保持原工程", () => {
  const cancel = vi.fn();
  const close = vi.fn();
  const download = vi.fn();
  render(<ProjectMismatchDialog open onCancel={cancel} onCloseProject={close} onDownload={download} />);
  expect(screen.getByRole("alertdialog", { name: "工程不匹配" })).toBeTruthy();
  pressReturnKey();
  expect(cancel).toHaveBeenCalledOnce();
  expect(close).not.toHaveBeenCalled();
  expect(download).not.toHaveBeenCalled();
});

it("应用菜单接管实体按键，返回只收起菜单", () => {
  const close = vi.fn();
  const save = vi.fn();
  render(<AppMenuPanel open onClose={close} onSaveProject={save} />);
  expect(screen.getByRole("dialog", { name: "应用菜单" })).toBeTruthy();
  pressReturnKey();
  expect(close).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
});
