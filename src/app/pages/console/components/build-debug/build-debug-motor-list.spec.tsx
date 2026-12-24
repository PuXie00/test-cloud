// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DisplayAttribute } from "@shared/config";
import { DisplayLengthUnitProvider } from "@/app/project/display-length-unit-provider";
import type { DisplayLengthUnit } from "@/app/project/display-length-units";
import type { MotorMonitorSnapshot } from "../monitor-grid/monitor-data";
import { BuildDebugContext, type BuildDebugContextValue } from "./build-debug-context";
import { BuildDebugMotorList } from "./build-debug-motor-list";
import type { BuildDebugInspection } from "./use-build-inspection";

const motor = (id: number, controlledObjectId: number | null, axisKey: string | null) => ({
  id,
  productModel: "SV660",
  plcId: 1,
  busNo: 0 as const,
  axisType: 0 as const,
  nodeAddress: null,
  selected: false,
  controlledObjectId,
  axisKey,
  params: { workingStroke: 6000 },
});
const axes = [{ key: "a" }, { key: "b" }];

const store = {
  motors: [motor(11, 5, "a"), motor(12, 6, "a")],
  objects: [{ id: 5, name: "吊杆一", color: "#2286ee", axes }, { id: 6, name: "吊杆二", color: "#d0bd03", axes }],
  plcs: [{ id: 1 }],
  getPlcUnassignedMotors: () => store.motors.filter((m) => m.controlledObjectId === null),
};
const runtime = vi.hoisted(() => ({ snapshots: [] as unknown[], uncoupled: [] as number[] }));

vi.mock("@/app/pages/console/hooks/use-project-store", () => ({ useProjectStore: () => store }));
vi.mock("@/app/pages/console/hooks/use-controlled-objects", () => ({
  useControlledObjects: () => ({ motorSnapshots: runtime.snapshots }),
}));
vi.mock("@/app/pages/console/hooks/uncoupled-objects", () => ({ useUncoupledObjectIds: () => new Set(runtime.uncoupled) }));
vi.mock("@/app/pages/console/hooks/motor-config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/app/pages/console/hooks/motor-config")>()),
  preloadMotorModelConfigs: () => Promise.resolve(),
  getCachedMotorModelConfig: () => undefined,
  getExtendedStateAttrs: (): DisplayAttribute[] => [
    { id: "actualWeight", label: "称重", display: true, dataType: "int16" } as DisplayAttribute,
    // 描述文件把速度也标成要显示的，不再多出一列
    { id: "actualSpeed", label: "实际速度", display: true, dataType: "int16", unit: "mm/s" } as DisplayAttribute,
  ],
}));
vi.mock("./build-debug-bar", () => ({ BuildDebugBar: () => <div>单屏调试工具栏</div> }));

const snapshot = (id: number, fields: Partial<MotorMonitorSnapshot> = {}): MotorMonitorSnapshot => ({
  id, displayName: `500KG-C-${id}`, productModel: "SV660", live: true, status: "ready", axisStatus: 2,
  actualPosition: 1234.5, actualSpeed: 0, actualLoadRate: 41, actualTemperature: 36, actualTorque: 40,
  actualWeight: 88, driveAlarmCode: 0, extras: {}, ...fields,
});
const offline = (id: number) => snapshot(id, {
  live: false, axisStatus: null, actualPosition: null, actualSpeed: null, actualLoadRate: null,
  actualTemperature: null, actualTorque: null, actualWeight: null, driveAlarmCode: null,
});

