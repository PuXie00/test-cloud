import { usePermissions } from "@/app/auth/permissions";
import { panel } from "@/app/panel/panel-events";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { isCppAckFailed, isCppAckOk } from "@shared/csocket/ack";
import { LOG_RESULT } from "@shared/csocket/operation-log";
import type { PlcMasterStatus } from "@shared/csocket/plc-master-status";
import {
  composePlcRuntime,
  hasMasterScanTriggerChange,
  replaceMasterStatusMap,
  shouldApplyMasterStatusSnapshot,
  simulationTargets,
} from "./plc-master-runtime";
import { reconcilePlcOnline, type PlcOnline } from "./plc-online";
import {
  INITIAL_MASTER_SCAN_STATE,
  type MasterScanState,
  type PlcRuntimeState,
  type ScannedMaster,
} from "./plc-runtime-types";
import { useProject } from "@/app/project/use-project";
import { isPlcUsable, summarizePlcs, type PlcSummary } from "./plc-status";
import {
  deviceOwnersOf,
  deviceSessions,
  nextPlcSessions,
  NO_DEVICE_SESSIONS,
  NO_PLC_SESSIONS,
  type DeviceSessions,
} from "./plc-sessions";
import { useProjectStore } from "./use-project-store";
import {
  getLastOpenProjectAck,
  ingestProjectVerifyFrame,
  isFailedOpenProjectVerifyAck,
  pruneProjectVerifyMap,
  shouldShowProjectMismatchDialog,
  subscribeLastOpenProjectAck,
  toOpenProjectCppAck,
  type PlcVerifyRecord,
} from "./project-verify";

type PlcRuntimeContextValue = {
  getPlcRuntime: (plcId: number) => PlcRuntimeState;
  /** 当前工程主控对应的 runtime 列表（顺序与 plcs 一致） */
  runtimes: PlcRuntimeState[];
  /** 头部显示用：一句话加每台主控的状态 */
  summary: PlcSummary;
  /** 按模型、电机查它所在主控的会话。各主控互不影响 */
  sessions: DeviceSessions;
  /** 所在主控现在不能用的模型和电机，都按离线处理 */
  offlineDeviceIds: ReadonlySet<number>;
  /** 最近一次扫描主控；工程结构的「在线」只看它 */
  scan: MasterScanState;
  /** 按扫描结果对出来的主控 / 电机在线情况 */
  getPlcOnline: (plcId: number) => PlcOnline;
  /** 扫描主控；正在扫描时复用同一次。失败时抛错（扫描状态记下原因） */
  scanAll: () => Promise<ScannedMaster[]>;
  /** 后台扫描：不弹提示，失败只记在扫描状态里（新增主控后、打开工程时用） */
  scanInBackground: () => void;
  setSimulation: (plcId: number, enabled: boolean) => Promise<void>;
  setSimulationAll: (enabled: boolean) => Promise<void>;
  /** PLC 应答成功时返回 true */
  allStopAll: () => Promise<boolean>;
  simulationSwitchPending: boolean;
  shouldShowMismatchDialog: boolean;
  markMismatchDialogConsumed: () => void;
};

const PlcRuntimeContext = createContext<PlcRuntimeContextValue | null>(null);

const NO_DEVICES: ReadonlySet<number> = new Set();

class MasterScanTimeout extends Error {}

export const reportMasterScanFailure = (err: unknown) => {
  if (err instanceof MasterScanTimeout) toast.warning(err.message);
  else toast.error(err instanceof Error ? err.message : "扫描失败");
};

const describeScanFailure = (result: unknown): string => {
  const code = (result as { code?: unknown } | null | undefined)?.code;
  if (code === "NOT_CONNECTED" || code === "SEND_FAILED") return "扫描失败：控制服务未连接";
  return "扫描失败";
};

