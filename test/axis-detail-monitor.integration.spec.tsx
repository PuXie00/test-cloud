// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { AxisDetailFrame } from "../shared/csocket/axis-detail";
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
    id, productModel: "SV", plcId: 1, busNo: 0, controlledObjectId: null, axisKey: null,
  }));
  return {
    motors,
    objects: [],
    motorSnapshots: motors.map(motor => ({
      ...motor, displayName: `电机 ${motor.id}`, live: true, status: "ready",
      axisStatus: 2, actualPosition: 0, actualSpeed: 0, actualLoadRate: null,
      actualTemperature: null, actualTorque: null, actualWeight: null, driveAlarmCode: null, extras: {},
    })),
    catalog: { motors: [{ id: "SV", supportsAxisDiagnostics: true }] },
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
  getExtendedStateAttrs: () => [], preloadMotorModelConfigs: async () => {},
}));
vi.mock("@/app/pages/console/hooks/plc-runtime-provider", () => ({ useTelemetryListening: () => true }));
vi.mock("@/app/auth/permissions", () => ({ usePermissions: () => ({ can: () => false, canAny: () => false }) }));
vi.mock("@/app/pages/console/hooks/use-console-mode", () => ({ useConsoleMode: () => ({ mode: "rehearsal" }) }));
vi.mock("@/app/pages/console/components/program-panel/program-panel", () => ({ ProgramPanel: () => null }));
vi.mock("@/app/pages/console/components/right-tab-panel/manual-control-tab/manual-control-tab", () => ({ ManualControlTab: () => null }));
vi.mock("@/app/pages/console/components/right-tab-panel/log-tab/log-tab", () => ({ LogTab: () => null }));
vi.mock("@/app/pages/console/hooks/use-program", () => ({ useProgram: () => ({ program: { chapters: [] } }) }));

afterEach(() => {
  cleanup();
  delete window.csocketApi;
  vi.useRealTimers();
});

const ControlPanels = () => {
  const { rightPanelVisible } = useControlLayout();
  return <><MonitorGrid />{rightPanelVisible && <RightTabPanel />}</>;
};

it("selects four motors in the control grid, compares independent reports in the dialog, and stops when switching tabs", async () => {
  vi.useFakeTimers();
  let receive!: (msg: Partial<CppEnvelope>) => void;
  let handler: ((frame: AxisDetailFrame) => void) | undefined;
  const send = vi.fn(async (_request: { addr: string; params: unknown[] }) => ({ ok: true, data: { success: true } }));
  const service = new CsocketApiService({
    getStatus: () => ({ state: "connected" }), onStatus: vi.fn(), send,
    onMessage: (cb: typeof receive) => { receive = cb; },
  } as unknown as CppSocketClient);
  service.wireClientEvents();
  service.configure({ projectId: "stage" });
  window.csocketApi = {
    setAxisDetailSelection: async (ids: number[], diagnostics: number[]) =>
      service.setAxisDetailSelection(1, ids, diagnostics, frame => handler?.(frame)),
    onAxisDetailFrame: (cb: typeof handler) => { handler = cb; return () => { handler = undefined; }; },
  } as Window["csocketApi"];
  render(
    <ConsoleNavProvider activeNav="control" navigate={vi.fn()}>
      <SelectionProvider><ControlLayoutProvider><ControlPanels /></ControlLayoutProvider></SelectionProvider>
    </ConsoleNavProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "电机" }));
  for (const id of [7, 8, 9, 10]) {
    fireEvent.click(screen.getByRole("checkbox", { name: new RegExp(`^选择电机 ${id} `) }));
  }
  expect(screen.getByRole("tab", { name: "详情", selected: true })).toBeDefined();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(450);
    expect(send.mock.calls.map(([request]) => [request.addr, request.params])).toEqual(
      [7, 8, 9, 10].map(deviceId => ["0x0031", [{ deviceId }]]),
    );
    receive({ OptCmd: "Info|axis", addr: "", messageId: "base-push", result: {
      success: true, data: [7, 8, 9, 10].map(deviceId => ({ deviceId, actualSpeed: deviceId * 10 })),
    } });
    receive({ OptCmd: "Info|axis", addr: "0x0031", projectId: "stage", messageId: "independent-push", result: {
      success: true, data: [
        { deviceId: 7, motorPhaseCurrent: 0, commandSpeed: 22 },
        { deviceId: 8, motorPhaseCurrent: 7.4, commandSpeed: 33 },
        { deviceId: 9, motorPhaseCurrent: 5.1, commandSpeed: 44 },
        { deviceId: 10, motorPhaseCurrent: 5.0, commandSpeed: 55 },
        { deviceId: 99, motorPhaseCurrent: 77 },
      ],
    } });
    await vi.advanceTimersByTimeAsync(200);
  });
  fireEvent.click(screen.getByRole("button", { name: "在弹窗中查看监控详情" }));
  const modal = within(screen.getByRole("dialog"));
  expect(modal.getByText("近 30 秒")).toBeDefined();
  expect(modal.getAllByLabelText(/相电流 · 电机/)).toHaveLength(4);
  expect(modal.getByRole("cell", { name: "0.0" })).toBeDefined();
  expect(modal.getByRole("cell", { name: "7.4" })).toBeDefined();
  expect(modal.queryByText("77.0")).toBeNull();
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