type DebugState = { selected?: number[]; coupled?: number[]; imbalanced?: number[] };
const debugValue = ({ selected = [], coupled = [], imbalanced = [] }: DebugState = {}): BuildDebugContextValue => {
  const snapshotOf = (id: number) => (runtime.snapshots as MotorMonitorSnapshot[]).find((item) => item.id === id);
  const objectOf = (id: number) => store.motors.find((item) => item.id === id)?.controlledObjectId ?? -1;
  return {
    armed: true,
    primaryMotorId: selected[0] ?? null,
    selectedMotorIds: new Set(selected),
    coupledObjectIds: new Set(coupled),
    arm: vi.fn(),
    disarm: vi.fn(),
    toggleMotor: vi.fn(),
    selectMotors: vi.fn(),
    clearSelection: vi.fn(),
    imbalancedInObject: () => new Set(imbalanced),
    isMotorSelectable: (id: number) => snapshotOf(id)?.live === true && !coupled.includes(objectOf(id)),
    isObjectDecoupled: (id: number) => !coupled.includes(id),
    setObjectDecoupled: vi.fn(),
    setAllObjectsDecoupled: vi.fn(),
  } as unknown as BuildDebugContextValue;
};

const list = (debug: BuildDebugContextValue, inspection?: BuildDebugInspection, unit: DisplayLengthUnit = "mm") => (
  <DisplayLengthUnitProvider initialUnit={unit}>
    <BuildDebugContext.Provider value={debug}>
      <BuildDebugMotorList inspection={inspection} />
    </BuildDebugContext.Provider>
  </DisplayLengthUnitProvider>
);
/** 描述文件是异步读进来的：等「称重」列出来再看 */
const renderList = async (debug = debugValue(), inspection?: BuildDebugInspection, unit?: DisplayLengthUnit) => {
  const view = render(list(debug, inspection, unit));
  await screen.findByText("称重");
  return view;
};
const inspecting = (id: number | null, inspect = vi.fn()): BuildDebugInspection =>
  ({ focus: id === null ? null : { kind: "motor", id }, inspect });

const header = () => screen.getByText("电机").parentElement!;
const rowOf = (id: number) => screen.getByRole("button", { name: new RegExp(`#${id} `) });
const cellsOf = (id: number) => [...rowOf(id).children].slice(1).map((cell) => cell.textContent);

beforeEach(() => {
  runtime.snapshots = [snapshot(11, { axisStatus: 3, actualSpeed: 12.34 }), offline(12)];
  runtime.uncoupled = [];
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  store.motors.splice(2);
});

