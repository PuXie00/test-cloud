// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AXIS_DETAIL_POLL_INTERVAL_MS, type AxisDetailFrame } from "../shared/csocket/axis-detail";
import type { CppEnvelope } from "../shared/csocket/types";
import type { CppSocketClient } from "../electron/main/cSocket/client";
import { CsocketApiService } from "../electron/main/cSocket/api";
import { MonitorGrid } from "@/app/pages/console/components/monitor-grid/monitor-grid";
import { RightTabPanel } from "@/app/pages/console/components/right-tab-panel/right-tab-panel";
import { SelectionProvider } from "@/app/pages/console/hooks/selection-provider";
import { ControlLayoutProvider, useControlLayout } from "@/app/pages/console/hooks/use-control-layout";
import { ConsoleNavProvider } from "@/app/pages/console/hooks/use-console-nav";

const { motors, objects, motorSnapshots, catalog } = vi.hoisted(() => {
  const motors = [7, 8, 9, 10, 99].map(id => ({
    id, productModel: id === 8 ? "CUSTOM" : "SV", plcId: 1, busNo: 0, controlledObjectId: null, axisKey: null, params: {},
  }));
  return {
    motors,
    objects: [],
    motorSnapshots: motors.map(motor => ({
      ...motor, displayName: `电机 ${motor.id}`, live: true, status: "ready",
      axisStatus: 2, actualPosition: 0, actualSpeed: 0, actualLoadRate: null,
      actualTemperature: null, actualTorque: null, actualWeight: null, driveAlarmCode: null, extras: {},
    })),
    catalog: { motors: [
      { id: "SV", supportsAxisDiagnostics: true, stateAttributes: [] },
      { id: "CUSTOM", supportsAxisDiagnostics: true, stateAttributes: [
        { id: "ioInputState", values: [[1, "原点开关"], [4, "备用输入"]] },
        { id: "ioOutputState", values: [[1, "抱闸输出"], [4, "备用输出"]] },
      ] },
    ] },
  };
});
vi.mock("electron", () => ({ app: { isPackaged: false }, BrowserWindow: { getAllWindows: () => [] } }));
vi.mock("@/app/project/use-project", () => ({ useProject: () => ({ currentProject: { id: "stage" } }) }));
vi.mock("@/app/project/display-length-unit-provider", () => ({ useSessionDisplayLengthUnit: () => "mm" }));
vi.mock("@/app/pages/console/hooks/use-controlled-objects", () => ({
  useControlledObjects: () => ({ snapshots: [], motorSnapshots, getById: () => undefined }),
}));
vi.mock("@/app/pages/console/hooks/use-project-store", () => ({ useProjectStore: () => ({ motors, objects }) }));
vi.mock("@/app/pages/console/hooks/motor-config", () => ({
  getCachedCatalog: () => catalog, loadDeviceCatalog: async () => catalog, resolveMotorModelName: () => "SV",
  getCachedMotorModelConfig: (id: string) => catalog.motors.find(motor => motor.id === id),
  getExtendedStateAttrs: () => [], preloadMotorModelConfigs: async () => {},
}));
vi.mock("@/app/pages/console/hooks/plc-runtime-provider", () => ({
  useTelemetryListening: () => true, useOfflineDeviceIds: () => new Set(),
}));
vi.mock("@/app/auth/permissions", () => ({ usePermissions: () => ({ can: () => false, canAny: () => false }) }));
vi.mock("@/app/pages/console/hooks/use-console-mode", () => ({ useConsoleMode: () => ({ mode: "rehearsal" }) }));
vi.mock("@/app/pages/console/components/program-panel/program-panel", () => ({ ProgramPanel: () => null }));
vi.mock("@/app/pages/console/components/right-tab-panel/manual-control-tab/manual-control-tab", () => ({ ManualControlTab: () => null }));
vi.mock("@/app/pages/console/components/right-tab-panel/log-tab/log-tab", () => ({ LogTab: () => null }));
vi.mock("@/app/pages/console/hooks/use-program", () => ({ useProgram: () => ({ program: { chapters: [] } }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const ControlPanels = () => {
  const { rightPanelVisible } = useControlLayout();
  return <><MonitorGrid />{rightPanelVisible && <RightTabPanel />}</>;
};

it("requests the four selected motors in one command, compares the reply and base telemetry, and stops on exit", async () => {
  vi.useFakeTimers();
  let receive!: (msg: Partial<CppEnvelope>) => void;
  let handler: ((frame: AxisDetailFrame) => void) | undefined;
  const currents = new Map([[7, 0], [8, 7.4], [9, 5.1], [10, 5.0]]);
  const send = vi.fn(async (request: { OptCmd: string; addr: string; params: { deviceId: number }[] }) => {
    const samples = request.params.map(({ deviceId }) => ({
      deviceId, motorPhaseCurrent: currents.get(deviceId), commandSpeed: deviceId * 2,
      ioInputState: deviceId <= 8 ? 5 : 0, ioOutputState: deviceId <= 8 ? 5 : 0,
    }));
    return {
      ok: true,
      data: { success: true, data: [...samples.reverse(), { deviceId: 99, motorPhaseCurrent: 123 }] },
    };
  });
  const service = new CsocketApiService({
    getStatus: () => ({ state: "connected" }), onStatus: vi.fn(), send,
    onMessage: (cb: typeof receive) => { receive = cb; },
  } as unknown as CppSocketClient);
  service.wireClientEvents();
  service.configure({ projectId: "stage" });
  vi.stubGlobal("csocketApi", {
    readAxisDiagnosticsPolling: service.readAxisDiagnosticsPolling.bind(service),
    setAxisDetailSelection: async (ids: number[]) =>
      service.setAxisDetailSelection(1, ids, frame => handler?.(frame)),
    onAxisDetailFrame: (cb: typeof handler) => { handler = cb; return () => { handler = undefined; }; },
  } as Window["csocketApi"]);
  render(
    <ConsoleNavProvider activeNav="control" navigate={vi.fn()}>
      <SelectionProvider><ControlLayoutProvider><ControlPanels /></ControlLayoutProvider></SelectionProvider>
    </ConsoleNavProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "电机" }));
  for (const id of currents.keys()) {
    fireEvent.click(screen.getByRole("checkbox", { name: new RegExp(`^选择电机 ${id} `) }));
  }
  expect(screen.getByRole("tab", { name: "详情", selected: true })).toBeDefined();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(AXIS_DETAIL_POLL_INTERVAL_MS);
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0]).toMatchObject({
      OptCmd: "Info|readAxisDiagnosticsPolling",
      addr: "0x0031",
      params: [...currents.keys()].map(deviceId => ({ deviceId })),
    });
    receive({ OptCmd: "Info|axis", addr: "", messageId: "base-push", result: {
      success: true, data: motors.map(({ id }) => ({ deviceId: id, actualSpeed: id * 10 })),
    } });
    await vi.advanceTimersByTimeAsync(200);
  });
  fireEvent.click(screen.getByRole("button", { name: "在弹窗中查看监控详情" }));
  const modal = within(screen.getByRole("dialog"));
  expect(modal.getByText("近 30 秒")).toBeDefined();
  fireEvent.change(modal.getByRole("combobox"), { target: { value: "motorPhaseCurrent" } });
  fireEvent.click(modal.getByRole("tab", { name: "电气" }));
  expect(modal.getAllByLabelText(/相电流 · 电机/)).toHaveLength(4);
  const rowFor = (id: number) => within(modal.getByRole("table")).getByText(`#${id}`).closest("tr")!;
  for (const [id, current] of currents) {
    expect(within(rowFor(id)).getByRole("cell", { name: current.toFixed(1) })).toBeDefined();
  }
  expect(within(modal.getByRole("table")).queryByText("#99")).toBeNull();
  fireEvent.click(modal.getByRole("tab", { name: "I/O" }));
  expect(within(rowFor(7)).getByRole("cell", { name: "上限位、极限开关" })).toBeDefined();
  expect(within(rowFor(7)).getByRole("cell", { name: "DO1、DO3" })).toBeDefined();
  expect(within(rowFor(8)).getByRole("cell", { name: "原点开关、备用输入" })).toBeDefined();
  expect(within(rowFor(8)).getByRole("cell", { name: "抱闸输出、备用输出" })).toBeDefined();
  expect(within(rowFor(9)).getAllByRole("cell", { name: "无" })).toHaveLength(2);
  fireEvent.click(modal.getByRole("tab", { name: "运动" }));
  for (const id of currents.keys()) {
    const row = within(rowFor(id));
    expect(row.getByRole("cell", { name: (id * 10).toFixed(1) })).toBeDefined();
    expect(row.getByRole("cell", { name: (id * 2).toFixed(1) })).toBeDefined();
  }
  fireEvent.change(modal.getByRole("combobox"), { target: { value: "actualSpeed" } });
  expect(modal.getAllByLabelText(/实际速度 · 电机/)).toHaveLength(4);
  expect(modal.queryByLabelText(/指令速度 · 电机/)).toBeNull();
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect((screen.getByRole("combobox", { name: "趋势指标" }) as HTMLSelectElement).value).toBe("actualSpeed");
  fireEvent.click(screen.getByRole("tab", { name: "日志" }));
  const sentBeforeExit = send.mock.calls.length;
  await vi.advanceTimersByTimeAsync(1000);
  expect(send).toHaveBeenCalledTimes(sentBeforeExit);
});
