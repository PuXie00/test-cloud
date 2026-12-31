import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ProjectContext } from "@/app/project/project-provider";
import type { CppAckResult } from "../../../../../shared/csocket/types";
import type {
  ControlledObjectSnapshot,
  MotorMonitorSnapshot,
} from "../components/monitor-grid/monitor-data";
import {
  buildMotorSnapshots,
  buildObjectSnapshots,
  ingestPollingFrame,
  mergePollingSnapshot,
  type AxisInfoPollingItem,
  type ModelInfoPollingItem,
} from "./monitor-polling";
import { useOfflineDeviceIds, useTelemetryListening } from "./plc-runtime-provider";
import { useProjectStore } from "./use-project-store";

type ControlledObjectsContextValue = {
  snapshots: ControlledObjectSnapshot[];
  getById: (id: number) => ControlledObjectSnapshot | undefined;
  motorSnapshots: MotorMonitorSnapshot[];
};

const ControlledObjectsContext = createContext<ControlledObjectsContextValue | null>(null);

type ControlledObjectsProviderProps = { children: ReactNode };

/** 去掉主控不能用的设备。连着但挂起、工程不匹配的主控还在上报，那些读数也不能算 */
const withoutOffline = <T,>(live: ReadonlyMap<number, T>, offline: ReadonlySet<number>): ReadonlyMap<number, T> =>
  offline.size === 0 ? live : new Map([...live].filter(([id]) => !offline.has(id)));

export const ControlledObjectsProvider = ({ children }: ControlledObjectsProviderProps) => {
  const { objects, motors } = useProjectStore();

  const modelLiveRef = useRef(new Map<number, ModelInfoPollingItem>());
  // 断线后仍记着最后的位置，离线影子从这里接着调。物体 id 会在工程间重复，换工程就清掉
  const projectId = useContext(ProjectContext)?.currentProject?.id;
  const modelLastRef = useRef({ projectId, byId: new Map<number, ModelInfoPollingItem>() });
  if (modelLastRef.current.projectId !== projectId) modelLastRef.current = { projectId, byId: new Map() };
  const axisLiveRef = useRef(new Map<number, AxisInfoPollingItem>());
  const [tick, setTick] = useState(0);
  const bump = useCallback(() => setTick((value) => value + 1), []);
  const listening = useTelemetryListening();
  const offline = useOfflineDeviceIds();

  const setModelLive = useCallback((next: Map<number, ModelInfoPollingItem>) => {
    modelLiveRef.current = next;
    for (const [id, item] of next) modelLastRef.current.byId.set(id, item);
  }, []);

  /** 主进程只在数值变化时转发，静止的设备一帧都收不到，从它的缓存补当前值 */
  const fillFromMain = useCallback(async (isCurrent: () => boolean) => {
    const api = window.csocketApi;
    const [modelSnapshot, axisSnapshot] = await Promise.all([
      api?.getModelInfoSnapshot?.(),
      api?.getAxisInfoSnapshot?.(),
    ]);
    if (!isCurrent()) return;
    if (modelSnapshot) {
      setModelLive(mergePollingSnapshot(
        modelLiveRef.current,
        modelSnapshot as CppAckResult<ModelInfoPollingItem>,
      ));
    }
    if (axisSnapshot) {
      axisLiveRef.current = mergePollingSnapshot(
        axisLiveRef.current,
        axisSnapshot as CppAckResult<AxisInfoPollingItem>,
      );
    }
    bump();
  }, [bump, setModelLive]);

  useEffect(() => {
    if (!listening) {
      // 一台主控都不能用时不监听，已收到的值也清掉：物体、电机都按离线显示
      if (modelLiveRef.current.size > 0 || axisLiveRef.current.size > 0) {
        modelLiveRef.current = new Map();
        axisLiveRef.current = new Map();
        bump();
      }
      return;
    }
    const api = window.csocketApi;
    if (!api?.onReadModelInfoPolling || !api?.onReadAxisInfoPolling) return;
    let cancelled = false;
    const offModel = api.onReadModelInfoPolling((msg) => {
      setModelLive(ingestPollingFrame(
        modelLiveRef.current,
        msg as CppAckResult<ModelInfoPollingItem>,
      ));
      bump();
    });
    const offAxis = api.onReadAxisInfoPolling((msg) => {
      axisLiveRef.current = ingestPollingFrame(
        axisLiveRef.current,
        msg as CppAckResult<AxisInfoPollingItem>,
      );
      bump();
    });
    void fillFromMain(() => !cancelled);
    return () => {
      cancelled = true;
      offModel();
      offAxis();
    };
  }, [listening, bump, setModelLive, fillFromMain]);

  // 一台主控不能用了，它的设备手上的读数作废；恢复后也不用原来的，从主进程补。断开过的，主进程要等它重新上报才有
  const knownOffline = useRef(offline);
  useEffect(() => {
    const before = knownOffline.current;
    knownOffline.current = offline;
    if (before === offline) return;
    const outdated = new Set([...before, ...offline]);
    modelLiveRef.current = new Map(withoutOffline(modelLiveRef.current, outdated));
    axisLiveRef.current = new Map(withoutOffline(axisLiveRef.current, outdated));
    if (![...before].some((id) => !offline.has(id))) return;
    let cancelled = false;
    void fillFromMain(() => !cancelled);
    return () => { cancelled = true; };
  }, [offline, fillFromMain]);

  const snapshots = useMemo(
    () => buildObjectSnapshots(objects, withoutOffline(modelLiveRef.current, offline), modelLastRef.current.byId),
    [objects, tick, offline],
  );
  const motorSnapshots = useMemo(
    () => buildMotorSnapshots(motors, withoutOffline(axisLiveRef.current, offline)),
    [motors, tick, offline],
  );

  const value = useMemo<ControlledObjectsContextValue>(
    () => ({
      snapshots,
      motorSnapshots,
      getById: (id) => snapshots.find((entry) => entry.descriptor.id === id),
    }),
    [snapshots, motorSnapshots],
  );

  return (
    <ControlledObjectsContext.Provider value={value}>{children}</ControlledObjectsContext.Provider>
  );
};

export const useOptionalControlledObjects = (): ControlledObjectsContextValue | null =>
  useContext(ControlledObjectsContext);

export const useControlledObjects = (): ControlledObjectsContextValue => {
  const value = useContext(ControlledObjectsContext);
  if (!value) throw new Error("useControlledObjects must be used inside ControlledObjectsProvider");
  return value;
};
