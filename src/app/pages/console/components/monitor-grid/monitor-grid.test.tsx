// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeySnapshots } from "@shared/panel/mapping";
import type { PanelInput, PanelStatus } from "@shared/panel/types";
import { panel } from "@/app/panel/panel-events";
import type { ControlledObjectSnapshot, MotorMonitorSnapshot } from "./monitor-data";

const { selectMock, toggleMultiMock, replaceSelectionMock, mockSnapshots, mockMotorSnapshots } =
  vi.hoisted(() => {
    const snapshots: ControlledObjectSnapshot[] = [
      {
        descriptor: {
          id: 1,
          name: "测试物体",
          type: "mover",
          status: "running",
          dimensions: [
            { key: "height", label: "升降", unit: "mm" },
            { key: "pitch", label: "摆动 X", unit: "°" },
            { key: "yaw", label: "摆动 Y", unit: "°" },
          ],
        },
        values: { height: 10, pitch: 20, yaw: 30 },
        targets: { height: 10, pitch: 20, yaw: 30 },
        speed: 0,
        torquePercent: 0,
        temperatureC: 35,
        history: [],
        live: true,
        positions: { h: 10, p: 20, y: 30 },
        modelStatus: 17,
      },
    ];
    const motorSnapshots: MotorMonitorSnapshot[] = [
      {
        id: 7,
        displayName: "电机-A",
        productModel: "YZ_AXIS_HOIST_500KG",
        live: true,
        status: "running",
        axisStatus: 3,
        actualPosition: 1.5,
        actualSpeed: 100,
        actualLoadRate: 50,
        actualTemperature: 40,
        actualTorque: 2,
        actualWeight: 10,
        driveAlarmCode: 0,
        extras: {},
      },
    ];
    return {
      selectMock: vi.fn(),
      toggleMultiMock: vi.fn(),
      replaceSelectionMock: vi.fn(),
      mockSnapshots: snapshots,
      mockMotorSnapshots: motorSnapshots,
    };
  });
const selectedIds = vi.hoisted(() => [] as number[]);
/** 电机绑在哪个物体上；没写的没绑定 */
const motorOwners = vi.hoisted(() => new Map<number, number>());
const selection = vi.hoisted(() => ({
  motorIds: [] as number[],
  replaceMotors: vi.fn(),
  activateTab: vi.fn(),
  togglePanel: vi.fn(),
}));
vi.mock("../../hooks/use-control-layout", () => ({
  useControlLayout: () => ({
    setActiveRightTab: selection.activateTab, rightPanelVisible: false, toggleRightPanel: selection.togglePanel,
  }),
}));

vi.mock("../../hooks/use-controlled-objects", () => ({
  useControlledObjects: () => ({
    snapshots: mockSnapshots,
    motorSnapshots: mockMotorSnapshots,
    getById: vi.fn(),
  }),
}));

vi.mock("../../hooks/use-project-store", () => ({
  useProjectStore: () => ({
    objects: mockSnapshots.map(({ descriptor }) => ({
      id: descriptor.id, name: descriptor.name, controlType: "dualTiltFourPointSwing", modelRunDirection: 1, color: "#2286ee",
      motionParams: { h: { minAngle: 0, maxAngle: 100 } }, axes: [{ key: "X" }],
    })),
    motors: mockMotorSnapshots.map(m => ({
      id: m.id, plcId: 5, busNo: 0, productModel: m.productModel, params: {}, axisKey: "X",
      controlledObjectId: motorOwners.get(m.id) ?? null,
    })),
  }),
}));

vi.mock("@/app/project/use-project-document", () => ({
  useProjectDocument: () => ({
    setup: { controlledObjects: [{}] },
  }),
}));

vi.mock("../../hooks/use-selection", () => ({
  useSelection: () => ({
    multiSelectedIds: selectedIds,
    multiSelectedMotorIds: selection.motorIds,
    replaceMotorSelection: selection.replaceMotors,
    select: selectMock,
    toggleMulti: toggleMultiMock,
    replaceSelection: replaceSelectionMock,
  }),
}));

vi.mock("@/app/project/display-length-unit-provider", () => ({
  useSessionDisplayLengthUnit: () => "mm" as const,
}));

import { MonitorGrid } from "./monitor-grid";