describe("调试电机列表", () => {
  it("和监控的电机表同名同序：表头带单位，行里没有字母前缀；没有读数的写「—」", async () => {
    await renderList();
    expect([...header().children].map((cell) => cell.textContent))
      .toEqual(["", "电机", "负载率", "温度", "状态", "速度 mm/s", "位置 mm", "力矩", "称重"]);
    expect(cellsOf(11)).toEqual(["吊1 #11", "41.0%", "36°", "运动", "12.3", "1234.5", "40%", "88"]);
    expect(cellsOf(12)).toEqual(["吊1 #12", "—", "—", "断电", "—", "—", "—", "—"]);
    // 型号名悬停可见
    expect(within(rowOf(11)).getByTitle("500KG-C-11").textContent).toBe("吊1 #11");
  });

  it("位置、速度和表头的单位随会话单位换算", async () => {
    await renderList(undefined, undefined, "m");
    expect([...header().children].slice(5, 7).map((cell) => cell.textContent)).toEqual(["速度 m/s", "位置 m"]);
    expect(cellsOf(11).slice(4, 6)).toEqual(["0.0123", "1.2345"]);
  });

  it("表头固定在滚动区顶部，和每个分组的行用同一套列宽", async () => {
    await renderList();
    expect(header().closest("section")).toBeNull();
    expect(header().classList.contains("sticky")).toBe(true);
    for (const id of [11, 12]) {
      expect(rowOf(id).closest("section")?.parentElement).toBe(header().parentElement);
      expect(rowOf(id).style.gridTemplateColumns).toBe(header().style.gridTemplateColumns);
    }
  });

  it("报警的整行红底、报警码跟在后面；超限的只把数值标黄", async () => {
    store.motors.push(motor(13, 5, "b"), motor(14, 6, "b"));
    runtime.snapshots = [
      snapshot(11, { driveAlarmCode: 29952 }), snapshot(12),
      snapshot(13, { actualTemperature: 71 }), snapshot(14, { actualLoadRate: 80 }),
    ];
    await renderList(debugValue({ selected: [11], imbalanced: [12] }));
    expect(cellsOf(11)[3]).toBe("报警29952");
    expect([11, 12, 13, 14].map((id) => rowOf(id).className.includes("bg-danger"))).toEqual([true, false, false, false]);
    // 选中又报警：红底不变，左边的青线和勾留着
    expect(rowOf(11).className).toContain("border-l-primary");
    expect(rowOf(11).className).not.toContain("bg-primary");
    const warned = (id: number) => [...rowOf(id).querySelectorAll(".text-warning")].map((cell) => cell.textContent);
    expect([11, 12, 13, 14].map(warned)).toEqual([[], ["40%"], ["71°"], ["80.0%"]]);
  });

  it("已耦合的写真实状态并压暗，报警的那台不压暗；组上有「耦合」和解耦", async () => {
    store.motors.push(motor(13, 5, "b"));
    runtime.snapshots = [snapshot(11, { axisStatus: 1 }), offline(12), snapshot(13, { axisStatus: 3 })];
    const debug = debugValue({ coupled: [5] });
    await renderList(debug);
    expect([11, 13].map((id) => cellsOf(id)[3])).toEqual(["报警", "运动"]);
    expect([11, 13].map((id) => rowOf(id).className.includes("opacity-50"))).toEqual([false, true]);
    expect(rowOf(11).getAttribute("aria-label")).toContain("耦合中不可选");
    const group = rowOf(11).closest("section")!;
    expect(within(group).getByText("耦合")).toBeTruthy();
    fireEvent.click(within(group).getByRole("button", { name: "解耦" }));
    expect(debug.setObjectDecoupled).toHaveBeenCalledWith(5, true);
    fireEvent.click(rowOf(11));
    expect(debug.selectMotors).not.toHaveBeenCalled();
  });

  it("状态筛选和监控一样，搜索能找物体、吊点、编号和型号名；筛空的分组不留标题", async () => {
    await renderList(debugValue({ selected: [11] }));
    const filter = screen.getByRole<HTMLSelectElement>("combobox", { name: "状态筛选" });
    expect([...filter.options].map(({ text }) => text))
      .toEqual(["全部状态", "仅选中", "负载偏高", "断电", "报警", "静止", "运动"]);
    const groups = () => ["吊杆一", "吊杆二"].filter((name) => screen.queryByText(name));
    const choose = (label: string) =>
      fireEvent.change(filter, { target: { value: [...filter.options].find(({ text }) => text === label)!.value } });
    choose("断电");
    expect(groups()).toEqual(["吊杆二"]);
    choose("仅选中");
    expect(groups()).toEqual(["吊杆一"]);
    choose("报警");
    expect(screen.getByText("无匹配电机")).toBeTruthy();
    expect(header()).toBeTruthy();
    choose("全部状态");
    for (const text of ["吊杆二", "#12", "C-12"]) {
      fireEvent.change(screen.getByRole("searchbox"), { target: { value: text } });
      expect(groups()).toEqual(["吊杆二"]);
    }
  });

  it("每行左边是物体颜色：已耦合的连成一条，未耦合的每行一截，没绑定的没有", async () => {
    store.motors.push(motor(13, 5, "b"), motor(14, 6, "b"), motor(15, null, null));
    runtime.snapshots = [11, 12, 13, 14, 15].map((id) => snapshot(id));
    runtime.uncoupled = [6];
    await renderList();
    const markOf = (id: number) => rowOf(id).closest("li")!.querySelector<HTMLElement>("[data-coupling]");
    expect([11, 13, 12, 14, 15].map((id) => markOf(id)?.dataset.coupling)).toEqual(["whole", "whole", "split", "split", undefined]);
    expect([11, 12].map((id) => markOf(id)!.style.backgroundColor)).toEqual(["rgb(34, 134, 238)", "rgb(208, 189, 3)"]);
    expect(cellsOf(15)[0]).toBe("#15");
  });

  it("单屏显示调试工具栏，点整行选择调试目标", async () => {
    const debug = debugValue();
    await renderList(debug);
    expect(screen.getByText("单屏调试工具栏")).toBeTruthy();
    expect(screen.queryByText("工作行程")).toBeNull();
    fireEvent.click(rowOf(11));
    expect(debug.selectMotors).toHaveBeenCalledWith([11], 11);
  });
});

