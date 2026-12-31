import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { isCppAckFailed, isCppAckOk } from "@shared/csocket/ack";
import { VIRTUAL_AXES } from "@/app/project/manual-jog";
import { ProjectContext } from "@/app/project/project-provider";
import {
  goObjectInfoFromSetup,
  planGo,
  type GoObjectInfo,
  type GoPlan,
  type GoTiming,
} from "./go-motion";
import {
  applyGoBindings,
  buildMoveTargetItem,
  goBlockReason,
  goEntriesForObjectIds,
  goEntryProgress,
  goPhaseFromEntries,
  isOfflineSnapshot,
  markGoDispatched,
  offlineReason,
  pendingGoEntries,
  positionsToAxisValues,
  releaseGoEntries,
  withActualPosition,
  type GoBindings,
  type GoReadyEntry,
  type GoReadyState,
} from "./go-ready";
import { useControlledObjects } from "./use-controlled-objects";
import { useConsoleMode } from "./use-console-mode";
import { useConsoleNav } from "./use-console-nav";
import { useProjectStore } from "./use-project-store";
import { sendHomeModel } from "./manual-commands";
import { onAllStop, executionGeneration } from "./all-stop-generation";
import type { JogClearance } from "./jog-clearance";
import { occupancyNotice } from "./member-occupancy";
import { startMoveRun, turnPending, type MoveRun } from "./move-run";
import { useMoveRuns } from "./use-move-runs";
import { useOccupancyOf, useOccupiedMembers } from "./use-exec-cards";
import { panel } from "@/app/panel/panel-events";
import { usePlcSessions } from "./plc-runtime-provider";

const IDLE_STATE: GoReadyState = { phase: "idle", mode: "abs", entries: [] };

const NO_BINDINGS: GoBindings = new Map();

const stateFromEntries = (current: GoReadyState, entries: GoReadyEntry[]): GoReadyState => {
  const phase = goPhaseFromEntries(entries);
  if (phase === "idle") return IDLE_STATE;
  return { ...current, phase, entries };
};

type GoReadyContextValue = {
  state: GoReadyState;
  arm: (entries: GoReadyEntry[], mode: "abs" | "rel") => void;
  go: (objectIds?: readonly string[]) => Promise<void>;
  cancel: (objectIds?: readonly string[]) => void;
  clear: () => void;
  /**
   * 动作页联机：把这些物体的 GO 目标钉在选中的位姿（或游标处的样子）上；null 解除。
   * exclusive 时别的还没下发的目标一起去掉（影子跟着游标时只剩这一帧）
   */
  bind: (bindings: GoBindings | null, options?: { exclusive?: boolean }) => void;
  /** 换成这些目标（去掉别的准备目标和位姿绑定），如序列库的「去这里」 */
  setTargets: (entries: GoReadyEntry[]) => void;
  /** 走法：各自默认速度 / 同时到达 / 指定时长，本次运行期间记住 */
  timing: GoTiming;
  setTiming: (timing: GoTiming) => void;
  /** 还没下发的目标按现在的走法怎么走、要多久（按设目标时的位置算，不随遥测变；离线设的按实际位置算） */
  plan: GoPlan;
  /** 这些目标（不传就是全部）现在不能 GO 的原因；null 表示可以 */
  goBlock: (objectIds?: readonly string[]) => string | null;
  /** 回原：各轴按默认速度回到 0 */
  home: (objectIds: readonly string[]) => Promise<void>;
  /** 本台下发的 GO、回原走到哪了，以及结果 */
  runs: readonly MoveRun[];
  dismissRuns: (objectIds?: readonly string[]) => void;
  /** 点动前调用：所选物体正在 GO 或回原时先停下，停稳才放行 */
  clearForJog: (objectIds: readonly number[]) => JogClearance;
  /** 这个物体正在为点动让路，还没确认停稳 */
  isYielding: (objectId: number) => boolean;
};

const GoReadyContext = createContext<GoReadyContextValue | null>(null);

type GoReadyProviderProps = { children: ReactNode };

