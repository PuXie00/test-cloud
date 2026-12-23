// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { toast } from "sonner";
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

  it("keeps physical Ready whatever the desk does while the PLC remains live, and invalidates it after a physical stop or a simulation switch", async () => {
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
    await applyMasters(() => true);
    const simulated = result.current.plc.physicalSession;
    expect(typeof simulated).toBe("symbol");
    await applyMasters((plcId) => plcId === 14);
    const partlySimulated = result.current.plc.physicalSession;
    expect(typeof partlySimulated).toBe("symbol");
    expect(partlySimulated).not.toBe(simulated);
    await applyMasters(() => false);
    const token = result.current.plc.physicalSession;
    expect(token).not.toBe(partlySimulated);
    expect(typeof token).toBe("symbol");
    act(() => publish({ ...desk, state: "online", session: 8 }));
    expect(result.current.plc.physicalSession).toBe(token);
    act(() => publish({ ...desk, state: "unverified", session: 9 }));
    expect(result.current.plc.physicalSession).toBe(token);
    act(() => publish({ ...desk, state: "online", session: 9, stopBlocked: true }));
    expect(result.current.plc.physicalSession).toBeNull();
    act(() => publish({ ...desk, state: "online", session: 9, stopBlocked: false }));
    expect(typeof result.current.plc.physicalSession).toBe("symbol");
    expect(result.current.plc.physicalSession).not.toBe(token);
    expect(setStopTargets).toHaveBeenLastCalledWith(GZ_2025_RECORD.name, [14, 1]);
    await act(async () => { await result.current.project.openProject(SH_BALLET_RECORD.folderName); });
    expect(setStopTargets).toHaveBeenLastCalledWith(SH_BALLET_RECORD.name, []);
    expect(setStopTargets).not.toHaveBeenCalledWith(SH_BALLET_RECORD.name, [14, 1]);
    act(() => publish({ ...desk, state: "disabled" }));
    delete window.panelApi;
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
