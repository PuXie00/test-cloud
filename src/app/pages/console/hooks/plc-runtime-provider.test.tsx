// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { toast } from "sonner";
import { DISCONNECTED_MASTER_STATUS } from "@shared/csocket/plc-master-status";
import type { CppAckResult } from "@shared/csocket/types";
import { ProjectProvider } from "@/app/project/project-provider";
import {
  installMemoryProjectAPI,
  uninstallMemoryProjectAPI,
} from "@/app/project/install-memory-project-api";
import {
  GZ_2025_RECORD,
  SH_BALLET_RECORD,
} from "@/app/project/test-fixtures";
import { useProject } from "@/app/project/use-project";
import { panel } from "@/app/panel/panel-events";
import type { PanelStatus } from "@shared/panel/types";
import { PlcRuntimeProvider, usePlcRuntime } from "./plc-runtime-provider";
import { isPreparationStale } from "./plc-sessions";
import { useMasterScan } from "./use-master-scan";
import { ProjectStoreProvider } from "./use-project-store";

beforeEach(() => {
  installMemoryProjectAPI();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  uninstallMemoryProjectAPI();
  delete window.csocketApi;
});

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(
    ProjectProvider,
    null,
    createElement(ProjectStoreProvider, null, createElement(PlcRuntimeProvider, null, children)),
  );

const installMasterStatusMocks = () => {
  let pollingApply: ((msg: unknown) => void) | undefined;
  const getMasterStatusSnapshot = vi.fn(async () => ({ success: true, data: [] }));
  const onReadMasterStatusPolling = vi.fn((apply: (msg: unknown) => void) => {
    pollingApply = apply;
    return () => {
      pollingApply = undefined;
    };
  });
  const openProject = vi.fn(async () => ({ success: true, data: [] }));
  const scanAllMaster = vi.fn(async (): Promise<CppAckResult> => ({
    success: true,
    data: [{ ip: "10.0.0.1", plcModel: 1, axis: [] }],
  }));
  window.csocketApi = {
    onReadMasterStatusPolling,
    getMasterStatusSnapshot,
    onVerifyProject: () => () => {},
    openProject,
    scanAllMaster,
  } as unknown as Window["csocketApi"];
  return {
    getMasterStatusSnapshot,
    onReadMasterStatusPolling,
    openProject,
    scanAllMaster,
    applyPolling: (msg: unknown) => pollingApply?.(msg),
  };
};

