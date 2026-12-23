// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { reconcilePlcOnline } from "@/app/pages/console/hooks/plc-online";
import type { ScannedMaster } from "@/app/pages/console/hooks/plc-runtime-types";
import { SelectionProvider } from "@/app/pages/console/hooks/selection-provider";
import { resolvePanelEditorCommand } from "@/app/panel/panel-editor-commands";
import { panel } from "@/app/panel/panel-events";
import { coupledSetupLock, CoupledSetupLockContext } from "@/app/pages/console/hooks/coupled-setup-lock";
import type { ControlledObject, Motor, Plc } from "./config-wizard/config-wizard-types";
import { ProjectStructurePanel } from "./project-structure-panel";
import { registerMotorHoistDropTarget } from "../../3d/motor-hoist-drop";
import { trackStructureDragPointer } from "./structure-drag-pointer";

const HOIST = "YZ_AXIS_HOIST_500KG";

let store: { objects: ControlledObject[]; plcs: Plc[]; motors: Motor[] };
let scanMasters: ScannedMaster[] | null;
const openResults = vi.fn();
const mountObjects = vi.fn();
const removeMotor = vi.fn();
const removeMotors = vi.fn();
const requestDelete = vi.fn();
let coupled: Set<number>;
let readOnly = false;

vi.mock("@/app/pages/console/hooks/use-project-store", () => ({
  useProjectStore: () => ({
    ...store,
    getPlcMotors: (plcId: number) => store.motors.filter((m) => m.plcId === plcId),
    getPlcUnassignedMotors: (plcId: number) =>
      store.motors.filter((m) => m.plcId === plcId && m.controlledObjectId == null),
    getObjectMotorsForPlc: (objectId: number, plcId: number) =>
      store.motors.filter((m) => m.controlledObjectId === objectId && m.plcId === plcId),
    getPlcLinkedObjects: (plcId: number) =>
      store.objects.filter((o) =>
        store.motors.some((m) => m.plcId === plcId && m.controlledObjectId === o.id),
      ),
    findObject: (id: number) => store.objects.find((o) => o.id === id),
    removePlc: vi.fn(),
    removeMotor,
    removeMotors,
    bindAxis: vi.fn(),
    mountObjects,
  }),
}));
vi.mock("@/app/pages/console/hooks/plc-runtime-provider", () => ({
  usePlcRuntime: () => ({
    getPlcOnline: (plcId: number) => {
      const plc = store.plcs.find((p) => p.id === plcId)!;
      return reconcilePlcOnline(plc, store.motors, scanMasters);
    },
    scan: { masters: scanMasters, at: scanMasters ? Date.now() : null, scanning: false, error: null },
    scanInBackground: vi.fn(),
  }),
}));
vi.mock("@/app/pages/console/hooks/axis-motion", () => ({
  useSetupEditState: () => ({ readOnly }),
}));
vi.mock("@/app/pages/console/hooks/use-master-scan", () => ({
  useMasterScan: () => ({ scanning: false, startScan: vi.fn(), openResults, results: { open: false, onClose: vi.fn() } }),
}));
vi.mock("@/app/pages/console/hooks/use-object-deletion", () => ({
  useObjectDeletion: () => ({
    impact: null,
    open: false,
    lastError: null,
    requestDelete,
    cancelDelete: vi.fn(),
    confirmDelete: vi.fn(),
  }),
}));
vi.mock("./property-panel", () => ({ PropertySection: () => null }));
vi.mock("./delete-impact-dialog", () => ({
  DeleteImpactDialog: ({ open, blockedReason, impact, onConfirm }: {
    open: boolean; blockedReason?: string; impact?: { summary: string } | null; onConfirm: () => void;
  }) => open ? (
    <div>
      <p data-testid="impact">{impact?.summary}</p>
      <button disabled={Boolean(blockedReason)} onClick={onConfirm}>确认删除</button>
    </div>
  ) : null,
}));
vi.mock("./config-wizard/dialogs/motor-add-dialog", () => ({ MotorAddDialog: () => null }));
vi.mock("./config-wizard/dialogs/plc-add-dialog", () => ({ PlcAddDialog: () => null }));
vi.mock("./config-wizard/dialogs/scan-result-dialog", () => ({ ScanResultDialog: () => null }));