export const PlcRuntimeProvider = ({ children }: { children: ReactNode }) => {
  const { currentProject } = useProject();
  const projectId = currentProject?.id;
  const { plcs, motors } = useProjectStore();
  const plcsRef = useRef(plcs);
  plcsRef.current = plcs;
  // 切换仿真要「主控操作」：界面已只读，这里再拦一次
  const canOperateMaster = usePermissions().can("build.plc");
  const canOperateMasterRef = useRef(canOperateMaster);
  canOperateMasterRef.current = canOperateMaster;
  const [scan, setScan] = useState<MasterScanState>(INITIAL_MASTER_SCAN_STATE);
  const scanInFlightRef = useRef<Promise<ScannedMaster[]> | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // link 在 C++ 断开清空主控状态后加一：C++ 可能重启过，之前交给它的准备不能再用
  const [{ masterById, link }, setMasters] = useState<{ masterById: Map<number, PlcMasterStatus>; link: number }>(
    () => ({ masterById: new Map(), link: 0 }),
  );
  const [simulationSwitchPending, setSimulationSwitchPending] = useState(false);
  const [verifyByPlcId, setVerifyByPlcId] = useState<Map<number, PlcVerifyRecord>>(
    () => new Map(),
  );
  const [mismatchDialogConsumed, setMismatchDialogConsumed] = useState(false);
  const lastOpenAck = useSyncExternalStore(
    subscribeLastOpenProjectAck,
    getLastOpenProjectAck,
    getLastOpenProjectAck,
  );
  const appliedOpenAckRef = useRef<unknown>(undefined);

  useEffect(() => {
    const known = new Set(plcs.map((plc) => plc.id));
    const ackChanged = appliedOpenAckRef.current !== lastOpenAck;
    if (ackChanged) {
      appliedOpenAckRef.current = lastOpenAck;
      setMismatchDialogConsumed(false);
    }
    const failedOpen = isFailedOpenProjectVerifyAck(lastOpenAck);
    if (failedOpen) {
      const ack = toOpenProjectCppAck(lastOpenAck);
      setVerifyByPlcId((prev) => ingestProjectVerifyFrame(prev, ack?.data, known));
    } else {
      setVerifyByPlcId((prev) => pruneProjectVerifyMap(prev, known));
    }
  }, [plcs, lastOpenAck]);

  // 换工程清掉上一次的扫描结果，扫描中的那次回来照常记下（扫的是网络，不分工程）
  const autoScannedProjectRef = useRef<string | null>(null);
  // 子组件的 effect 先于工程数据层换数据：换工程这一刻的 plcs 还是上一个工程的
  const plcsAtProjectSwitchRef = useRef<typeof plcs | null>(null);
  // 每台主控最后一次的状态；主进程断线清空后重连，也拿断线前的状态比
  const knownMasterStatusRef = useRef(new Map<number, PlcMasterStatus>());
  useEffect(() => {
    autoScannedProjectRef.current = null;
    plcsAtProjectSwitchRef.current = plcsRef.current;
    knownMasterStatusRef.current = new Map();
    setScan((prev) => ({ ...INITIAL_MASTER_SCAN_STATE, scanning: prev.scanning }));
  }, [projectId]);

  useEffect(() => {
    const api = window.csocketApi;
    if (!api?.onVerifyProject) return;
    const off = api.onVerifyProject((msg) => {
      const known = new Set(plcsRef.current.map((plc) => plc.id));
      setVerifyByPlcId((prev) => ingestProjectVerifyFrame(prev, msg.data, known));
    });
    return off;
  }, []);

  // 主进程只在主控状态变化时广播；切换工程后同一批主控状态不变就不会再推，必须按工程重拉快照
  useEffect(() => {
    const api = window.csocketApi;
    if (!api?.onReadMasterStatusPolling) return;
    let received = false;
    let cancelled = false;
    const apply = (msg: unknown) => {
      if (cancelled) return;
      const next = replaceMasterStatusMap(msg);
      if (!next) return;
      received = true;
      setMasters((prev) => ({
        masterById: next,
        link: next.size === 0 && prev.masterById.size > 0 ? prev.link + 1 : prev.link,
      }));
    };
    const off = api.onReadMasterStatusPolling(apply);
    void (async () => {
      if (!api.getMasterStatusSnapshot) return;
      const snap = await api.getMasterStatusSnapshot();
      if (cancelled) return;
      if (!shouldApplyMasterStatusSnapshot(received)) return;
      apply(snap);
    })();
    return () => {
      cancelled = true;
      off();
    };
  }, [projectId]);

  const markMismatchDialogConsumed = useCallback(() => {
    setMismatchDialogConsumed(true);
  }, []);

  const getPlcRuntime = useCallback(
    (plcId: number): PlcRuntimeState =>
      composePlcRuntime(plcId, {
        masterById,
        verify: verifyByPlcId.get(plcId),
      }),
    [masterById, verifyByPlcId],
  );

  const runtimes = useMemo(
    () => plcs.map((plc) => getPlcRuntime(plc.id)),
    [plcs, getPlcRuntime],
  );

  const summary = useMemo(() => summarizePlcs(runtimes), [runtimes]);
  const board = useSyncExternalStore(panel.subscribeStatus, panel.getStatus);
  const hardwareEnabled = board.state !== "disabled";
  const projectName = currentProject?.name ?? "";
  const projectPlcs = currentProject?.document?.setup.plcs;
  useEffect(() => {
    if (hardwareEnabled && projectName && projectPlcs) {
      // 工程名和主控取自同一份工程快照，切换工程时不会组合出新工程名和旧主控。
      window.panelApi?.setStopTargets?.(projectName, projectPlcs.map((plc) => plc.id));
    }
  }, [hardwareEnabled, projectName, projectPlcs]);

  const owners = useMemo(() => deviceOwnersOf(motors), [motors]);
  useEffect(() => {
    void window.csocketApi?.setDeviceOwners?.([...owners]);
  }, [owners]);
  // 主控状态每帧都可能是新对象，能用的主控没变就不重算
  const usableKey = runtimes.flatMap((plc) => isPlcUsable(plc) ? [`${plc.plcId}:${plc.simulation ? 1 : 0}`] : []).join(",");
  const usablePlcs = useMemo(() => usableKey === "" ? [] : usableKey.split(",").map((item) => {
    const [plcId, simulation] = item.split(":");
    return { plcId: Number(plcId), simulation: simulation === "1" };
  }), [usableKey]);
  // 总停、切仿真的指令在途时都不能起动运动，结束后算新的会话
  const motionBlocked = board.stopBlocked === true || simulationSwitchPending;
  const sessionBasis = `${projectId ?? ""}/${link}/${board.stopGeneration ?? 0}`;
  const plcSessionsRef = useRef(NO_PLC_SESSIONS);
  const plcSessions = useMemo(() => {
    plcSessionsRef.current = nextPlcSessions(plcSessionsRef.current, motionBlocked ? [] : usablePlcs, sessionBasis);
    return plcSessionsRef.current;
  }, [usablePlcs, motionBlocked, sessionBasis]);
  const disconnectedKey = runtimes.flatMap((plc) => plc.connection === "connected" ? [] : [plc.plcId]).join(",");
  const sessions = useMemo(
    () => deviceSessions(plcSessions, owners, new Set(disconnectedKey === "" ? [] : disconnectedKey.split(",").map(Number))),
    [plcSessions, owners, disconnectedKey],
  );
  const offlineDeviceIds = useMemo(() => {
    const usable = new Set(usablePlcs.map(({ plcId }) => plcId));
    const ids = [...owners].flatMap(([deviceId, plcId]) => usable.has(plcId) ? [] : [deviceId]);
    return ids.length > 0 ? new Set(ids) : NO_DEVICES;
  }, [owners, usablePlcs]);

  const shouldShowMismatchDialog = useMemo(
    () => shouldShowProjectMismatchDialog(runtimes, mismatchDialogConsumed),
    [runtimes, mismatchDialogConsumed],
  );

  const onlineByPlcId = useMemo(() => {
    const map = new Map<number, PlcOnline>();
    for (const plc of plcs) map.set(plc.id, reconcilePlcOnline(plc, motors, scan.masters));
    return map;
  }, [motors, plcs, scan.masters]);

  const getPlcOnline = useCallback(
    (plcId: number): PlcOnline =>
      onlineByPlcId.get(plcId) ??
      reconcilePlcOnline({ id: plcId, ip: "", masterTypeId: "" }, [], scan.masters),
    [onlineByPlcId, scan.masters],
  );

  const scanAll = useCallback((): Promise<ScannedMaster[]> => {
    if (scanInFlightRef.current) return scanInFlightRef.current;
    setScan((prev) => (prev.scanning ? prev : { ...prev, scanning: true }));
    const run = (async () => {
      // 让下面先把这次记进 scanInFlightRef，同步出错时 finally 也不会把它留在里面
      await Promise.resolve();
      try {
        const send = window.csocketApi?.scanAllMaster;
        if (!send) throw new Error("控制服务不可用");
        const result = await send([]);
        if (Number(result?.code) === LOG_RESULT.timeout) throw new MasterScanTimeout("扫描主控超时");
        if (!isCppAckOk(result) || !Array.isArray(result.data)) {
          throw new Error(describeScanFailure(result));
        }
        const masters = result.data as ScannedMaster[];
        if (mountedRef.current) {
          setScan({ masters, at: Date.now(), scanning: false, error: null });
        }
        return masters;
      } catch (err) {
        const error = err instanceof Error && err.message ? err : new Error("扫描失败");
        if (mountedRef.current) {
          setScan((prev) => ({ ...prev, scanning: false, error: error.message }));
        }
        throw error;
      } finally {
        scanInFlightRef.current = null;
      }
    })();
    scanInFlightRef.current = run;
    return run;
  }, []);

  const scanInBackground = useCallback(() => {
    void scanAll().catch(() => {});
  }, [scanAll]);

  // 打开有主控的工程时扫描一次，工程结构才知道哪些主控、电机在线（每次打开一次）
  useEffect(() => {
    if (!projectId || plcs.length === 0) return;
    if (plcs === plcsAtProjectSwitchRef.current) return;
    if (autoScannedProjectRef.current === projectId) return;
    autoScannedProjectRef.current = projectId;
    scanInBackground();
  }, [plcs, projectId, scanInBackground]);

  // 当前监控主控的主控 / 仿真 / 总线状态变了也后台扫描；正在扫描时复用那一次
  useEffect(() => {
    const known = knownMasterStatusRef.current;
    const changed = hasMasterScanTriggerChange(known, masterById);
    for (const [deviceId, status] of masterById) known.set(deviceId, status);
    if (changed) scanInBackground();
  }, [masterById, scanInBackground]);

  const setSimulationAll = useCallback(async (enabled: boolean) => {
    const send = window.csocketApi?.simulationSwitchPlc;
    if (!send || !canOperateMasterRef.current) return;
    const targets = simulationTargets(runtimes);
    if (targets.length === 0) return;
    setSimulationSwitchPending(true);
    try {
      const result = await send(
        targets.map(({ plcId }) => ({
          deviceId: plcId,
          switchFlag: enabled ? 1 : 0,
        })),
      );
      if (isCppAckFailed(result)) toast.error("仿真切换失败");
    } catch {
      toast.error("仿真切换失败");
    } finally {
      setSimulationSwitchPending(false);
    }
  }, [runtimes]);

  const setSimulation = useCallback(
    async (_plcId: number, enabled: boolean) => {
      await setSimulationAll(enabled);
    },
    [setSimulationAll],
  );

  const allStopAll = useCallback(async () => {
    const send = window.csocketApi?.allStopPlc;
    if (!send) return false;
    if (plcs.length === 0) return false;
    try {
      const result = await send(plcs.map((plc) => ({ deviceId: plc.id })));
      return isCppAckOk(result);
    } catch {
      return false;
    }
  }, [plcs]);

  const value = useMemo(
    () => ({
      getPlcRuntime,
      runtimes,
      summary,
      sessions,
      offlineDeviceIds,
      scan,
      getPlcOnline,
      scanAll,
      scanInBackground,
      setSimulation,
      setSimulationAll,
      allStopAll,
      simulationSwitchPending,
      shouldShowMismatchDialog,
      markMismatchDialogConsumed,
    }),
    [
      getPlcRuntime,
      runtimes,
      scan,
      getPlcOnline,
      scanAll,
      scanInBackground,
      setSimulation,
      setSimulationAll,
      allStopAll,
      simulationSwitchPending,
      summary,
      sessions,
      offlineDeviceIds,
      shouldShowMismatchDialog,
      markMismatchDialogConsumed,
    ],
  );

  return <PlcRuntimeContext.Provider value={value}>{children}</PlcRuntimeContext.Provider>;
};

export const usePlcRuntime = () => {
  const context = useContext(PlcRuntimeContext);
  if (!context) {
    throw new Error("usePlcRuntime must be used within PlcRuntimeProvider");
  }
  return context;
};

/** 按模型、电机查所在主控的会话；不在 PlcRuntimeProvider 里时都查不到 */
export const usePlcSessions = (): DeviceSessions => useContext(PlcRuntimeContext)?.sessions ?? NO_DEVICE_SESSIONS;

/**
 * 有一台主控能用就处理 Info|model / Info|axis / Info|act，不能用的那几台由 useOfflineDeviceIds 单独按离线算；
 * 一台都不能用时不处理。不在 PlcRuntimeProvider 里（只渲染局部的单元测试）时按能用。
 */
export const useTelemetryListening = (): boolean => {
  const context = useContext(PlcRuntimeContext);
  return context ? context.runtimes.some(isPlcUsable) : true;
};

/** 所在主控不能用（离线、挂起、工程不匹配等）的模型和电机；成员不变时引用不变 */
export const useOfflineDeviceIds = (): ReadonlySet<number> =>
  useContext(PlcRuntimeContext)?.offlineDeviceIds ?? NO_DEVICES;