describe("PlcRuntimeProvider master status", () => {
  it("扫描超时显示警告并保留上次结果，正常返回空列表时才提示未发现主控", async () => {
    const { scanAllMaster } = installMasterStatusMocks();
    const warning = vi.spyOn(toast, "warning").mockReturnValue(3);
    const error = vi.spyOn(toast, "error").mockReturnValue(1);
    const success = vi.spyOn(toast, "success").mockReturnValue(2);
    const { result } = renderHook(() => ({
      project: useProject(), plc: usePlcRuntime(), manual: useMasterScan(),
    }), { wrapper });
    await waitFor(() => expect(result.current.project.loading).toBe(false));
    await act(async () => { await result.current.plc.scanAll(); });
    const previous = result.current.plc.scan;
    expect(previous.masters).toHaveLength(1);

    for (const reply of [
      { success: false, code: 103, data: [] },
      { success: true, code: "103", data: [] },
    ]) {
      warning.mockClear();
      scanAllMaster.mockResolvedValueOnce(reply);
      await act(async () => result.current.manual.startScan());
      expect(warning.mock.calls).toEqual([["扫描主控超时"]]);
      expect(error).not.toHaveBeenCalled();
      expect(success).not.toHaveBeenCalled();
      expect(result.current.manual.results.open).toBe(false);
      expect(result.current.plc.scan).toEqual({ ...previous, error: "扫描主控超时" });
    }

    warning.mockClear();
    scanAllMaster.mockResolvedValueOnce({ success: false, code: 1, message: "PLC 应答超时", data: [] });
    await act(async () => result.current.manual.startScan());
    expect(error.mock.calls).toEqual([["扫描失败"]]);
    expect(warning).not.toHaveBeenCalled();
    expect(success).not.toHaveBeenCalled();

    scanAllMaster.mockResolvedValueOnce({ success: true, code: 0, data: [] });
    await act(async () => result.current.manual.startScan());
    expect(success).toHaveBeenCalledWith("未发现主控");
    expect(result.current.plc.scan).toMatchObject({ error: null, masters: [], scanning: false });
  });

  it("按键板连不连都不影响主控会话；实体总停、切仿真后换新的，准备要重做", async () => {
    let publish!: (status: PanelStatus) => void;
    const setStopTargets = vi.fn();
    const desk: PanelStatus = { state: "offline", session: 7, consoleId: "desk" };
    window.panelApi = {
      onStatus: (cb) => { publish = cb; return () => {}; }, onInput: () => () => {},
      getStatus: async () => desk, setLights: () => {}, setStopTargets,
    };
    panel.connect();
    const plc = installMasterStatusMocks();
    const { result } = renderHook(() => ({ plc: usePlcRuntime(), project: useProject() }), { wrapper });
    await waitFor(() => expect(result.current.project.loading).toBe(false));
    expect(setStopTargets).not.toHaveBeenCalled();
    await act(async () => { await result.current.project.openProject(GZ_2025_RECORD.folderName); });
    const applyMasters = (simulating: (plcId: number) => boolean) => act(async () => plc.applyPolling({
      success: true,
      data: result.current.plc.runtimes.map(({ plcId }) => ({
        deviceId: plcId, plcModel: 1, masterStatus: 1, simulationStatus: simulating(plcId) ? 1 : 0, busStatus: 0,
      })),
    }));
    const now = () => result.current.plc.sessions.current;
    await applyMasters(() => true);
    const simulated = now();
    expect([...simulated.keys()].sort()).toEqual([1, 14]);
    // 只有 1 号切回实机：只换它的会话
    await applyMasters((plcId) => plcId === 14);
    const partly = now();
    expect(partly.get(14)).toBe(simulated.get(14));
    expect(isPreparationStale(simulated, partly)).toBe(true);
    await applyMasters(() => false);
    const live = now();
    act(() => publish({ ...desk, state: "online", session: 8 }));
    expect(now()).toBe(live);
    act(() => publish({ ...desk, state: "unverified", session: 9 }));
    expect(now()).toBe(live);
    act(() => publish({ ...desk, state: "online", session: 9, stopGeneration: 1, stopBlocked: true }));
    expect(result.current.plc.sessions.online).toBe(false);
    act(() => publish({ ...desk, state: "online", session: 9, stopGeneration: 1, stopBlocked: false }));
    expect(result.current.plc.sessions.online).toBe(true);
    expect(isPreparationStale(live, now())).toBe(true);
    expect(setStopTargets).toHaveBeenLastCalledWith(GZ_2025_RECORD.name, [14, 1]);
    await act(async () => { await result.current.project.openProject(SH_BALLET_RECORD.folderName); });
    expect(setStopTargets).toHaveBeenLastCalledWith(SH_BALLET_RECORD.name, []);
    expect(setStopTargets).not.toHaveBeenCalledWith(SH_BALLET_RECORD.name, [14, 1]);
    act(() => publish({ ...desk, state: "disabled" }));
    delete window.panelApi;
  });

  it("一台主控离线：只有它的模型和电机按离线，仿真只切连着的；重连后准备还能用，C++ 重连过就不能", async () => {
    const plc = installMasterStatusMocks();
    const setDeviceOwners = vi.fn(async () => undefined);
    const simulationSwitchPlc = vi.fn(async () => ({ success: true }));
    Object.assign(window.csocketApi!, { setDeviceOwners, simulationSwitchPlc });
    const { result } = renderHook(() => ({ plc: usePlcRuntime(), project: useProject() }), { wrapper });
    await waitFor(() => expect(result.current.project.loading).toBe(false));
    await act(async () => { await result.current.project.openProject(GZ_2025_RECORD.folderName); });
    const { motors } = result.current.project.currentProject!.document!.setup;
    const devicesOn = (plcId: number) => new Set(motors.filter((motor) => motor.plcId === plcId)
      .flatMap((motor) => motor.controlledObjectId === null ? [motor.id] : [motor.id, motor.controlledObjectId]));
    const owners = new Map((setDeviceOwners.mock.lastCall as unknown as [[number, number][]])[0]);
    expect([...devicesOn(1)].every((id) => owners.get(id) === 1)).toBe(true);

    const masters = (status14: number) => act(async () => plc.applyPolling({
      success: true, data: [[1, 1], [14, status14]].map(([deviceId, masterStatus]) => ({
        deviceId, plcModel: 1, masterStatus, simulationStatus: 0, busStatus: 0,
      })),
    }));
    await masters(1);
    expect(result.current.plc.offlineDeviceIds.size).toBe(0);
    const prepared = result.current.plc.sessions.current;
    const onPlc1 = [...devicesOn(1)];
    const key = result.current.plc.sessions.keyOf(onPlc1);
    await masters(DISCONNECTED_MASTER_STATUS);
    expect(result.current.plc.offlineDeviceIds).toEqual(devicesOn(14));
    expect(result.current.plc.summary).toMatchObject({ label: "PLC-01 离线", tone: "warning" });
    expect(result.current.plc.sessions.keyOf(onPlc1)).toBe(key);
    await act(async () => { await result.current.plc.setSimulationAll(true); });
    expect(simulationSwitchPlc).toHaveBeenCalledWith([{ deviceId: 1, switchFlag: 1 }]);

    await masters(1);
    expect(isPreparationStale(prepared, result.current.plc.sessions.current)).toBe(false);
    await act(async () => plc.applyPolling({ success: true, data: [] }));
    await masters(1);
    expect(isPreparationStale(prepared, result.current.plc.sessions.current)).toBe(true);
  });

  it("subscribes then requests snapshot", async () => {
    const getMasterStatusSnapshot = vi.fn(async () => ({ success: true, data: [] }));
    const onReadMasterStatusPolling = vi.fn(() => () => {});
    window.csocketApi = {
      onReadMasterStatusPolling,
      getMasterStatusSnapshot,
      onVerifyProject: () => () => {},
    } as unknown as Window["csocketApi"];

    renderHook(() => usePlcRuntime(), { wrapper });

    await waitFor(() => {
      expect(onReadMasterStatusPolling).toHaveBeenCalled();
      expect(getMasterStatusSnapshot).toHaveBeenCalled();
    });
  });

  it("clears master status and scan results when project id changes", async () => {
    const mocks = installMasterStatusMocks();

    const { result } = renderHook(
      () => ({
        plc: usePlcRuntime(),
        project: useProject(),
      }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.project.loading).toBe(false));

    await act(async () => {
      await result.current.project.openProject(GZ_2025_RECORD.folderName);
    });
    await waitFor(() => expect(result.current.project.currentProject?.id).toBe("gz-2025"));

    await act(async () => {
      mocks.applyPolling({
        success: true,
        data: [
          {
            deviceId: 1,
            plcModel: 1,
            masterStatus: 1,
            simulationStatus: 0,
            busStatus: 0,
          },
        ],
      });
    });
    await waitFor(() =>
      expect(result.current.plc.getPlcRuntime(1).lifecycle).toBe("normal"),
    );

    // 打开有主控的工程自动扫描一次
    await waitFor(() => expect(result.current.plc.scan.masters).toHaveLength(1));
    expect(mocks.scanAllMaster).toHaveBeenCalledTimes(1);

    await act(async () => {
      await result.current.project.openProject(SH_BALLET_RECORD.folderName);
    });
    await waitFor(() =>
      expect(result.current.project.currentProject?.id).toBe("sh-ballet"),
    );
    await waitFor(() => expect(result.current.plc.scan.masters).toBeNull());
    // 没有主控的工程不扫描（换工程那一刻手里还是上个工程的主控，也不能拿来触发）
    expect(mocks.scanAllMaster).toHaveBeenCalledTimes(1);

    await act(async () => {
      await result.current.project.openProject(GZ_2025_RECORD.folderName);
    });
    await waitFor(() =>
      expect(result.current.project.currentProject?.id).toBe("gz-2025"),
    );
    await waitFor(() =>
      expect(result.current.plc.getPlcRuntime(1).connection).toBe("disconnected"),
    );
    // 再打开有主控的工程又扫描一次
    await waitFor(() => expect(mocks.scanAllMaster).toHaveBeenCalledTimes(2));
  });

  it("rescans when a monitored master's master, simulation or bus status changes", async () => {
    const mocks = installMasterStatusMocks();
    const { result } = renderHook(
      () => ({
        plc: usePlcRuntime(),
        project: useProject(),
      }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.project.loading).toBe(false));
    await act(async () => {
      await result.current.project.openProject(GZ_2025_RECORD.folderName);
    });
    await waitFor(() => expect(result.current.project.currentProject?.id).toBe("gz-2025"));

    let status = {
      deviceId: 1,
      plcModel: 1,
      masterStatus: 1,
      simulationStatus: 0,
      busStatus: 0,
    };
    const push = async (overrides: Partial<typeof status>) => {
      status = { ...status, ...overrides };
      await act(async () => {
        mocks.applyPolling({ success: true, data: [status] });
      });
    };

    // 首次收到状态只记下，扫描只有打开工程的那一次
    await push({});
    await waitFor(() => expect(result.current.plc.scan.masters).toHaveLength(1));
    expect(mocks.scanAllMaster).toHaveBeenCalledTimes(1);

    await push({ plcModel: 2 });
    expect(mocks.scanAllMaster).toHaveBeenCalledTimes(1);

    const changes: Partial<typeof status>[] = [
      { busStatus: 1 },
      { simulationStatus: 1 },
      { masterStatus: 2 },
    ];
    for (const [offset, change] of changes.entries()) {
      await push(change);
      await waitFor(() => expect(mocks.scanAllMaster).toHaveBeenCalledTimes(offset + 2));
      await waitFor(() => expect(result.current.plc.scan.scanning).toBe(false));
    }
  });

  it("re-pulls the snapshot after a project switch when the main process sends no new frame", async () => {
    const mocks = installMasterStatusMocks();
    mocks.getMasterStatusSnapshot.mockResolvedValue({
      success: true,
      data: [
        {
          deviceId: 1,
          plcModel: 1,
          masterStatus: 1,
          simulationStatus: 0,
          busStatus: 0,
        },
      ],
    } as never);

    const { result } = renderHook(
      () => ({
        plc: usePlcRuntime(),
        project: useProject(),
      }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.project.loading).toBe(false));
    await act(async () => {
      await result.current.project.openProject(GZ_2025_RECORD.folderName);
    });
    await waitFor(() =>
      expect(result.current.plc.getPlcRuntime(1).lifecycle).toBe("normal"),
    );
    const callsBeforeSwitch = mocks.getMasterStatusSnapshot.mock.calls.length;

    await act(async () => {
      await result.current.project.openProject(SH_BALLET_RECORD.folderName);
    });
    await waitFor(() =>
      expect(result.current.project.currentProject?.id).toBe("sh-ballet"),
    );
    await waitFor(() =>
      expect(mocks.getMasterStatusSnapshot.mock.calls.length).toBeGreaterThan(callsBeforeSwitch),
    );
    await waitFor(() =>
      expect(result.current.plc.getPlcRuntime(1).lifecycle).toBe("normal"),
    );
  });
});