const entityTabs = () => within(screen.getByRole("group", { name: "监控实体" }));
// 电机表里也有「物体」「电机」两个表头按钮，切换视图只在页签里找
const switchEntity = (name: "物体" | "电机") =>
  fireEvent.click(entityTabs().getByRole("button", { name: new RegExp(`^${name}`) }));

describe("MonitorGrid", () => {
  beforeEach(() => motorOwners.set(7, 1));
  afterEach(() => {
    cleanup();
    motorOwners.clear();
    selectMock.mockClear();
    toggleMultiMock.mockClear();
    replaceSelectionMock.mockClear();
    mockSnapshots.splice(1);
    mockMotorSnapshots.splice(1);
    selection.motorIds.length = 0;
    selection.replaceMotors.mockClear();
    selection.activateTab.mockClear();
    selection.togglePanel.mockClear();
    selectedIds.length = 0;
  });

  it("defaults to object card view with object name and layout toggle", () => {
    render(createElement(MonitorGrid));
    expect(screen.getByText("测试物体")).toBeTruthy();
    const layout = within(screen.getByRole("group", { name: "物体布局" }));
    expect(layout.getAllByRole("button").map(({ title, ariaPressed }) => [title, ariaPressed])).toEqual([["卡片", "true"], ["表格", "false"]]);
    expect(screen.queryByText("负载率")).toBeNull();
  });

  it("switches to object table with H/P/Y columns and selects on row click", () => {
    render(createElement(MonitorGrid));
    fireEvent.click(screen.getByRole("button", { name: "表格" }));
    expect(screen.getByText("H")).toBeTruthy();
    expect(screen.getByText("P")).toBeTruthy();
    expect(screen.getByText("Y")).toBeTruthy();
    fireEvent.click(screen.getByText("测试物体"));
    expect(selectMock).toHaveBeenCalledWith(1);
  });

  it("opens detail and selects the clicked motor from the table", () => {
    render(createElement(MonitorGrid));
    switchEntity("电机");
    expect(screen.getByText("负载率")).toBeTruthy();
    expect(screen.queryByText("报警码")).toBeNull();
    expect(screen.queryByLabelText("物体布局")).toBeNull();
    fireEvent.click(screen.getByText("#7"));
    expect(selection.replaceMotors).toHaveBeenCalledWith([7]);
    expect(selection.activateTab).toHaveBeenCalledWith("detail");
    expect(selection.togglePanel).toHaveBeenCalledOnce();
  });

  it("selects one object on click and toggles objects with Ctrl or Cmd in both layouts", () => {
    const base = mockSnapshots[0]!;
    mockSnapshots.push({ ...base, descriptor: { ...base.descriptor, id: 2, name: "灯架 B" } });
    selectedIds.push(1);
    render(<MonitorGrid />);
    for (const layout of ["卡片", "表格"]) {
      fireEvent.click(screen.getByRole("button", { name: layout }));
      expect(screen.queryByRole("button", { name: "多选受控物体" })).toBeNull();
      fireEvent.click(screen.getByText("灯架 B"), { ctrlKey: true });
      expect(replaceSelectionMock).toHaveBeenLastCalledWith([1, 2]);
      fireEvent.click(screen.getByText("测试物体"), { metaKey: true });
      expect(replaceSelectionMock).toHaveBeenLastCalledWith([]);
      fireEvent.click(screen.getByText("灯架 B"));
      expect(selectMock).toHaveBeenLastCalledWith(2);
    }
  });

  it("carries model axes into checkbox selection and uses displayed motor order for keyboard ranges", () => {
    for (const id of [5, 8, 9]) mockMotorSnapshots.push({ ...mockMotorSnapshots[0]!, id, displayName: `电机-${id}` });
    selectedIds.push(1);
    render(<MonitorGrid />);
    switchEntity("电机");
    expect((screen.getByRole("checkbox", { name: "选择电机 7 电机-A" }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "选择电机 5 电机-5" }));
    expect(selection.replaceMotors).toHaveBeenLastCalledWith([7, 5]);
    expect(selection.replaceMotors).toHaveBeenCalledTimes(1);
    fireEvent.click(within(screen.getByRole("table")).getByRole("button", { name: "电机" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "选择电机 9 电机-9" }), { shiftKey: true });
    expect(selection.replaceMotors).toHaveBeenLastCalledWith([7, 8, 9]);
    fireEvent.keyDown(screen.getByText("#8").closest("tr")!, { key: "Enter", shiftKey: true });
    expect(selection.replaceMotors).toHaveBeenLastCalledWith([7, 8]);
    fireEvent.click(screen.getByText("#7"), { ctrlKey: true });
    expect(selection.replaceMotors).toHaveBeenLastCalledWith([]);
  });

  it("uses the physical Select switch like Shift to select a range of objects and motor rows until released", () => {
    let input!: (event: PanelInput) => void;
    const status: PanelStatus = { state: "online", session: 1, consoleId: "desk", keyLocked: false };
    let publish!: (status: PanelStatus) => void;
    window.panelApi = {
      getStatus: async () => status,
      onInput: listener => { input = listener; return () => {}; },
      onStatus: listener => { publish = listener; return () => {}; },
      setLights: vi.fn(), setDiagnostic: vi.fn(), setStopTargets: vi.fn(), getStopResult: vi.fn(),
    };
    panel.connect();
    publish(status);
    panel.setSelectInputFocused(true);
    const decoder = new KeySnapshots();
    const frame = new Uint8Array(256);
    frame[0] = 2;
    decoder.accept(frame);
    const setSelect = (down: boolean) => {
      frame[54] = Number(down);
      for (const change of decoder.accept(frame) ?? []) {
        input({ ...change, consoleId: status.consoleId, session: status.session });
      }
    };

    try {
      const base = mockSnapshots[0]!;
      mockSnapshots.push({ ...base, descriptor: { ...base.descriptor, id: 2, name: "灯架 B" } });
      mockMotorSnapshots.push({ ...mockMotorSnapshots[0]!, id: 8, displayName: "电机-B" });
      selectedIds.push(1);
      render(<MonitorGrid />);
      setSelect(true);
      fireEvent.click(screen.getByText("灯架 B"));
      expect(replaceSelectionMock).toHaveBeenLastCalledWith([1, 2]);
      fireEvent.click(screen.getByRole("button", { name: "表格" }));
      fireEvent.click(screen.getByText("测试物体"));
      expect(replaceSelectionMock).toHaveBeenLastCalledWith([1]);
      switchEntity("电机");
      fireEvent.click(screen.getByText("#8"));
      expect(selection.replaceMotors).toHaveBeenLastCalledWith([7, 8]);
      fireEvent.click(screen.getByText("#7"));
      expect(selection.replaceMotors).toHaveBeenLastCalledWith([7]);
      setSelect(false);
      fireEvent.click(screen.getByText("#8"));
      expect(selection.replaceMotors).toHaveBeenLastCalledWith([8]);
      switchEntity("物体");
      fireEvent.click(screen.getByText("灯架 B"));
      expect(selectMock).toHaveBeenLastCalledWith(2);
    } finally {
      panel.setSelectInputFocused(false);
      publish({ ...status, state: "offline" });
      delete window.panelApi;
    }
  });

  it("sorts table names naturally, follows displayed rows for Shift and preserves the order across views", () => {
    const base = mockSnapshots[0]!;
    for (const [id, name] of [[2, "灯架10"], [3, "灯架2"], [4, "灯架1"]] as const) {
      mockSnapshots.push({ ...base, descriptor: { ...base.descriptor, id, name } });
    }
    selectedIds.push(4);
    render(<MonitorGrid />);
    const switchLayout = (value: "card" | "table") =>
      fireEvent.click(screen.getByRole("button", { name: value === "card" ? "卡片" : "表格" }));
    const tableNames = () => screen.getAllByRole("row").slice(1)
      .map(row => within(row).getAllByRole("cell")[0]!.textContent).filter(name => name?.startsWith("灯架"));

    switchLayout("table");
    fireEvent.click(within(screen.getByRole("columnheader", { name: /名称/ })).getByRole("button"));
    expect(tableNames()).toEqual(["灯架1", "灯架2", "灯架10"]);
    fireEvent.click(screen.getByText("灯架10"), { shiftKey: true });
    expect(replaceSelectionMock).toHaveBeenLastCalledWith([4, 3, 2]);

    switchLayout("card");
    expect(screen.getAllByText(/^灯架\d+$/).map(el => el.textContent)).toEqual(["灯架10", "灯架2", "灯架1"]);
    fireEvent.click(screen.getByText("灯架10"), { shiftKey: true });
    expect(replaceSelectionMock).toHaveBeenLastCalledWith([2, 3, 4]);
    switchLayout("table");
    switchEntity("电机");
    switchEntity("物体");
    expect(tableNames()).toEqual(["灯架1", "灯架2", "灯架10"]);
  });

  it("「仅选中」跟着当前选择显示物体和电机，没有选中时说明", () => {
    const base = mockSnapshots[0]!;
    mockSnapshots.push({ ...base, descriptor: { ...base.descriptor, id: 2, name: "灯架 B", status: "offline" } });
    mockMotorSnapshots.push({ ...mockMotorSnapshots[0]!, id: 8, displayName: "电机-B" });
    selectedIds.push(2);
    const { rerender } = render(<MonitorGrid />);
    const filter = () => fireEvent.change(screen.getByLabelText("状态筛选"), { target: { value: "selected" } });
    filter();
    expect(screen.getByText("灯架 B")).toBeTruthy();
    expect(screen.queryByText("测试物体")).toBeNull();
    switchEntity("电机");
    selection.motorIds.push(8);
    filter();
    expect(screen.getByText("电机-B")).toBeTruthy();
    expect(screen.queryByText("电机-A")).toBeNull();
    switchEntity("物体");
    selectedIds.length = 0;
    rerender(<MonitorGrid className="next" />);
    expect(screen.queryByText("灯架 B")).toBeNull();
  });

  describe("未耦合的物体", () => {
    const UNCOUPLED = 2;
    const IDLE = 16;
    /** 1 运动中，2 未耦合（电机 21、22、23），3 静止 */
    const setup = () => {
      const base = mockSnapshots[0]!;
      const of = (id: number, name: string, modelStatus: number): ControlledObjectSnapshot =>
        ({ ...base, descriptor: { ...base.descriptor, id, name, status: "ready" }, positions: { h: 50, p: 3, y: 4 }, modelStatus });
      mockSnapshots.push(of(2, "灯架 B", UNCOUPLED), of(3, "灯架 C", IDLE));
      for (const [id, actualPosition] of [[21, 20], [22, 60], [23, 35]] as const) {
        mockMotorSnapshots.push({ ...mockMotorSnapshots[0]!, id, displayName: `电机-${id}`, actualPosition, actualLoadRate: 10 });
        motorOwners.set(id, 2);
      }
    };
    const cardOf = (name: string) => screen.getByText(name).closest<HTMLElement>("[aria-pressed]")!;
    const gaugeOf = (name: string) => cardOf(name).querySelector<HTMLElement>("[data-coupling]")!;
    const motorIds = () => screen.getAllByRole("row").slice(1).map(row => within(row).getAllByRole("cell")[1]!.textContent);
    const statusFilter = () => screen.getByLabelText<HTMLSelectElement>("状态筛选");

    it("卡片换成高低差和每台电机的高度，不写虚轴数值", () => {
      setup();
      render(<MonitorGrid />);
      expect(cardOf("灯架 C").textContent).toContain("50.0 mm3.0° / 4.0°");
      expect(gaugeOf("灯架 C").dataset.coupling).toBe("whole");
      expect((gaugeOf("灯架 C").firstElementChild as HTMLElement).style.height).toBe("max(2px, 50%)");

      expect(cardOf("灯架 B").textContent).toBe("灯架 B未耦合高低差 40 mm3 台电机");
      const marks = [...gaugeOf("灯架 B").children] as HTMLElement[];
      // 运行方向 1 是放绳长度，数值小的在高处
      expect(marks.map(mark => mark.style.bottom)).toEqual([
        "calc(80% - 1.6px)", "calc(40% - 0.8px)", "calc(65% - 1.3px)",
      ]);
    });

    it("表格里不写虚轴数值，也不参与排序", () => {
      setup();
      render(<MonitorGrid />);
      fireEvent.click(screen.getByRole("button", { name: "表格" }));
      expect(within(screen.getByText("灯架 B").closest("tr")!).getAllByRole("cell").slice(2).map(cell => cell.textContent))
        .toEqual(["—", "—", "—"]);
      fireEvent.click(within(screen.getByRole("columnheader", { name: "H" })).getByRole("button"));
      const names = screen.getAllByRole("row").slice(1).map(row => within(row).getAllByRole("cell")[0]!.textContent);
      expect(names).toEqual(["测试物体", "灯架 C", "灯架 B"]);
    });

    it("能单独筛出来，「静止」里不再混着未耦合的", () => {
      setup();
      render(<MonitorGrid />);
      const shown = () => ["测试物体", "灯架 B", "灯架 C"].filter(name => screen.queryByText(name));
      fireEvent.change(statusFilter(), { target: { value: "uncoupled" } });
      expect(shown()).toEqual(["灯架 B"]);
      fireEvent.change(statusFilter(), { target: { value: "ready" } });
      expect(statusFilter().selectedOptions[0]!.textContent).toBe("静止");
      expect(shown()).toEqual(["灯架 C"]);
    });

    it("从卡片进去只列它的电机、按位置排好，点其中一台其余的还在，回到物体再看电机是原来的样子", () => {
      setup();
      const view = render(<MonitorGrid />);
      switchEntity("电机");
      fireEvent.change(statusFilter(), { target: { value: "loadHigh" } });
      switchEntity("物体");

      fireEvent.click(screen.getByRole("button", { name: "查看 灯架 B 的 3 台电机" }));
      expect(selectMock).toHaveBeenCalledTimes(1);
      expect(selectMock).toHaveBeenCalledWith(2);
      expect(statusFilter().selectedOptions[0]!.textContent).toBe("灯架 B");
      expect(motorIds()).toEqual(["吊1 #22", "吊1 #23", "吊1 #21"]);

      fireEvent.click(screen.getByText("#23"));
      selection.motorIds.push(23);
      view.rerender(<MonitorGrid className="next" />);
      expect(motorIds()).toHaveLength(3);

      switchEntity("物体");
      switchEntity("电机");
      expect(statusFilter().value).toBe("loadHigh");
      expect(screen.getByText("无符合条件的电机")).toBeTruthy();
    });

    it("在里面改了筛选就不再限定这个物体", () => {
      setup();
      render(<MonitorGrid />);
      fireEvent.click(screen.getByRole("button", { name: "查看 灯架 B 的 3 台电机" }));
      fireEvent.change(statusFilter(), { target: { value: "all" } });
      expect(motorIds()).toHaveLength(4);
      expect(screen.queryByRole("option", { name: "灯架 B" })).toBeNull();
    });

    it("焦点在「查看电机」上按回车不会被卡片抢去", () => {
      setup();
      render(<MonitorGrid />);
      const button = screen.getByRole("button", { name: "查看 灯架 B 的 3 台电机" });
      // 返回 false 表示默认动作被拦下，按钮就收不到点击
      expect(fireEvent.keyDown(button, { key: "Enter" })).toBe(true);
      expect(selectMock).not.toHaveBeenCalled();
      expect(fireEvent.keyDown(cardOf("灯架 B"), { key: "Enter" })).toBe(false);
      expect(selectMock).toHaveBeenCalledWith(2);
    });
  });

  it("电机表能按物体名搜索、只看负载偏高的，偏高台数只在电机视图的页签上显示", () => {
    const base = mockMotorSnapshots[0]!;
    mockMotorSnapshots.push({ ...base, id: 8, displayName: "电机-B", actualLoadRate: 91.5 }, { ...base, id: 9, displayName: "电机-C", actualLoadRate: 80 });
    render(<MonitorGrid />);
    const shown = () => screen.getAllByRole("row").slice(1).map(row => within(row).getAllByRole("cell")[1]!.textContent);
    expect(entityTabs().getByRole("button", { name: "电机" })).toBeTruthy();
    switchEntity("电机");
    expect(entityTabs().getByRole("button", { name: /^电机\s*2\s*台负载偏高$/ })).toBeTruthy();
    expect(shown()).toEqual(["吊1 #7", "#8", "#9"]);

    const search = screen.getByPlaceholderText("搜索物体、电机...");
    fireEvent.change(search, { target: { value: "测试物体" } });
    expect(shown()).toEqual(["吊1 #7"]);
    fireEvent.change(search, { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("状态筛选"), { target: { value: "loadHigh" } });
    expect(shown()).toEqual(["#8", "#9"]);

    switchEntity("物体");
    expect(entityTabs().getByRole("button", { name: "电机" })).toBeTruthy();
  });
});