const plc = (id: number, ip: string): Plc => ({ id, ip, masterTypeId: "AC802_0", status: "offline" });

const motor = (id: number, plcId: number, patch: Partial<Motor> = {}): Motor =>
  ({
    id,
    productModel: HOIST,
    plcId,
    busNo: 0,
    axisType: 0,
    nodeAddress: null,
    discoveryId: null,
    selected: true,
    controlledObjectId: null,
    axisKey: null,
    params: {},
    ...patch,
  }) as Motor;

const object = (id: number, name: string): ControlledObject =>
  ({
    id,
    name,
    controlType: "singlePointMove",
    parentId: null,
    position: { x: 0, y: 0, z: 0 },
    dimensions: { w: 1, h: 1, d: 1 },
    axes: [{ key: "0", custom: false, mount: { x: 0, z: 0 } }],
  }) as unknown as ControlledObject;

const renderPanel = () =>
  render(
    <SelectionProvider>
      <ProjectStructurePanel />
    </SelectionProvider>,
    { wrapper: ({ children }) => (
      <CoupledSetupLockContext.Provider value={coupledSetupLock(coupled, store.motors)}>
        {children}
      </CoupledSetupLockContext.Provider>
    ) },
  );

// 右键菜单打开时 Radix 会把其余内容藏起来（aria-hidden），按选择器找
const masterTree = () => {
  const tree = document.querySelector<HTMLElement>('[role="tree"][aria-label="主控结构"]');
  if (!tree) throw new Error("主控结构 tree not rendered");
  return tree;
};
const row = (treeId: string) => {
  const el = masterTree().querySelector<HTMLElement>(`[data-tree-id="${treeId}"]`);
  if (!el) throw new Error(`row ${treeId} not rendered`);
  return el;
};
const toggleButton = (treeId: string) =>
  row(treeId).querySelector<HTMLButtonElement>('button[aria-label="收起"], button[aria-label="展开"]')!;

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => {
  coupled = new Set();
  removeMotor.mockReset();
  removeMotors.mockReset();
  requestDelete.mockReset();
  readOnly = false;
  mountObjects.mockReset();
  scanMasters = null;
  openResults.mockReset();
  store = {
    objects: [object(50, "灯架")],
    plcs: [plc(1, "192.168.1.30"), plc(2, "192.168.1.31")],
    motors: [
      motor(10, 1, { controlledObjectId: 50, axisKey: "0" }),
      motor(11, 1),
      motor(20, 2, { controlledObjectId: 50, axisKey: "0" }),
    ],
  };
});

afterEach(cleanup);

