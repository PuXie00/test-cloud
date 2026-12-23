// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createPortal } from "react-dom";
import { useState, type ReactNode } from "react";
import type { LogRecord } from "@shared/csocket/operation-log";
import type { PermissionId } from "@shared/auth/permissions";
import { TestPermissionsProvider } from "@/app/auth/permissions";
import { DisplayDocumentContext } from "@/app/display/display-document";
import { DisplayLengthUnitProvider } from "@/app/project/display-length-unit-provider";
import { clearObjectClipboard } from "@/app/pages/console/3d/object-clipboard";
import { useSceneObjectClipboard } from "@/app/pages/console/3d/use-scene-object-edit-actions";
import { SelectionProvider } from "@/app/pages/console/hooks/selection-provider";
import { ControlLayoutProvider, useControlLayout } from "@/app/pages/console/hooks/use-control-layout";
import { LogStreamProvider } from "@/app/pages/console/hooks/use-log-stream";
import { useSelection } from "@/app/pages/console/hooks/use-selection";
import type { BuildDebugInspection } from "@/app/pages/console/components/build-debug/use-build-inspection";
import type { RightPanelTab } from "@/app/pages/console/components/RightSidebar";
import { TripleConsoleContent } from "@/app/pages/console/components/triple-display/triple-console-content";
import { panel } from "@/app/panel/panel-events";

vi.mock("@/app/panel/panel-motion", () => ({
  usePanelMotion: () => ({ axes: [62, -38, 24].map(value => ({ value, running: false, enabled: false })) }),
}));

