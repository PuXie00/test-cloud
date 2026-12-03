// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createPortal } from "react-dom";
import type { ReactNode } from "react";
import type { LogRecord } from "@shared/csocket/operation-log";
import { DisplayDocumentContext } from "@/app/display/display-document";
import { LogStreamProvider } from "@/app/pages/console/hooks/use-log-stream";
import { TripleConsoleContent } from "@/app/pages/console/components/triple-display/triple-console-content";

const roots = new Map<string, HTMLElement>();
let mode = "rehearsal";
let locked = false;
vi.mock("@/app/display/console-displays", () => ({
  ConsoleDisplayPortal: ({ role, children }: { role: string; children: ReactNode }) => {
    const root = roots.get(role)!;
    return createPortal(<DisplayDocumentContext.Provider value={root.ownerDocument}>{children}</DisplayDocumentContext.Provider>, root);
  },
}));
vi.mock("@/app/auth/use-auth", () => ({ useAuth: () => ({ isAuthenticated: true }) }));
vi.mock("@/app/pages/console/components/login-overlay/console-login-context", () => ({ useConsoleLogin: () => ({ switchUserOpen: false }) }));
vi.mock("@/app/pages/console/hooks/use-console-mode", () => ({ useConsoleMode: () => ({ mode, isLocked: locked }) }));
vi.mock("@/app/pages/console/3d/viewport-slot-context", () => ({ ViewportSlot: () => <canvas aria-label="舞台" /> }));
vi.mock("@/app/pages/console/components/monitor-grid/monitor-grid", () => ({ MonitorGrid: () => <div>监控表</div> }));
vi.mock("@/app/pages/console/components/triple-display/channel-readings", () => ({ ChannelReadings: () => <div>当前通道</div> }));
vi.mock("@/app/pages/console/components/exec-area/exec-area", () => ({ ExecArea: () => <div>执行器</div> }));
vi.mock("@/app/pages/console/components/program-panel/program-panel", () => ({ ProgramPanel: () => <div>节目</div> }));
vi.mock("@/app/pages/console/components/action-builder/use-action-builder", () => ({ useActionBuilder: () => ({ liveMode: false }) }));
vi.mock("@/app/pages/console/components/action-builder/editor-dock/editor-dock", () => ({ EditorDock: () => <div>时间轴</div> }));
vi.mock("@/app/pages/console/components/action-builder/content-library/content-library-panel", () => ({ ContentLibraryPanel: () => <div>动作序列库</div> }));
vi.mock("@/app/pages/console/components/action-builder/action-builder-right-sidebar", () => ({ ActionBuilderRightSidebar: () => <div>动作属性</div> }));
vi.mock("@/app/pages/console/components/right-tab-panel/manual-control-tab/manual-control-tab", () => ({ ManualControlTab: () => <div>手动操作区</div> }));
vi.mock("@/app/pages/console/components/triple-display/action-parameter-table", () => ({ ActionParameterTable: () => <div>动作参数列表</div> }));
vi.mock("@/app/pages/console/components/right-sidebar/project-structure-panel", () => ({ ProjectStructurePanel: () => <div>工程树</div> }));
vi.mock("@/app/pages/console/components/right-sidebar/property-panel", () => ({ PropertySection: () => <div>搭建属性</div> }));
vi.mock("@/app/pages/console/components/RightSidebar", () => ({ RightSidebar: () => <div>设备调试</div> }));
vi.mock("@/app/pages/console/components/right-tab-panel/manual-control-tab/manual-control-panel", () => ({ ManualControlPanel: () => <div>手动控制面板</div> }));
vi.mock("@/app/pages/console/hooks/use-rules", () => ({ RulesProvider: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/app/pages/console/hooks/use-selection", () => ({ useSelection: () => ({ multiSelectedIds: [], multiSelectedMotorIds: [] }) }));
vi.mock("@/app/pages/console/hooks/use-project-store", () => ({ useProjectStore: () => ({}) }));

afterEach(() => {
  cleanup();
  document.querySelectorAll("iframe").forEach((frame) => frame.remove());
  roots.clear();
  vi.unstubAllGlobals();
  locked = false;
  mode = "rehearsal";
});

const expectAuxiliaryScreensWithoutChrome = () => {
  for (const root of roots.values()) {
    expect(root.querySelector("header")).toBeNull();
    expect(root.querySelector("footer")).toBeNull();
    expect(root.querySelector("[data-console-all-stop]")).toBeNull();
    expect(within(root).queryByRole("button", { name: "总停止" })).toBeNull();
  }
};

it("keeps the log on the left, routes each workflow to its auxiliary screens and blocks them while locked", () => {
  for (const role of ["workspace", "panel"]) {
    const frame = document.body.appendChild(document.createElement("iframe"));
    roots.set(role, frame.contentDocument!.body);
  }
  let push!: (event: { success: boolean; data: LogRecord[] }) => void;
  vi.stubGlobal("csocketApi", { onLog: (listener: typeof push) => { push = listener; return () => {}; } });
  const view = (activeNav: "control" | "sequences" | "devices") => (
    <LogStreamProvider><TripleConsoleContent activeNav={activeNav} isShow={mode === "show"}
      devicesTab="structure" onDevicesTabChange={() => {}} /></LogStreamProvider>
  );
  const rendered = render(view("control"));
  const left = within(rendered.container);
  const right = within(roots.get("workspace")!);
  const lower = within(roots.get("panel")!);
  const leftLog = left.getByRole("region", { name: "运行日志" });
  expect(left.queryByRole("tab", { name: /^(位置|速度|负载|告警|详情)$/ })).toBeNull();
  expect(leftLog.previousElementSibling).toBe(left.getByText("监控表"));
  expect(leftLog.parentElement?.nextElementSibling?.tagName).toBe("CANVAS");
  expect(right.queryByRole("region", { name: "运行日志" })).toBeNull();
  expect(right.getByText("执行器")).toBeTruthy();
  expect(lower.getByText("手动操作区")).toBeTruthy();
  expectAuxiliaryScreensWithoutChrome();

  act(() => push({ success: true, data: [
    { id: "1", timestamp: 1000, category: "system", level: "info", message: "演出工程已加载" },
    { id: "2", timestamp: 2000, category: "axisAlarm", level: "error", message: "轴 02 报警" },
  ] }));
  expect(within(leftLog).getByText("演出工程已加载")).toBeTruthy();
  fireEvent.click(within(leftLog).getByRole("button", { name: "实时" }));
  expect(within(leftLog).getByRole("button", { name: "暂停" }).getAttribute("aria-pressed")).toBe("false");
  mode = "show";
  rendered.rerender(view("control"));
  expect(within(leftLog).queryByText("演出工程已加载")).toBeNull();
  expect(within(leftLog).getByText("轴 02 报警")).toBeTruthy();

  mode = "rehearsal";
  rendered.rerender(view("sequences"));
  expect(left.queryByRole("tab", { name: /^(位置|速度|负载|告警|详情)$/ })).toBeNull();
  const monitor = left.getByText("监控表");
  expect(Array.from(monitor.parentElement!.children)).toEqual([monitor]);
  expect(right.getByText("时间轴")).toBeTruthy();
  expect(lower.getByText("动作参数列表")).toBeTruthy();
  expectAuxiliaryScreensWithoutChrome();
  rendered.rerender(view("devices"));
  expect(left.getByText("工程树")).toBeTruthy();
  expect(right.getByText("设备调试")).toBeTruthy();
  expect(lower.getByText("搭建属性")).toBeTruthy();
  expectAuxiliaryScreensWithoutChrome();
  locked = true;
  rendered.rerender(view("devices"));
  for (const root of roots.values()) {
    const main = root.querySelector("main")!;
    expect(main.inert).toBe(true);
    expect(main.getAttribute("aria-hidden")).toBe("true");
    expect(within(root).getByRole("status").textContent).toContain("已锁屏");
    const shortcut = vi.fn();
    main.addEventListener("keydown", shortcut);
    fireEvent.keyDown(main, { key: "Enter" });
    expect(shortcut).not.toHaveBeenCalled();
  }
  expectAuxiliaryScreensWithoutChrome();
});
