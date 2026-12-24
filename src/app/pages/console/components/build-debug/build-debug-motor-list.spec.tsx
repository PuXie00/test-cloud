// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DisplayAttribute } from "@shared/config";
import { DisplayLengthUnitProvider } from "@/app/project/display-length-unit-provider";
import type { DisplayLengthUnit } from "@/app/project/display-length-units";
import { BuildDebugContext, type BuildDebugContextValue } from "./build-debug-context";
import type { BuildMotorTelemetry } from "./build-debug-types";
import { BuildDebugMotorList } from "./build-debug-motor-list";

const motor = (id: number, controlledObjectId: number | null) => ({
  id,
  productModel: "SV660",
  plcId: 1,
  busNo: 0 as const,
  axisType: 0 as const,
  nodeAddress: null,
  selected: false,
  controlledObjectId,
  axisKey: null,
  params: { workingStroke: 6000 },
});

const store = {
  motors: [motor(11, 5), motor(12, 6)],
  objects: [{ id: 5, name: "吊杆一", color: "#2286ee" }, { id: 6, name: "吊杆二", color: "#d0bd03" }],
  plcs: [{ id: 1 }],
  getObjectMotors: (objectId: number) => store.motors.filter((m) => m.controlledObjectId === objectId),
  getPlcUnassignedMotors: (): ReturnType<typeof motor>[] => [],
};

vi.mock("@/app/pages/console/hooks/use-project-store", () => ({
  useProjectStore: () => store,
}));

const uncoupled = vi.hoisted(() => ({ ids: new Set<number>() }));
vi.mock("@/app/pages/console/hooks/uncoupled-objects", () => ({ useUncoupledObjectIds: () => uncoupled.ids }));

vi.mock("@/app/pages/console/hooks/motor-mid", () => ({
  formatMotorDisplayName: (_motors: unknown, m: { id: number } | number) =>
    `M${typeof m === "number" ? m : m.id}`,
}));

const attr = (partial: Partial<DisplayAttribute> & Pick<DisplayAttribute, "id" | "label">) =>
  ({ dataType: "uint16", display: true, type: "variable", ...partial }) as DisplayAttribute;

vi.mock("@/app/pages/console/hooks/motor-config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/app/pages/console/hooks/motor-config")>()),
  preloadMotorModelConfigs: () => Promise.resolve(),
  getCachedMotorModelConfig: () => ({
    variableStateAttri: [
      attr({ id: "actualWeight", label: "称重" }),
      // 描述文件把速度也标成 variable 时不再多出一列
      attr({ id: "actualSpeed", label: "实际速度", unit: "mm/s" }),
    ],
  }),
}));

vi.mock("./build-debug-bar", () => ({ BuildDebugBar: () => <div>单屏调试工具栏</div> }));

const telemetry: Record<number, BuildMotorTelemetry> = {
  11: {
    status: "moving",
    values: {
      actualPosition: 1300,
      actualSpeed: 12.34,
      actualTemperature: 36,
      actualTorque: 40,
      actualWeight: 88,
    },
  },
  12: { status: "powerOff", values: {} },
};

const debugValue = (): BuildDebugContextValue =>
  ({
    armed: true,
    primaryMotorId: null,
    selectedMotorIds: new Set<number>(),
    coupledObjectIds: new Set<number>(),
    arm: vi.fn(),
    disarm: vi.fn(),
    toggleMotor: vi.fn(),
    selectMotors: vi.fn(),
    clearSelection: vi.fn(),
    displayPositionOf: (id: number) => (id === 11 ? 1234.5 : 0),
    telemetryOf: (id: number) => telemetry[id] ?? { status: "powerOff", values: {} },
    imbalancedInObject: () => new Set<number>(),
    isMotorOnline: (id: number) => id === 11,
    isMotorSelectable: (id: number) => id === 11,
    isObjectDecoupled: () => true,
    setObjectDecoupled: vi.fn(),
    setAllObjectsDecoupled: vi.fn(),
  }) as unknown as BuildDebugContextValue;

const renderList = (unit: DisplayLengthUnit = "mm") =>
  render(
    <DisplayLengthUnitProvider initialUnit={unit}>
      <BuildDebugContext.Provider value={debugValue()}>
        <BuildDebugMotorList />
      </BuildDebugContext.Provider>
    </DisplayLengthUnitProvider>,
  );

const readouts = (row: HTMLElement) =>
  [...row.querySelectorAll<HTMLElement>("[data-readout]")].map((el) => el.textContent);

afterEach(() => cleanup());