export const GoReadyProvider = ({ children }: GoReadyProviderProps) => {
  const { snapshots, getById } = useControlledObjects();
  const { objects } = useProjectStore();
  // 没有工程（单独挂 GO 时）就不知道速度和旋转周期：只能按默认速度走，不显示用时
  const setup = useContext(ProjectContext)?.currentProject?.document?.setup;
  const { activeNav } = useConsoleNav();
  const { mode: consoleMode } = useConsoleMode();

  const [state, setState] = useState<GoReadyState>(IDLE_STATE);
  const stateRef = useRef(state);
  stateRef.current = state;
  /** 已下发的物体从什么时候起一直在容差内（按物体，换一次下发重新计） */
  const arrivedSinceRef = useRef(new Map<string, { dispatchedAt?: number; since: number }>());
  const [recheck, setRecheck] = useState(0);
  const bindingsRef = useRef<GoBindings>(NO_BINDINGS);
  const [timing, setTiming] = useState<GoTiming>({ kind: "default" });

  const infoById = useMemo(() => {
    const map = new Map<string, GoObjectInfo>();
    if (!setup) return map;
    for (const object of setup.controlledObjects) {
      map.set(String(object.id), goObjectInfoFromSetup(object, setup.motors));
    }
    return map;
  }, [setup]);
  const infoOf = useCallback((objectId: string) => infoById.get(objectId) ?? null, [infoById]);
  const plan = useMemo(
    () => planGo(pendingGoEntries(state.entries).map((entry) => withActualPosition(entry, getById)), infoOf, timing),
    [state.entries, getById, infoOf, timing],
  );
  // GO 时按最新位置再算一次
  const latestRef = useRef({ infoOf, timing, getById });
  latestRef.current = { infoOf, timing, getById };
  const { runs, begin, withdraw, dismiss: dismissRuns, clearForJog: clearMoveForJog, isYielding } = useMoveRuns(snapshots, getById);

  // 运行中的动作占着的物体不能点动、GO、回原：没出发的、停着等下一段的看着是静止的，到点会和这里的指令撞上
  const occupiedMembers = useOccupiedMembers();
  const occupancyOf = useOccupancyOf();
  const occupiedIssue = useCallback((objectIds: readonly number[]): string | null => {
    for (const id of objectIds) {
      const occupancy = occupancyOf(id);
      if (occupancy) return occupancyNotice(latestRef.current.getById(id)?.descriptor.name ?? `物体 ${id}`, occupancy);
    }
    return null;
  }, [occupancyOf]);
  const clearForJog = useCallback((objectIds: readonly number[]): JogClearance => {
    const notice = occupiedIssue(objectIds);
    return notice ? { state: "blocked", notice } : clearMoveForJog(objectIds);
  }, [occupiedIssue, clearMoveForJog]);

  const clear = useCallback(() => {
    bindingsRef.current = NO_BINDINGS;
    stateRef.current = IDLE_STATE;
    setState(IDLE_STATE);
  }, []);

  const plc = usePlcSessions();
  const plcRef = useRef(plc);
  useLayoutEffect(() => {
    const before = plcRef.current;
    plcRef.current = plc;
    if (!panel.isHardwareEnabled() || before === plc) return;
    // 联机时设的目标不带进新会话，只清所在主控断过、切过仿真的那几台。离线影子留着，连上后可以直接 GO
    const renewed = (objectId: string) => before.keyOf([Number(objectId)]) !== plc.keyOf([Number(objectId)]);
    const stale = (entry: GoReadyEntry) => !entry.offline && renewed(entry.objectId);
    if ([...bindingsRef.current.keys()].some(renewed)) {
      bindingsRef.current = new Map([...bindingsRef.current].filter(([objectId]) => !renewed(objectId)));
    }
    setState((current) => current.entries.some(stale)
      ? stateFromEntries(current, current.entries.filter((entry) => !stale(entry))) : current);
  }, [plc]);

  // 设好目标后断了线，或离线时绑到位姿上：记下来，连上后 GO 从实际位置出发（维度控制设的在 arm 里记）
  useEffect(() => {
    const needsMark = (entry: GoReadyEntry) =>
      !entry.dispatched && !entry.offline && isOfflineSnapshot(getById(Number(entry.objectId)));
    if (!state.entries.some(needsMark)) return;
    setState((current) => ({
      ...current,
      entries: current.entries.map((entry) => (needsMark(entry) ? { ...entry, offline: true } : entry)),
    }));
  }, [state.entries, snapshots, getById]);
  useEffect(() => onAllStop(() => { if (panel.isHardwareEnabled()) clear(); }), [clear]);

  const bind = useCallback((bindings: GoBindings | null, options?: { exclusive?: boolean }) => {
    const previous = bindingsRef.current;
    const next = bindings ?? NO_BINDINGS;
    if (previous.size === 0 && next.size === 0 && !options?.exclusive) return;
    bindingsRef.current = next;
    setState((current) =>
      stateFromEntries(current, applyGoBindings(current.entries, previous, next, options?.exclusive)),
    );
  }, []);

  const setTargets = useCallback((entries: GoReadyEntry[]) => {
    bindingsRef.current = NO_BINDINGS;
    setState(
      entries.length === 0
        ? IDLE_STATE
        : { phase: "armed", mode: "abs", entries: entries.map((entry) => ({ ...entry, dispatched: false })) },
    );
  }, []);

  const arm = useCallback((entries: GoReadyEntry[], mode: "abs" | "rel") => {
    dismissRuns(entries.map((entry) => entry.objectId));
    const { getById: lookup } = latestRef.current;
    setState((current) => {
      const byId = new Map(current.entries.map((entry) => [entry.objectId, entry]));
      for (const entry of entries) {
        const prev = byId.get(entry.objectId);
        byId.set(entry.objectId, {
          objectId: entry.objectId,
          current: { ...prev?.current, ...entry.current },
          target: prev ? { ...prev.target, ...entry.target } : entry.target,
          dispatched: false,
          // 维度控制改过的就是手动目标（改的是位姿时由位姿重新绑上，不走这里）
          source: entry.source ?? { kind: "manual" },
          // 改目标角度时留着选好的方向和圈数；已经发出去的那次不带到下一次
          approach: entry.approach ?? (prev?.dispatched ? undefined : prev?.approach),
          // 离线记下的位置还在 current 里，联机后只改一根轴也要继续换成实际位置
          ...((prev?.offline && !prev.dispatched) || isOfflineSnapshot(lookup(Number(entry.objectId)))
            ? { offline: true } : {}),
        });
      }
      return { phase: "armed", mode, entries: [...byId.values()] };
    });
  }, [dismissRuns]);

  const goBlock = useCallback((objectIds?: readonly string[]) => {
    const pending = pendingGoEntries(objectIds ? goEntriesForObjectIds(state.entries, objectIds) : state.entries);
    const reason = goBlockReason(pending, getById);
    if (reason) return reason;
    const occupied = pending.find((entry) => occupiedMembers.has(Number(entry.objectId)));
    if (!occupied) return null;
    const id = Number(occupied.objectId);
    // 一直显示着的原因不带倒计时，这里不会每秒刷新
    return occupancyNotice(getById(id)?.descriptor.name ?? `物体 ${id}`, { actionName: occupiedMembers.get(id)! });
  }, [state.entries, getById, occupiedMembers]);

  const cancel = useCallback((objectIds?: readonly string[]) => {
    dismissRuns(objectIds);
    if (objectIds === undefined && bindingsRef.current.size === 0) {
      clear();
      return;
    }
    if (objectIds?.length === 0) return;
    // 绑定在位姿上的物体清除后回到位姿值
    setState((current) => {
      const ids = objectIds ?? current.entries.map((entry) => entry.objectId);
      return stateFromEntries(current, releaseGoEntries(current.entries, ids, bindingsRef.current));
    });
  }, [clear, dismissRuns]);

  const go = useCallback(async (objectIds?: readonly string[]) => {
    if (panel.isHardwareEnabled() && (executionGeneration() === null || !plcRef.current.online)) return;
    if (objectIds && objectIds.length === 0) return;
    const api = window.csocketApi;
    const pool = objectIds
      ? goEntriesForObjectIds(stateRef.current.entries, objectIds)
      : stateRef.current.entries;
    const entries = pendingGoEntries(pool);
    const latest = latestRef.current;
    const blocked = goBlockReason(entries, latest.getById) ?? occupiedIssue(entries.map((entry) => Number(entry.objectId)));
    if (blocked) {
      toast.warning(blocked);
      return;
    }
    if (!api?.moveTargetModel) {
      toast.error("C++ 未连接，无法执行 GO");
      return;
    }
    if (entries.length === 0) return;
    const targets = entries.map((entry) => withActualPosition(entry, latest.getById));
    const live = targets.map((entry) => ({
      ...entry,
      current: {
        ...entry.current,
        ...positionsToAxisValues(latest.getById(Number(entry.objectId))?.positions ?? null),
      },
    }));
    const goPlan = planGo(live, latest.infoOf, latest.timing);
    if (goPlan.error) {
      toast.warning(goPlan.error);
      return;
    }
    const planById = new Map(goPlan.objects.map((item) => [item.objectId, item]));
    const now = Date.now();
    const started = live.map((entry) => startMoveRun({
      objectId: entry.objectId, kind: "go", target: entry.target, current: entry.current,
      approach: entry.approach, info: latest.infoOf(entry.objectId), planned: planById.get(entry.objectId)?.axes, now,
    }));
    begin(started);
    const result = await api.moveTargetModel(
      targets.map((entry, index) => {
        const axis = latest.getById(Number(entry.objectId))?.descriptor.rotaryAxis;
        return buildMoveTargetItem(
          entry, planById.get(entry.objectId), axis && { axis, from: live[index]!.current[axis] },
        );
      }),
    );
    if (isCppAckFailed(result) || (panel.isHardwareEnabled() && !isCppAckOk(result))) {
      withdraw(started);
      toast.error("GO 指令失败，保持准备状态");
      return;
    }
    // 等应答期间又改了目标（或清除）的物体不标下发：新目标还没发出去
    const sent = new Set(entries);
    setState((current) => {
      const dispatchedIds = current.entries
        .filter((entry) => sent.has(entry))
        .map((entry) => entry.objectId);
      if (dispatchedIds.length === 0) return current;
      const nextEntries = markGoDispatched(current.entries, dispatchedIds);
      return { ...current, phase: goPhaseFromEntries(nextEntries), entries: nextEntries };
    });
  }, [begin, withdraw, occupiedIssue]);

  const home = useCallback(async (objectIds: readonly string[]) => {
    const latest = latestRef.current;
    const offline = offlineReason(objectIds.map((objectId) => latest.getById(Number(objectId))), "未连接主控");
    if (offline) {
      toast.warning(`${offline}，不能回原`);
      return;
    }
    const occupied = occupiedIssue(objectIds.map(Number));
    if (occupied) {
      toast.warning(occupied);
      return;
    }
    const now = Date.now();
    const started = objectIds.map((objectId) => {
      const info = latest.infoOf(objectId);
      const current = positionsToAxisValues(latest.getById(Number(objectId))?.positions ?? null);
      // 指令里三根轴都写 0，只跟踪物体真有的轴
      const axes = VIRTUAL_AXES.filter((axis) => (info ? info.axes[axis] : current[axis]) !== undefined);
      return startMoveRun({
        objectId, kind: "home", info, now, current, target: Object.fromEntries(axes.map((axis) => [axis, 0])),
      });
    });
    begin(started);
    if (!await sendHomeModel(objectIds.map(Number))) withdraw(started);
  }, [begin, withdraw, occupiedIssue]);

  // 切换导航 / 模式时回到 idle；选择变化不清除，GO 准备可跨物体累积
  useEffect(() => {
    clear();
    dismissRuns();
  }, [activeNav, consoleMode, clear, dismissRuns]);

  // 物体被删除时清理对应 entry
  useEffect(() => {
    const current = stateRef.current;
    if (current.phase === "idle") return;
    const ids = new Set(objects.map((object) => String(object.id)));
    const entries = current.entries.filter((entry) => ids.has(entry.objectId));
    if (entries.length === 0) {
      clear();
      return;
    }
    if (entries.length !== current.entries.length) {
      setState((prev) =>
        stateFromEntries(
          prev,
          prev.entries.filter((entry) => ids.has(entry.objectId)),
        ),
      );
    }
  }, [objects, clear]);

  // 已下发的物体各自走完（到位，或停下 / 报警）就去掉它的 GO 目标（未下发的准备目标保留）；
  // 绑定在位姿上的物体回到位姿值。主进程只在数值变化时转发遥测，物体停下后不再有帧，
  // 所以到了要重新判断的时刻用一个一次性定时器补判一次（只在有已下发条目时存在）。
  useEffect(() => {
    const dispatched = state.entries.filter((entry) => entry.dispatched);
    if (dispatched.length === 0) {
      arrivedSinceRef.current.clear();
      return;
    }
    const now = Date.now();
    const previous = arrivedSinceRef.current;
    const arrivedSince = new Map<string, { dispatchedAt?: number; since: number }>();
    const done = new Set<GoReadyEntry>();
    let recheckAt = Number.POSITIVE_INFINITY;
    for (const entry of dispatched) {
      const prev = previous.get(entry.objectId);
      const progress = goEntryProgress(
        entry,
        getById(Number(entry.objectId)),
        now,
        prev && prev.dispatchedAt === entry.dispatchedAt ? prev.since : undefined,
        runs.some((run) => run.objectId === entry.objectId && run.phase === "moving" && turnPending(run, positionsToAxisValues(
          getById(Number(entry.objectId))?.positions ?? null,
        ))),
      );
      if (progress.done) {
        done.add(entry);
        continue;
      }
      if (progress.arrivedSince !== undefined) {
        arrivedSince.set(entry.objectId, {
          dispatchedAt: entry.dispatchedAt,
          since: progress.arrivedSince,
        });
      }
      if (progress.recheckAt !== undefined) recheckAt = Math.min(recheckAt, progress.recheckAt);
    }
    arrivedSinceRef.current = arrivedSince;
    if (done.size > 0) {
      setState((prev) => {
        const ids = prev.entries.filter((entry) => done.has(entry)).map((entry) => entry.objectId);
        if (ids.length === 0) return prev;
        return stateFromEntries(prev, releaseGoEntries(prev.entries, ids, bindingsRef.current));
      });
      return;
    }
    if (!Number.isFinite(recheckAt)) return;
    const timer = setTimeout(() => setRecheck((value) => value + 1), Math.max(0, recheckAt - now));
    return () => clearTimeout(timer);
  }, [state.entries, snapshots, getById, recheck, runs]);

  const value = useMemo<GoReadyContextValue>(
    () => ({
      state,
      arm,
      go,
      cancel,
      clear,
      bind,
      setTargets,
      timing,
      setTiming,
      plan,
      goBlock,
      home,
      runs,
      dismissRuns,
      clearForJog,
      isYielding,
    }),
    [state, arm, go, cancel, clear, bind, setTargets, timing, plan, goBlock, home, runs, dismissRuns,
      clearForJog, isYielding],
  );

  return <GoReadyContext.Provider value={value}>{children}</GoReadyContext.Provider>;
};

/** 不在 GoReadyProvider 里时为 null（序列库等组件单独渲染时） */
export const useOptionalGoReady = (): GoReadyContextValue | null => useContext(GoReadyContext);

export const useGoReady = (): GoReadyContextValue => {
  const value = useContext(GoReadyContext);
  if (!value) throw new Error("useGoReady must be used inside GoReadyProvider");
  return value;
};
