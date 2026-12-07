// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createPortal } from "react-dom";
import { useState, type ReactNode } from "react";
import type { LogRecord } from "@shared/csocket/operation-log";
import { DisplayDocumentContext } from "@/app/display/display-document";
import { DisplayLengthUnitProvider } from "@/app/project/display-length-unit-provider";
import { SelectionProvider } from "@/app/pages/console/hooks/selection-provider";
import { ControlLayoutProvider, useControlLayout } from "@/app/pages/console/hooks/use-control-layout";
import { LogStreamProvider } from "@/app/pages/console/hooks/use-log-stream";
import { useSelection } from "@/app/pages/console/hooks/use-selection";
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
const modelNames = ["升降台", "转台"];
vi.mock("@/app/pages/console/components/monitor-grid/monitor-grid", () => ({
  MonitorGrid: () => {
    const { select, replaceMotorSelection } = useSelection();
    const { setActiveRightTab } = useControlLayout();
    return <section aria-label="监控表">
      {modelNames.map((name, index) => <button key={name} onClick={() => select(index + 1)}>{name}</button>)}
      <button onClick={() => { replaceMotorSelection([12]); setActiveRightTab("detail"); }}>电机 12</button>
    </section>;
  },
}));
vi.mock("@/app/pages/console/3d/Viz3DProvider", () => ({ useViz3DContext: () => ({ clearMotorSelection: vi.fn() }) }));
vi.mock("@/app/pages/console/components/exec-area/exec-area", () => ({ ExecArea: () => <div>执行器</div> }));
vi.mock("@/app/pages/console/components/program-panel/program-panel", () => ({ ProgramPanel: () => <div>节目</div> }));
vi.mock("@/app/pages/console/components/program-panel/authoring-program-panel", () => ({
  AuthoringProgramPanel: ({ title }: { title: string }) => <div>{title}</div>,
}));
vi.mock("@/app/pages/console/components/action-builder/use-action-builder", () => ({
  useActionBuilder: () => {
    const [liveMode, setLiveMode] = useState(false);
    return { liveMode, setLiveMode };
  },
}));
vi.mock("@/app/pages/console/components/action-builder/editor-dock/editor-dock", () => ({ EditorDock: () => <div>时间轴</div> }));
vi.mock("@/app/pages/console/components/action-builder/content-library/content-library-panel", () => ({ ContentLibraryPanel: () => <div>动作序列库</div> }));
vi.mock("@/app/pages/console/components/action-builder/action-builder-right-sidebar", () => ({
  ActionBuilderRightSidebar: ({ propertiesOnly }: { propertiesOnly?: boolean }) =>
    <div>{propertiesOnly ? "常驻动作属性" : "可切换的动作侧栏"}</div>,
}));
vi.mock("@/app/pages/console/components/right-tab-panel/manual-control-tab/manual-control-tab", () => ({ ManualControlTab: () => <div>手动操作区</div> }));
vi.mock("@/app/pages/console/components/action-builder/right-panel/action-manual-control-tab", () => ({ ActionManualControlTab: () => <div>动作手控区</div> }));
vi.mock("@/app/pages/console/components/right-sidebar/project-structure-panel", () => ({ ProjectStructurePanel: () => <div>工程树</div> }));
vi.mock("@/app/pages/console/components/right-sidebar/property-panel", () => ({ PropertySection: () => <div>搭建属性</div> }));
vi.mock("@/app/pages/console/components/RightSidebar", () => ({ RightSidebar: () => <div>设备调试</div> }));
vi.mock("@/app/pages/console/components/right-tab-panel/manual-control-tab/manual-control-panel", () => ({ ManualControlPanel: () => <div>手动控制面板</div> }));
vi.mock("@/app/pages/console/hooks/use-rules", () => ({ RulesProvider: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/app/project/use-project", () => ({
  useProject: () => ({ currentProject: { id: 1, document: { setup: {
    controlledObjects: [{ id: 1 }, { id: 2 }],
    scene: { groups: [{ id: "opening", name: "开场组", objectIds: [2] }] },
  } } } }),
}));
vi.mock("@/app/pages/console/hooks/use-project-store", () => ({
  useProjectStore: () => ({ objects: [], motors: [{ id: 12, productModel: "M1", plcId: 1, busNo: 0 }] }),
}));
vi.mock("@/app/pages/console/hooks/use-controlled-objects", () => ({
  useControlledObjects: () => ({ getById: (id: number) => ({ descriptor: { name: modelNames[id - 1], dimensions: [] } }) }),
}));
vi.mock("@/app/pages/console/hooks/use-program", () => ({ useProgram: () => ({ program: { chapters: [] } }) }));
vi.mock("@/app/pages/console/components/right-tab-panel/detail-tab/use-axis-detail-samples", () => ({
  useAxisDetailSamples: () => ({ samples: new Map(), now: 0 }),
}));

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
  const rendered = render(view("control"), {
    wrapper: ({ children }) => (
      <ControlLayoutProvider><SelectionProvider><DisplayLengthUnitProvider>{children}</DisplayLengthUnitProvider></SelectionProvider></ControlLayoutProvider>
    ),
  });
  const left = within(rendered.container);
  const right = within(roots.get("workspace")!);
  const lower = within(roots.get("panel")!);
  const leftLog = left.getByRole("region", { name: "运行日志" });
  expect(left.queryByRole("tab", { name: /^(位置|速度|负载|告警|详情)$/ })).toBeNull();
  expect(leftLog.previousElementSibling).toBe(left.getByRole("region", { name: "监控表" }));
  expect(leftLog.parentElement?.nextElementSibling?.tagName).toBe("CANVAS");
  expect(right.queryByRole("region", { name: "运行日志" })).toBeNull();
  expect(within(right.getByRole("region", { name: "节目列表" })).getByText("节目")).toBeTruthy();
  const faders = right.getByText("执行器");
  expect(right.queryByLabelText("当前通道状态")).toBeNull();
  for (const label of ["物理板子交互反馈", "虚轴 1、2、3", "timeCode", "规则引擎"]) {
    expect(right.getByText(label)).toBeTruthy();
  }
  expect(right.getByRole("tab", { name: "快捷分组", selected: true })).toBeTruthy();
  fireEvent.click(right.getByRole("tab", { name: "安全组" }));
  const safetyGroups = within(right.getByRole("tabpanel", { name: "安全组" }));
  expect(safetyGroups.getByText("安全组列表")).toBeTruthy();
  expect(safetyGroups.queryByRole("button")).toBeNull();
  fireEvent.click(right.getByRole("tab", { name: "快捷分组" }));
  expect(right.getByText("执行器")).toBe(faders);
  expect(lower.getByText("手动操作区")).toBeTruthy();
  expect(lower.queryByRole("tab", { name: "参数表" })).toBeNull();
  fireEvent.click(lower.getByRole("tab", { name: "详情" }));
  expect(lower.getByText("请在监控网格或 3D 中选择物体或电机")).toBeTruthy();
  fireEvent.click(right.getByRole("button", { name: "开场组（1）" }));
  expect(lower.getByText(/显示 转台 /)).toBeTruthy();
  fireEvent.click(lower.getByRole("tab", { name: "手控" }));
  fireEvent.click(left.getByRole("button", { name: "电机 12" }));
  expect(lower.getByRole("tab", { name: "详情", selected: true })).toBeTruthy();
  expect(lower.getByRole("heading", { name: "监控详情" })).toBeTruthy();
  fireEvent.click(left.getByRole("button", { name: "升降台" }));
  expect(lower.getByText("模型信息")).toBeTruthy();
  expect(lower.getByText(/显示 升降台 /)).toBeTruthy();
  fireEvent.click(lower.getByRole("tab", { name: "手控" }));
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
  expect(lower.getByRole("tab", { name: "详情", selected: true })).toBeTruthy();
  expect(lower.queryByRole("tab", { name: "手控" })).toBeNull();
  expect(within(leftLog).queryByText("演出工程已加载")).toBeNull();
  expect(within(leftLog).getByText("轴 02 报警")).toBeTruthy();

  mode = "rehearsal";
  rendered.rerender(view("sequences"));
  expect(left.queryByRole("tab", { name: /^(位置|速度|负载|告警|详情)$/ })).toBeNull();
  const monitor = left.getByRole("region", { name: "监控表" });
  expect(Array.from(monitor.parentElement!.children)).toEqual([monitor]);
  expect(within(right.getByRole("region", { name: "节目列表" })).getByText("节目列表")).toBeTruthy();
  expect(right.getByText("动作序列库")).toBeTruthy();
  expect(right.getByText("时间轴")).toBeTruthy();
  expect(right.getByText("常驻动作属性")).toBeTruthy();
  expect(right.queryByText("动作手控区")).toBeNull();
  expect(lower.getByRole("tab", { name: "详情", selected: true })).toBeTruthy();
  expect(lower.getByText(/显示 升降台 /)).toBeTruthy();
  fireEvent.click(left.getByRole("button", { name: "转台" }));
  expect(lower.getByText(/显示 转台 /)).toBeTruthy();
  expect(lower.queryByText(/显示 升降台 /)).toBeNull();
  fireEvent.click(lower.getByRole("tab", { name: "手控" }));
  expect(lower.getByText("动作手控区")).toBeTruthy();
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