describe("工程结构 · 耦合只读", () => {
  it("允许选择和展开，禁止删除已耦合物体、其电机及包含它的主控，同主控其他电机可编辑", () => {
    coupled.add(50);
    renderPanel();
    fireEvent.click(toggleButton("co:1:50"));
    fireEvent.click(row("co:1:50"));
    expect(row("co:1:50").getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(row("co:1:50"), { key: "Delete" });
    expect(requestDelete).not.toHaveBeenCalled();
    fireEvent.click(row("10"));
    expect(row("10").draggable).toBe(false);
    fireEvent.keyDown(row("10"), { key: "Backspace" });
    fireEvent.keyDown(row("1"), { key: "Delete" });
    expect(screen.queryByText("确认删除")).toBeNull();
    fireEvent.click(row("11"), { ctrlKey: true });
    expect(row("11").draggable).toBe(false);
    fireEvent.keyDown(row("11"), { key: "Delete" });
    expect(screen.queryByText("确认删除")).toBeNull();
    fireEvent.click(row("11"));
    expect(row("11").draggable).toBe(true);
    fireEvent.keyDown(row("11"), { key: "Delete" });
    expect(removeMotor).toHaveBeenCalledWith(11);
  });

  it("已耦合电机右键不能解绑和删除", () => {
    coupled.add(50);
    renderPanel();
    fireEvent.click(toggleButton("co:1:50"));
    fireEvent.contextMenu(row("10"));
    for (const name of ["解绑吊点", "删除"]) {
      expect(screen.getByRole("menuitem", { name }).getAttribute("aria-disabled")).toBe("true");
    }
  });

  it("确认删除时重新检查耦合状态，解耦后恢复", () => {
    const view = renderPanel();
    fireEvent.keyDown(row("1"), { key: "Delete" });
    const confirm = () => screen.getByRole<HTMLButtonElement>("button", { name: "确认删除" });
    expect(confirm().disabled).toBe(false);
    coupled.add(50);
    view.rerender(<SelectionProvider><ProjectStructurePanel /></SelectionProvider>);
    expect(confirm().disabled).toBe(true);
    coupled.clear();
    view.rerender(<SelectionProvider><ProjectStructurePanel /></SelectionProvider>);
    expect(confirm().disabled).toBe(false);
  });
});

describe("工程结构 · 批量选择和删除电机", () => {
  const panelDelete = () => resolvePanelEditorCommand("Delete", document);
  /** 真机上点一行会把焦点带到这一行，jsdom 的 click 不会 */
  const tap = (treeId: string, init?: MouseEventInit) => {
    act(() => row(treeId).focus());
    fireEvent.click(row(treeId), init);
  };
  const selectedMotors = () => [...masterTree().querySelectorAll('[aria-selected="true"]')]
    .map((el) => el.getAttribute("data-tree-id"));

  beforeEach(() => {
    store.motors = [
      motor(10, 1, { controlledObjectId: 50, axisKey: "0" }),
      ...[11, 12, 13, 14, 15].map((id) => motor(id, 1)),
      motor(20, 2),
    ];
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it("按住面板「选择」键连选，选过头可以缩回，再按面板「删除」键确认后一起删", () => {
    const held = vi.spyOn(panel, "isSelectHeld").mockReturnValue(true);
    renderPanel();
    tap("11");
    tap("14");
    expect(selectedMotors()).toEqual(["11", "12", "13", "14"]);
    tap("13");
    expect(selectedMotors()).toEqual(["11", "12", "13"]);
    held.mockReturnValue(false);

    act(() => panelDelete()!.run());
    expect(screen.getByTestId("impact").textContent).toBe("将删除 3 个电机。");
    expect(removeMotors).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("确认删除"));
    expect(removeMotors).toHaveBeenCalledWith([11, 12, 13]);
    expect(selectedMotors()).toEqual([]);
    expect(panelDelete()).toBeUndefined();
  });

  it("确认框写明有几个已绑定的电机会先解绑", () => {
    renderPanel();
    fireEvent.click(toggleButton("co:1:50"));
    tap("10");
    tap("11", { ctrlKey: true });
    act(() => panelDelete()!.run());
    expect(screen.getByTestId("impact").textContent).toBe("将删除 2 个电机（1 个已绑定，将先解绑）。");
  });

  it("选择里有已耦合的电机、轴运动中或没有编辑权限时，面板「删除」键不可用", () => {
    const view = renderPanel();
    fireEvent.click(toggleButton("co:1:50"));
    tap("11");
    tap("12", { ctrlKey: true });
    expect(panelDelete()).toBeDefined();
    readOnly = true;
    view.rerender(<SelectionProvider><ProjectStructurePanel /></SelectionProvider>);
    expect(panelDelete()).toBeUndefined();
    readOnly = false;
    coupled.add(50);
    view.rerender(<SelectionProvider><ProjectStructurePanel /></SelectionProvider>);
    expect(panelDelete()).toBeDefined();
    tap("10", { ctrlKey: true });
    expect(panelDelete()).toBeUndefined();
  });

  it("焦点在 3D 画布时，面板「删除」键不删工程结构里选中的电机", () => {
    renderPanel();
    tap("11");
    expect(panelDelete()).toBeDefined();
    const canvas = document.body.appendChild(document.createElement("canvas"));
    canvas.tabIndex = 0;
    canvas.dataset.panelEditScope = "";
    act(() => canvas.focus());
    expect(panelDelete()).toBeUndefined();
    canvas.remove();
  });

  it("取消选中一行后按 Delete，删的是仍选中的电机，不是刚取消的那一行", () => {
    renderPanel();
    for (const id of ["11", "12", "13"]) tap(id, { ctrlKey: true });
    tap("13", { ctrlKey: true });
    fireEvent.keyDown(row("13"), { key: "Delete" });
    fireEvent.click(screen.getByText("确认删除"));
    expect(removeMotor).not.toHaveBeenCalled();
    expect(removeMotors).toHaveBeenCalledWith([11, 12]);
  });

  it("面板「删除」键删单个未绑定电机、空主控也先确认", () => {
    renderPanel();
    for (const id of ["11", "2"]) {
      if (id === "2") store.motors = [];
      tap(id);
      act(() => panelDelete()!.run());
      expect(removeMotor).not.toHaveBeenCalled();
      expect(screen.getByText("确认删除")).toBeTruthy();
    }
  });
});

describe("工程结构 · 松手挂载", () => {
  const originalHitTest = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => {
    // DnD Kit keeps its click suppressor in the document for 50ms after release.
    act(() => { vi.advanceTimersByTime(100); });
    vi.useRealTimers();
    if (originalHitTest) Object.defineProperty(document, "elementFromPoint", originalHitTest);
    else Reflect.deleteProperty(document, "elementFromPoint");
  });

  const point = (clientY: number) => ({
    clientX: 45, clientY, pointerId: 5, isPrimary: true, pointerType: "touch", button: 0,
  });

  const start = (selectGroup = false, holdMs = 250) => {
    store.objects = [object(40, "源物体"), object(41, "父物体"), { ...object(42, "子物体"), parentId: 41 }];
    const view = renderPanel();
    fireEvent.click(screen.getByText("物体", { exact: true }));
    const tree = screen.getByRole("tree", { name: "受控物体" });
    const rows = [...tree.querySelectorAll<HTMLElement>("[data-tree-id]")];
    const source = rows.find((item) => item.dataset.treeId === "40")!;
    const target = rows.find((item) => item.dataset.treeId === "42")!;
    if (selectGroup) {
      fireEvent.click(source);
      fireEvent.click(target, { ctrlKey: true });
    }
    source.getBoundingClientRect = () => new DOMRect(0, 0, 160, 60);
    target.getBoundingClientRect = () => new DOMRect(0, 100, 160, 60);
    // jsdom has no layout. The active drag's collision rectangle stays at its source.
    document.elementFromPoint = (_x, y) => y >= 100 && y < 160 ? target : y < 60 ? source : document.body;
    fireEvent.pointerDown(source, point(20));
    // 上下拖要先按住片刻，直接划是滚动列表
    act(() => { vi.advanceTimersByTime(holdMs); });
    fireEvent.pointerMove(document, point(35));
    fireEvent.pointerMove(document, point(50));
    return view;
  };

  it.each([[130, 42], [103, 41], [156, 41]])("用抬手位置 %i 判定实际父物体 %i", (y, expected) => {
    start();
    fireEvent.pointerUp(document, point(y));
    expect(mountObjects.mock.calls).toEqual([[[40], expected]]);
  });

  it("没按住就上下划过别的物体，只是滚动列表，不改挂载", () => {
    start(false, 0);
    fireEvent.pointerMove(document, point(130));
    fireEvent.pointerUp(document, point(130));
    expect(mountObjects).not.toHaveBeenCalled();
  });

  it("拖过合法行后在面板外抬手不修改工程", () => {
    start();
    fireEvent.pointerMove(document, point(130));
    fireEvent.pointerUp(document, point(400));
    expect(mountObjects).not.toHaveBeenCalled();
  });

  it("多选不同父物体时，在起拖行自己的边缘松手保留所有挂载", () => {
    start(true);
    fireEvent.pointerUp(document, point(3));
    expect(mountObjects).not.toHaveBeenCalled();
  });

  it("自动滚动改变了指尖下的行时，使用松手时的行", () => {
    start();
    fireEvent.pointerMove(document, point(130));
    const parent = document.querySelector<HTMLElement>('[data-tree-id="41"]')!;
    parent.getBoundingClientRect = () => new DOMRect(0, 100, 160, 60);
    document.elementFromPoint = () => parent;
    fireEvent.pointerUp(document, point(130));
    expect(mountObjects.mock.calls).toEqual([[[40], 41]]);
  });

  it("第二根手指先抬起时不会提交第一根手指移过的行", () => {
    start();
    fireEvent.pointerMove(document, point(130));
    fireEvent.pointerUp(document, { ...point(130), pointerId: 8, isPrimary: false });
    expect(mountObjects).not.toHaveBeenCalled();
  });

  it("拖动中工程变为只读，到合法行抬手也不挂载", () => {
    const view = start();
    readOnly = true;
    view.rerender(<SelectionProvider><ProjectStructurePanel /></SelectionProvider>);
    fireEvent.pointerUp(document, point(130));
    expect(mountObjects).not.toHaveBeenCalled();
  });

  it("拖动中物体被耦合，松手时不改挂载", () => {
    const view = start();
    coupled.add(40);
    view.rerender(<SelectionProvider><ProjectStructurePanel /></SelectionProvider>);
    fireEvent.pointerUp(document, point(130));
    expect(mountObjects).not.toHaveBeenCalled();
  });

  it("副窗口里只有起拖手指松开才提供落点", () => {
    const frame = document.createElement("iframe");
    document.body.appendChild(frame);
    const doc = frame.contentDocument!;
    const pointer = (type: string, pointerId: number, clientX: number, clientY: number) => {
      const event = doc.createEvent("Event");
      event.initEvent(type, true, true);
      return Object.assign(event, { pointerId, clientX, clientY, button: 0 }) as PointerEvent;
    };
    const tracker = trackStructureDragPointer(doc, pointer("pointerdown", 5, 12, 20));
    doc.dispatchEvent(pointer("pointerup", 6, 50, 75));
    expect(tracker.point()).toEqual({ x: 12, y: 20 });
    expect(tracker.releasePoint()).toBeNull();
    doc.dispatchEvent(pointer("pointerup", 5, 26, 130));
    expect(tracker.point()).toEqual({ x: 26, y: 130 });
    expect(tracker.releasePoint()).toEqual({ x: 26, y: 130 });
    tracker.stop();
    frame.remove();
  });
});

describe("工程结构 · 拖动电机绑定", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => {
    // DnD Kit suppresses the click following a drag for another 50ms.
    act(() => { vi.advanceTimersByTime(100); });
    vi.useRealTimers();
  });

  const finger = { pointerType: "touch", pointerId: 3, isPrimary: true, button: 0 };
  const onCanvas = { ...finger, clientX: 150, clientY: 110 };
  const start = () => {
    fireEvent.pointerDown(row("10"), { ...finger, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(document, { ...finger, clientX: 22, clientY: 10 });
    fireEvent.pointerMove(document, onCanvas);
  };

  it.each(["drop", "cancel", "lock", "coupled", "outside"])("从电机行立即拖动保留多选，松手或中断：%s", (end) => {
    const view = renderPanel();
    fireEvent.click(toggleButton("co:1:50"));
    fireEvent.click(row("11"));
    fireEvent.click(row("10"), { ctrlKey: true });
    expect(row("10").querySelector('[aria-label="拖动此项"], [data-motor-hoist-handle]')).toBeNull();
    const canvas = document.createElement("canvas");
    const originalHit = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
    document.elementFromPoint = () => end === "outside" ? document.body : canvas;
    const drop = vi.fn();
    const unregister = registerMotorHoistDropTarget(canvas, drop);
    try {
      start();
      if (end === "lock" || end === "coupled") {
        if (end === "lock") readOnly = true;
        else coupled.add(50);
        view.rerender(<SelectionProvider><ProjectStructurePanel /></SelectionProvider>);
      }
      if (end === "cancel") fireEvent.pointerCancel(document, onCanvas);
      fireEvent.pointerUp(document, onCanvas);
      if (end === "drop") expect(drop).toHaveBeenCalledWith(150, 110, [11, 10]);
      else expect(drop).not.toHaveBeenCalled();
    } finally {
      unregister();
      if (originalHit) Object.defineProperty(document, "elementFromPoint", originalHit);
      else Reflect.deleteProperty(document, "elementFromPoint");
    }
  });
});

describe("工程结构 · 在线", () => {
  it("按住 Ctrl 可追加或取消选择，松开后点按恢复单选", () => {
    renderPanel();
    expect(screen.queryByRole("button", { name: "工程结构多选" })).toBeNull();
    fireEvent.click(toggleButton("co:1:50"));
    fireEvent.click(row("10"));
    fireEvent.click(row("11"), { ctrlKey: true });
    expect(row("10").getAttribute("aria-selected")).toBe("true");
    expect(row("11").getAttribute("aria-selected")).toBe("true");
    fireEvent.click(row("11"), { ctrlKey: true });
    expect(row("11").getAttribute("aria-selected")).toBe("false");
    fireEvent.click(row("11"));
    expect(row("11").getAttribute("aria-selected")).toBe("true");
    expect(row("10").getAttribute("aria-selected")).toBe("false");
    fireEvent.click(row("co:1:50"));
    expect(row("co:1:50").getAttribute("aria-selected")).toBe("true");
    fireEvent.click(row("co:1:50"), { ctrlKey: true });
    expect(row("co:1:50").getAttribute("aria-selected")).toBe("false");
  });

  const iconClass = (treeId: string) => row(treeId).querySelector("svg.lucide-cpu, svg.lucide-zap")?.getAttribute("class") ?? "";

  it("还没扫描时主控、电机图标都是灰的，不写字", () => {
    renderPanel();
    expect(iconClass("1")).toContain("text-muted-foreground");
    expect(row("1").textContent).not.toMatch(/未扫描|离线/);
    expect(iconClass("11")).toContain("text-muted-foreground");
  });

  it("在线只看扫描：扫到的主控绿图标，扫不到灰；型号不符的电机黄", () => {
    scanMasters = [
      { ip: "192.168.1.30", plcModel: 4, axis: [{ busNo: 0, slaveNo: 0, gourdNo: 253 }, { busNo: 0, slaveNo: 1, gourdNo: 99 }] },
    ];
    renderPanel();
    expect(iconClass("1")).toContain("text-show");
    expect(row("1").textContent).toContain("2 / 2");
    expect(iconClass("2")).toContain("text-muted-foreground");
    expect(iconClass("11")).toContain("text-warning");
    expect(row("11").textContent).not.toContain("型号不符");
  });

  it("主控行一直显示扫到 / 工程的台数，有差异时点开扫描结果，不会选中这一行", () => {
    const hoists = (count: number) => Array.from({ length: count }, (_, slaveNo) => ({ busNo: 0, slaveNo, gourdNo: 253 }));
    const configured = store.motors.filter((item) => item.plcId === 1).length;
    scanMasters = [{ ip: "192.168.1.30", plcModel: 4, axis: hoists(configured) }];
    const { rerender } = renderPanel();
    expect(row("1").textContent).toContain(`${configured} / ${configured}`);
    const counts = (id: string) => within(row(id)).queryByRole("button", { name: /扫到 \/ 工程/ });
    expect(counts("1")).toBeNull();
    // 没扫到的主控也能点开处理
    expect(counts("2")!.textContent).toBe(`0 / ${store.motors.filter((item) => item.plcId === 2).length}`);

    scanMasters = [{ ip: "192.168.1.30", plcModel: 4, axis: hoists(configured + 4) }];
    rerender(<SelectionProvider><ProjectStructurePanel /></SelectionProvider>);
    expect(counts("1")!.textContent).toBe(`${configured + 4} / ${configured}`);
    // 没加入的电机不列在结构里
    expect(masterTree().querySelectorAll('[data-tree-id^="discovered"]')).toHaveLength(0);
    expect(screen.queryByText("加入")).toBeNull();
    fireEvent.click(counts("1")!);
    expect(openResults).toHaveBeenCalledWith(1);
    expect(row("1").getAttribute("aria-selected")).toBe("false");
  });
});

describe("工程结构 · 展开", () => {
  it("收起的主控不会因为改了别的主控又被撑开，新加的主控自动展开", () => {
    const view = renderPanel();
    fireEvent.click(toggleButton("1"));
    expect(row("1").getAttribute("aria-expanded")).toBe("false");

    store = { ...store, plcs: [store.plcs[0]!, { ...store.plcs[1]!, ip: "192.168.1.99" }] };
    view.rerender(
      <SelectionProvider>
        <ProjectStructurePanel />
      </SelectionProvider>,
    );
    expect(row("1").getAttribute("aria-expanded")).toBe("false");

    store = { ...store, plcs: [...store.plcs, plc(3, "192.168.1.40")], motors: [...store.motors, motor(30, 3)] };
    view.rerender(
      <SelectionProvider>
        <ProjectStructurePanel />
      </SelectionProvider>,
    );
    expect(row("1").getAttribute("aria-expanded")).toBe("false");
    expect(row("3").getAttribute("aria-expanded")).toBe("true");
  });

  it("同一个物体挂在两个主控下，两行各自展开", () => {
    renderPanel();
    expect(row("co:1:50")).toBeTruthy();
    expect(row("co:2:50")).toBeTruthy();
    fireEvent.click(toggleButton("co:1:50"));
    expect(row("co:1:50").getAttribute("aria-expanded")).toBe("true");
    expect(row("co:2:50").getAttribute("aria-expanded")).toBe("false");
  });

  it("双击有子项的行展开 / 收起", () => {
    renderPanel();
    fireEvent.doubleClick(row("co:1:50"));
    expect(row("co:1:50").getAttribute("aria-expanded")).toBe("true");
  });
});

describe("工程结构 · 选中", () => {
  it("再次单击已选中的电机不会取消；Esc 清空", () => {
    renderPanel();
    fireEvent.click(row("11"));
    fireEvent.click(row("11"));
    expect(row("11").getAttribute("aria-selected")).toBe("true");

    fireEvent.keyDown(row("11"), { key: "Escape" });
    expect(row("11").getAttribute("aria-selected")).toBe("false");
  });

  it("选中物体时它在每个主控下的行都高亮", () => {
    renderPanel();
    fireEvent.click(row("co:1:50"));
    expect(row("co:1:50").getAttribute("aria-selected")).toBe("true");
    expect(row("co:2:50").getAttribute("aria-selected")).toBe("true");
  });

  it("右键先选中这一行", () => {
    renderPanel();
    fireEvent.contextMenu(row("11"));
    expect(row("11").getAttribute("aria-selected")).toBe("true");
  });

  it("Enter 选中聚焦的行", () => {
    renderPanel();
    act(() => row("11").focus());
    fireEvent.keyDown(row("11"), { key: "Enter" });
    expect(row("11").getAttribute("aria-selected")).toBe("true");
  });
});