const roots = new Map<string, HTMLElement>();
let mode = "rehearsal";
let locked = false;
let motionLock: string | null = null;
const edit = vi.hoisted(() => ({
  undo: vi.fn(() => ({ ok: true })),
  redo: vi.fn(() => ({ ok: true })),
  save: vi.fn(),
  clone: vi.fn(() => [{ id: 3 }]),
}));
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
    return { liveMode, setLiveMode, sequence: null, selection: null, selectedObjectIds: [] };
  },
}));
vi.mock("@/app/pages/console/components/action-builder/editor-dock/editor-dock", () => ({ EditorDock: () => <div>时间轴</div> }));
vi.mock("@/app/pages/console/components/action-builder/content-library/content-library-panel", () => ({ ContentLibraryPanel: () => <div>动作序列库</div> }));
vi.mock("@/app/pages/console/components/action-builder/action-builder-right-sidebar", () => ({
  ActionBuilderRightSidebar: ({ propertiesOnly }: { propertiesOnly?: boolean }) =>
    <div>{propertiesOnly ? "常驻动作属性" : "可切换的动作侧栏"}</div>,
}));
vi.mock("@/app/pages/console/components/right-tab-panel/manual-control-tab/manual-control-tab", () => ({
  ManualControlTab: ({ background = false }: { background?: boolean }) => <div data-testid="manual" hidden={background}>手动操作区</div>,
}));
vi.mock("@/app/pages/console/components/action-builder/right-panel/live-edit", () => ({
  useLiveCapture: () => ({ live: { kind: "none" } }),
}));
vi.mock("@/app/pages/console/components/right-sidebar/project-structure-panel", () => ({ ProjectStructurePanel: () => <div>工程树</div> }));
vi.mock("@/app/pages/console/components/right-sidebar/property-panel", () => ({
  PropertySection: () => {
    const { treeFocus } = useSelection();
    return <section aria-label="属性">搭建属性 {treeFocus?.id}</section>;
  },
}));
vi.mock("@/app/pages/console/hooks/use-save-project", () => ({ useSaveProject: () => edit.save }));
vi.mock("@/app/pages/console/hooks/axis-motion", () => ({
  useAxisMotionLocks: () => ({ setup: motionLock }),
  useSetupEditState: () => ({ readOnly: false }),
}));
vi.mock("@/app/pages/console/components/right-sidebar/config-wizard/config-wizard-panel", () => ({
  ConfigWizardPanel: () => <div>向导步骤</div>,
}));
vi.mock("@/app/pages/console/components/right-sidebar/rules-panel", () => ({ RulesPanel: () => <div>规则列表</div> }));
vi.mock("@/app/pages/console/components/build-debug/build-debug-motor-list", () => ({
  BuildDebugMotorList: ({ inspection }: { inspection?: BuildDebugInspection }) => (
    <button onClick={() => inspection?.inspect({ kind: "motor", id: 12 })}>设备调试</button>
  ),
}));
vi.mock("@/app/pages/console/components/build-debug/build-debug-bar", () => ({
  BuildDebugBar: ({ layout, mainActions }: { layout?: string; mainActions?: ReactNode }) =>
    <div>{layout === "panel" ? "实轴操作区" : "单屏调试栏"}{mainActions}</div>,
}));
vi.mock("@/app/pages/console/components/right-tab-panel/manual-control-tab/manual-control-panel", () => ({
  ManualControlPanel: ({ mainActions }: { mainActions?: ReactNode }) => <div>手动控制面板{mainActions}</div>,
}));
vi.mock("@/app/pages/console/hooks/use-rules", () => ({ RulesProvider: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/app/project/use-project", () => ({
  useProject: () => ({
    canUndo: true, canRedo: true, undoProjectConfiguration: edit.undo, redoProjectConfiguration: edit.redo,
    currentProject: { id: 1, document: { setup: {
    controlledObjects: [{ id: 1, controlType: 2 }, { id: 2, controlType: 4 }],
    scene: { groups: [{ id: "opening", name: "开场组", objectIds: [2] }] },
    safetyGroup: [{ groupId: 1, name: "主舞台", enable: 1, modelList: [1] }],
  } } } }),
}));
vi.mock("@/app/pages/console/hooks/use-project-store", () => ({
  useProjectStore: () => ({
    objects: [{ id: 1, name: "升降台", axes: [], position: { x: 10, y: 20, z: 30 } }], cloneObjectsAt: edit.clone,
    motors: [{ id: 12, productModel: "M1", plcId: 1, busNo: 0 }],
  }),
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
  motionLock = null;
  clearObjectClipboard();
  vi.clearAllMocks();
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

const mountScreens = () => {
  for (const role of ["workspace", "panel"]) {
    const frame = document.body.appendChild(document.createElement("iframe"));
    roots.set(role, frame.contentDocument!.body);
  }
  return { right: within(roots.get("workspace")!), lower: within(roots.get("panel")!) };
};

it("搭建只在有调试权限时展示实轴操作，有手控权限也不会显示物体手控", () => {
  const { right, lower } = mountScreens();
  const view = (...permissions: PermissionId[]) => (
    <TestPermissionsProvider permissions={["build.view", ...permissions]}>
      <SelectionProvider>
        <TripleConsoleContent activeNav="devices" isShow={false} devicesTab="structure" onDevicesTabChange={vi.fn()} />
      </SelectionProvider>
    </TestPermissionsProvider>
  );
  const rendered = render(view());
  const inspector = right.getByRole("region", { name: "属性" });
  expect(right.getByText("规则列表")).toBeTruthy();
  expect(lower.queryByRole("tab")).toBeNull();
  rendered.rerender(view("build.edit", "control.manual"));
  expect(right.getByRole("tab", { name: "配置向导", selected: true })).toBeTruthy();
  expect(lower.queryByText("实轴操作区")).toBeNull();
  expect(lower.queryByText("手动控制面板")).toBeNull();
  expect(lower.queryByRole("button", { name: "保存" })).toBeNull();
  expect(lower.getByRole("button", { name: "撤销" })).toBeTruthy();
  rendered.rerender(view("build.debug"));
  expect(right.getByRole("region", { name: "属性" })).toBe(inspector);
  expect(right.getByText("设备调试")).toBeTruthy();
  expect(lower.getByText("实轴操作区")).toBeTruthy();
  expect(lower.queryByRole("tab")).toBeNull();
  expect(lower.queryByRole("button", { name: "撤销" })).toBeNull();
  expect(lower.queryByRole("button", { name: "粘贴" })).toBeNull();
});

it("下屏使用工程历史和保存，和左屏共用场景物体剪贴板，遵守轴运动锁", () => {
  const { right, lower } = mountScreens();
  const Scene = () => {
    const { select, multiSelectedIds } = useSelection();
    const { copySelection, canPaste } = useSceneObjectClipboard();
    return <>
      <button onClick={() => select(1)}>选升降台</button>
      <button onClick={copySelection}>画布复制</button>
      <output>{multiSelectedIds.join(",")}{canPaste && " 可粘贴"}</output>
    </>;
  };
  const view = () => (
    <SelectionProvider>
      <Scene />
      <TripleConsoleContent activeNav="devices" isShow={false} devicesTab="debug" onDevicesTabChange={vi.fn()} />
    </SelectionProvider>
  );
  const rendered = render(view());
  const left = within(rendered.container);
  const button = (name: string) => lower.getByRole<HTMLButtonElement>("button", { name });
  expect(button("复制").disabled).toBe(true);
  expect(button("粘贴").disabled).toBe(true);
  fireEvent.click(left.getByText("选升降台"));
  fireEvent.click(button("复制"));
  expect(left.getByText("1 可粘贴")).toBeTruthy();
  act(() => clearObjectClipboard());
  expect(button("粘贴").disabled).toBe(true);
  fireEvent.click(left.getByText("画布复制"));
  fireEvent.click(right.getByText("设备调试"));
  expect(button("复制").disabled).toBe(true);
  fireEvent.click(button("粘贴"));
  expect(edit.clone).toHaveBeenCalledWith([expect.objectContaining({ id: 1 })], [{ x: 1010, y: 20, z: 30 }]);
  expect(left.getByText("3 可粘贴")).toBeTruthy();
  fireEvent.click(button("撤销"));
  fireEvent.click(button("重做"));
  fireEvent.click(button("保存"));
  expect(edit.undo).toHaveBeenCalledOnce();
  expect(edit.redo).toHaveBeenCalledOnce();
  expect(edit.save).toHaveBeenCalledOnce();
  motionLock = "轴运动中";
  rendered.rerender(view());
  for (const label of ["撤销", "重做", "粘贴"]) expect(button(label).disabled).toBe(true);
});

it("keeps the log on the left, routes each workflow to its auxiliary screens and blocks them while locked", () => {
  const { right, lower } = mountScreens();
  let push!: (event: { success: boolean; data: LogRecord[] }) => void;
  vi.stubGlobal("csocketApi", { onLog: (listener: typeof push) => { push = listener; return () => {}; } });
  const Console = ({ activeNav }: { activeNav: "control" | "sequences" | "devices" }) => {
    const [devicesTab, setTab] = useState<RightPanelTab>("structure");
    const { toggleMonitorPanel } = useControlLayout();
    return <LogStreamProvider>
      {activeNav === "control" && <button onClick={toggleMonitorPanel}>切换监控</button>}
      <TripleConsoleContent activeNav={activeNav} isShow={mode === "show"}
      devicesTab={devicesTab} onDevicesTabChange={setTab} /></LogStreamProvider>;
  };
  const view = (activeNav: "control" | "sequences" | "devices") => <Console activeNav={activeNav} />;
  const rendered = render(view("control"), {
    wrapper: ({ children }) => (
      <ControlLayoutProvider><SelectionProvider><DisplayLengthUnitProvider>{children}</DisplayLengthUnitProvider></SelectionProvider></ControlLayoutProvider>
    ),
  });
  const left = within(rendered.container);
  const leftLog = left.getByRole("region", { name: "运行日志" });
  expect(left.queryByRole("tab", { name: /^(位置|速度|负载|告警|详情)$/ })).toBeNull();
  expect(leftLog.previousElementSibling).toBe(left.getByRole("region", { name: "监控表" }));
  expect(leftLog.parentElement?.nextElementSibling?.tagName).toBe("CANVAS");
  expect(right.queryByRole("region", { name: "运行日志" })).toBeNull();
  expect(within(right.getByRole("region", { name: "节目列表" })).getByText("节目")).toBeTruthy();
  const faders = right.getByText("执行器");
  expect(right.queryByLabelText("当前通道状态")).toBeNull();
  const timecode = right.getByRole("region", { name: "时码" });
  expect(within(timecode).getByText("--:--:--:--")).toBeTruthy();
  expect(right.getByText("规则引擎")).toBeTruthy();
  expect(right.queryByRole("region", { name: "运动输入" })).toBeNull();
  expect(timecode.parentElement?.childElementCount).toBe(1);
  const configured = vi.spyOn(panel, "hasConfiguredHardware").mockReturnValue(true);
  const online = vi.spyOn(panel, "getStatus").mockReturnValue({ state: "online", consoleId: "desk", session: 1 });
  rendered.rerender(view("control"));
  const motion = right.getByRole("region", { name: "运动输入" });
  expect(motion.nextElementSibling).toBe(timecode);
  expect(within(motion).getAllByRole("meter").map(el => el.getAttribute("aria-label"))).toEqual(["P 摇杆", "R 旋钮", "Y 旋钮"]);
  expect(lower.queryByRole("region", { name: "运动输入" })).toBeNull();
  online.mockRestore();
  configured.mockRestore();
  rendered.rerender(view("control"));
  expect(timecode.parentElement?.childElementCount).toBe(1);
  expect(right.getByRole("tab", { name: "快捷分组", selected: true })).toBeTruthy();
  fireEvent.click(right.getByRole("tab", { name: "安全组" }));
  const safetyGroups = within(right.getByRole("tabpanel", { name: "安全组" }));
  expect(safetyGroups.getByRole("textbox", { name: "安全组名称" })).toBeTruthy();
  expect(safetyGroups.getByRole("switch", { name: "启用安全组 主舞台", checked: true })).toBeTruthy();
  const manual = lower.getByTestId("manual");
  expect(manual.hidden).toBe(false);
  fireEvent.click(lower.getByRole("tab", { name: "详情" }));
  // 切到详情只是藏起来，摇杆、旋钮和功能键继续认它
  expect(lower.getByTestId("manual")).toBe(manual);
  expect(manual.hidden).toBe(true);
  expect(lower.getByText("请在监控网格或 3D 中选择物体或电机")).toBeTruthy();
  fireEvent.click(safetyGroups.getByRole("button", { name: "主舞台（1）" }));
  expect(safetyGroups.getByRole("button", { name: "主舞台（1）", pressed: true })).toBeTruthy();
  expect(lower.getByText(/显示 升降台 /)).toBeTruthy();
  fireEvent.click(lower.getByRole("tab", { name: "手控" }));
  fireEvent.click(right.getByRole("tab", { name: "快捷分组" }));
  expect(right.getByText("执行器")).toBe(faders);
  expect(lower.getByTestId("manual")).toBe(manual);
  expect(manual.hidden).toBe(false);
  expect(lower.queryByRole("group", { name: "动作编辑" })).toBeNull();
  expect(lower.queryByRole("tab", { name: "参数表" })).toBeNull();
  fireEvent.click(lower.getByRole("tab", { name: "详情" }));
  expect(lower.getByText(/显示 升降台 /)).toBeTruthy();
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
    { id: "2", timestamp: 2000, category: "alarm", level: "error", message: "轴 02 报警" },
  ] }));
  expect(within(leftLog).getByText("演出工程已加载")).toBeTruthy();
  fireEvent.click(within(leftLog).getByRole("button", { name: "实时" }));
  expect(within(leftLog).getByRole("button", { name: "暂停" }).getAttribute("aria-pressed")).toBe("false");
  mode = "show";
  rendered.rerender(view("control"));
  expect(lower.getByRole("tab", { name: "详情", selected: true })).toBeTruthy();
  expect(lower.queryByRole("tab", { name: "手控" })).toBeNull();
  expect(lower.queryByTestId("manual")).toBeNull();
  expect(within(leftLog).queryByText("演出工程已加载")).toBeNull();
  expect(within(leftLog).getByText("轴 02 报警")).toBeTruthy();
  fireEvent.click(left.getByRole("button", { name: "切换监控" }));
  expect(left.queryByRole("region", { name: "监控表" })).toBeNull();
  expect(left.getByRole("region", { name: "运行日志" })).toBe(leftLog);
  expect(within(leftLog).getByText("轴 02 报警")).toBeTruthy();

  mode = "rehearsal";
  rendered.rerender(view("sequences"));
  expect(lower.queryByTestId("manual")).toBeNull();
  expect(left.queryByRole("tab", { name: /^(位置|速度|负载|告警|详情)$/ })).toBeNull();
  const monitor = left.getByRole("region", { name: "监控表" });
  expect(Array.from(monitor.parentElement!.children)).toEqual([monitor]);
  expect(within(right.getByRole("region", { name: "节目列表" })).getByText("节目列表")).toBeTruthy();
  expect(right.getByText("动作序列库")).toBeTruthy();
  expect(right.getByText("时间轴")).toBeTruthy();
  expect(right.getByText("常驻动作属性")).toBeTruthy();
  expect(right.queryByText("手动控制面板")).toBeNull();
  expect(lower.queryByRole("group", { name: "动作编辑" })).toBeNull();
  expect(lower.getByRole("tab", { name: "详情", selected: true })).toBeTruthy();
  expect(lower.getByText(/显示 升降台 /)).toBeTruthy();
  fireEvent.click(left.getByRole("button", { name: "转台" }));
  expect(lower.getByText(/显示 转台 /)).toBeTruthy();
  expect(lower.queryByText(/显示 升降台 /)).toBeNull();
  fireEvent.click(lower.getByRole("tab", { name: "手控" }));
  const editing = lower.getByRole("group", { name: "动作编辑" });
  expect(within(editing).getAllByRole("button").map(button => button.textContent))
    .toEqual(["撤销", "重做", "复制", "粘贴", "保存"]);
  expect(right.queryByRole("group", { name: "动作编辑" })).toBeNull();
  expectAuxiliaryScreensWithoutChrome();
  rendered.rerender(view("devices"));
  expect(left.getByText("工程树").parentElement?.classList.contains("order-last")).toBe(true);
  const inspector = right.getByRole("region", { name: "属性" });
  expect(inspector.nextElementSibling).toBe(right.getByText("设备调试").closest("aside"));
  expect(right.queryByText("手动控制面板")).toBeNull();
  expect(right.queryByText("实轴操作区")).toBeNull();
  expect(lower.queryByRole("region", { name: "属性" })).toBeNull();
  expect(lower.queryByRole("tab")).toBeNull();
  const mainActions = within(lower.getByText("实轴操作区")).getByRole("group", { name: "搭建编辑" });
  expect(within(mainActions).getAllByRole("button").map(button => button.textContent))
    .toEqual(["撤销", "重做", "复制", "粘贴", "保存"]);
  fireEvent.click(right.getByText("设备调试"));
  expect(inspector.textContent).toContain("12");
  expect(lower.queryByText("手动控制面板")).toBeNull();
  expect(lower.getByText("实轴操作区")).toBeTruthy();
  for (const name of ["配置向导", "规则"]) {
    fireEvent.click(right.getByRole("tab", { name }));
    expect(right.getByRole("region", { name: "属性" })).toBe(inspector);
    expect(lower.getByRole("group", { name: "搭建编辑" })).toBeTruthy();
    expect(lower.queryByText("实轴操作区")).toBeNull();
  }
  fireEvent.click(lower.getByRole("button", { name: "打开右屏调试列表" }));
  expect(right.getByRole("tab", { name: "调试", selected: true })).toBeTruthy();
  expect(lower.getByText("实轴操作区")).toBeTruthy();
  expect(lower.queryByRole("group", { name: "动作编辑" })).toBeNull();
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