describe("三屏调试列表", () => {
  it("多个分组共用列表顶部的一行表头，筛选后表头保留", () => {
    render(
      <DisplayLengthUnitProvider initialUnit="mm">
        <BuildDebugContext.Provider value={debugValue()}>
          <BuildDebugMotorList inspection={{ focus: null, inspect: vi.fn() }} />
        </BuildDebugContext.Provider>
      </DisplayLengthUnitProvider>,
    );
    const header = screen.getByText("实轴").parentElement!;
    expect(header.closest("section")).toBeNull();
    expect(header.classList.contains("sticky")).toBe(true);
    expect(Array.from(header.children, cell => cell.textContent)).toEqual([
      "", "实轴", "位置 (mm)", "速度 (mm/s)", "温度", "力矩", "工作行程", "扩展状态", "状态",
    ]);
    for (const name of ["M11", "M12 未连接"]) {
      const row = screen.getByRole("button", { name });
      expect(row.closest("section")?.parentElement).toBe(header.parentElement);
      expect(row.style.gridTemplateColumns).toBe(header.style.gridTemplateColumns);
    }
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "吊杆二" } });
    expect(screen.queryByText("吊杆一")).toBeNull();
    expect(screen.getByText("吊杆二")).toBeTruthy();
    expect(screen.getByText("实轴").parentElement).toBe(header);
  });

  it("每行左边是物体颜色：已耦合的连成一条，未耦合的每行一截，没绑定的没有", () => {
    const motors = [...store.motors];
    store.motors.push(motor(13, 5), motor(14, 6), motor(15, null));
    store.getPlcUnassignedMotors = () => store.motors.filter((m) => m.controlledObjectId === null);
    uncoupled.ids = new Set([6]);
    try {
      renderList();
      const markOf = (id: number) =>
        screen.getByRole("button", { name: new RegExp(`^M${id}`) }).closest("li")!.querySelector<HTMLElement>("[data-coupling]");
      expect([11, 13, 12, 14, 15].map((id) => markOf(id)?.dataset.coupling)).toEqual(["whole", "whole", "split", "split", undefined]);
      expect([11, 12].map((id) => markOf(id)!.style.backgroundColor)).toEqual(["rgb(34, 134, 238)", "rgb(208, 189, 3)"]);
    } finally {
      store.motors.splice(0, store.motors.length, ...motors);
      store.getPlcUnassignedMotors = () => [];
      uncoupled.ids = new Set();
    }
  });

  it("行和分组标题只查看属性，勾选与选择范围只操作调试目标", () => {
    const debug = debugValue();
    const inspect = vi.fn();
    render(
      <DisplayLengthUnitProvider initialUnit="mm">
        <BuildDebugContext.Provider value={debug}>
          <BuildDebugMotorList inspection={{ focus: { kind: "motor", id: 11 }, inspect }} />
        </BuildDebugContext.Provider>
      </DisplayLengthUnitProvider>,
    );
    expect(screen.queryByText("单屏调试工具栏")).toBeNull();
    expect(screen.getByText("工作行程")).toBeTruthy();
    const row = screen.getByRole("button", { name: "M11", pressed: true });
    expect(within(row).getByText("6000 mm")).toBeTruthy();
    expect(readouts(row)).toEqual(["1234.5", "12.3", "36°", "40%", "w: 88"]);
    fireEvent.click(row);
    fireEvent.click(screen.getByRole("button", { name: "M12 未连接" }));
    fireEvent.click(screen.getByRole("button", { name: "查看吊杆一属性" }));
    expect(inspect.mock.calls).toEqual([
      [{ kind: "motor", id: 11 }], [{ kind: "motor", id: 12 }], [{ kind: "controlled-object", id: 5 }],
    ]);
    expect(debug.selectMotors).not.toHaveBeenCalled();
    expect(debug.toggleMotor).not.toHaveBeenCalled();
    expect(within(screen.getByRole("button", { name: "M12 未连接" })).getByRole<HTMLInputElement>("checkbox").disabled).toBe(true);
    fireEvent.click(within(row).getByRole("checkbox"));
    expect(debug.toggleMotor).toHaveBeenCalledWith(11, true);
    fireEvent.click(row, { shiftKey: true });
    expect(debug.selectMotors).toHaveBeenCalledWith([11], 11);
    expect(inspect).toHaveBeenCalledTimes(3);
  });

  it("单屏仍显示原工具栏且点击整行选择调试目标", () => {
    const debug = debugValue();
    render(
      <DisplayLengthUnitProvider initialUnit="mm">
        <BuildDebugContext.Provider value={debug}><BuildDebugMotorList /></BuildDebugContext.Provider>
      </DisplayLengthUnitProvider>,
    );
    expect(screen.getByText("单屏调试工具栏")).toBeTruthy();
    expect(screen.queryByText("工作行程")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "M11" }));
    expect(debug.selectMotors).toHaveBeenCalledWith([11], 11);
  });
});

describe("调试页电机列表 · 短前缀", () => {
  it("在线电机：p: 位置 / v: 速度 / t: 温度 / m: 力矩 / w: 称重", () => {
    renderList();
    const row = screen.getByRole("button", { name: "M11" });
    expect(readouts(row)).toEqual(["p: 1234.5", "v: 12.3", "t: 36°", "m: 40%", "w: 88"]);
    // 全称留在 title 里
    expect(within(row).getByTitle("位置").textContent).toBe("p: 1234.5");
    expect(within(row).getByTitle("速度").textContent).toBe("v: 12.3");
  });

  it("各列左对齐", () => {
    renderList();
    const row = screen.getByRole("button", { name: "M11" });
    for (const cell of row.querySelectorAll<HTMLElement>("[data-readout]")) {
      expect(cell.className).toContain("text-left");
      expect(cell.className).not.toContain("text-right");
    }
    expect(within(row).getByText("运动").closest("span.rounded-full")!.className).toContain(
      "justify-self-start",
    );
  });

  it("位置、速度随会话单位换算，精度不变", () => {
    renderList("m");
    const row = screen.getByRole("button", { name: "M11" });
    expect(readouts(row).slice(0, 2)).toEqual(["p: 1.2345", "v: 0.0123"]);
  });

  it("离线电机不显示数据", () => {
    renderList();
    const row = screen.getByRole("button", { name: "M12 未连接" });
    expect(readouts(row)).toEqual([]);
  });
});