describe("选中后滚到那一行", () => {
  /** 滚动区 0–100，表头占 30；每行 20 高，从 y 开始排 */
  const placeRows = (y: Record<number, number>) => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const id = (this as HTMLElement).dataset.motorRow;
      const [top, bottom] = id !== undefined ? [y[Number(id)]!, y[Number(id)]! + 20]
        : this === header() ? [0, 30] : [0, 100];
      return { top, bottom } as DOMRect;
    });
  };
  afterEach(() => vi.restoreAllMocks());

  it("在 3D 里选中的不在画面里就滚过去，已经看得见的不动", async () => {
    runtime.snapshots = [snapshot(11), snapshot(12)];
    const view = await renderList();
    placeRows({ 11: 40, 12: 300 });
    view.rerender(list(debugValue({ selected: [11] })));
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
    view.rerender(list(debugValue({ selected: [11, 12] })));
    expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts).toEqual([rowOf(12).closest("li")]);
    // 去掉一台不滚
    view.rerender(list(debugValue({ selected: [11] })));
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledOnce();
  });

  it("压在固定表头底下的也算看不见；三屏跟着正在看属性的那台", async () => {
    const debug = debugValue();
    const view = await renderList(debug, inspecting(null));
    placeRows({ 11: 15, 12: 300 });
    view.rerender(list(debug, inspecting(11)));
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledOnce();
    view.rerender(list(debug, inspecting(12)));
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(2);
  });
});

describe("三屏调试列表", () => {
  it("列和单屏一样，后面多出工作行程和型号名", async () => {
    await renderList(debugValue({ selected: [11] }), inspecting(null));
    expect(screen.queryByText("单屏调试工具栏")).toBeNull();
    expect([...header().children].slice(1).map((cell) => cell.textContent)).toEqual(
      ["电机", "负载率", "温度", "状态", "速度 mm/s", "位置 mm", "力矩", "称重", "工作行程", "名称"]);
    expect(cellsOf(11).slice(-3)).toEqual(["88", "6000 mm", "500KG-C-11"]);
    expect(rowOf(11).style.gridTemplateColumns).toBe(header().style.gridTemplateColumns);
    expect(screen.getByText("主选 吊杆一 吊1 #11")).toBeTruthy();
  });

  it("行和分组标题只查看属性，勾选与选择范围只操作调试目标", async () => {
    const debug = debugValue();
    const inspect = vi.fn();
    await renderList(debug, inspecting(11, inspect));
    const row = rowOf(11);
    expect(row.getAttribute("aria-pressed")).toBe("true");
    expect(row.className).toContain("border-l-foreground");
    fireEvent.click(row);
    fireEvent.click(rowOf(12));
    fireEvent.click(screen.getByRole("button", { name: "查看吊杆一属性" }));
    expect(inspect.mock.calls).toEqual([
      [{ kind: "motor", id: 11 }], [{ kind: "motor", id: 12 }], [{ kind: "controlled-object", id: 5 }],
    ]);
    expect(debug.selectMotors).not.toHaveBeenCalled();
    expect(debug.toggleMotor).not.toHaveBeenCalled();
    expect(within(rowOf(12)).getByRole<HTMLInputElement>("checkbox").disabled).toBe(true);
    fireEvent.click(within(row).getByRole("checkbox"));
    expect(debug.toggleMotor).toHaveBeenCalledWith(11, true);
    fireEvent.click(row, { shiftKey: true });
    expect(debug.selectMotors).toHaveBeenCalledWith([11], 11);
    expect(inspect).toHaveBeenCalledTimes(3);
  });
});
