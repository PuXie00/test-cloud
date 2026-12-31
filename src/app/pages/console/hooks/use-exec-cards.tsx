import type { TrajectoryMode } from "@shared/action-sequence";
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
import { toast } from "sonner";
import { panel } from "@/app/panel/panel-events";
import type { SingleFrameDeparture } from "@/app/project/action-sequence/single-frame";
import { advanceRunningCards } from "./advance-running-cards";
import {
  ACTION_RUN_STALE_MS,
  addLaunchedCard,
  applyActionRunReports,
  canCloseExecCard,
  execCardActionId,
  fallbackActionCardSeed,
  hasFreshMotionReport,
  isExecCardInTransition,
  parseActionRunReports,
  settleSilentCards,
  type ActionCardSeed,
} from "./exec-card-run-status";
import { memberOccupancy, occupiedMembers, type MemberOccupancy } from "./member-occupancy";
import { dropsOut, NO_PROBLEMS, type MemberProblems } from "./member-problems";
import { NO_DEVICE_SESSIONS, type DeviceSessions } from "./plc-sessions";
import {
  getSequenceTransport,
  stopSequence,
  type SequenceRuntimeHandle,
  type ReferenceMotion,
} from "./sequence-execution";
import { createSpeedSender } from "./sequence-speed";
import type { ReadModelFeedback, SingleFrameArrival } from "./single-frame-arrival";
import { capSpeedPercent } from "./speed-cap";

export type ExecCardSource =
  /** slotIndex 只用于显示 F1–F12；认推子槽用 itemKey（节目项身份，见 programItemKey） */
  | { kind: "fader"; slotIndex: number; itemKey: string }
  | { kind: "program" }
  | { kind: "external" }
  | { kind: "manual" };

export type ExecCardKind = "sequence";
/**
 * stopping：已下发停止，PLC 还在上报（减速中）；stopped：PLC 不再上报，停在半路；
 * completed：正常结束。推子槽完成后只保留供 C 键使用的记录。
 */
export type ExecCardStatus = "running" | "paused" | "stopping" | "stopped" | "completed" | "error";

/** PLC 最近一次上报的运行数据 */
export type ExecCardRun = {
  /** 2 回轨迹中，4 运行中 */
  state: number;
  /** 当前第几次循环 */
  loopCount: number;
  /** 设定循环次数；0 为无限循环 */
  loopCountSet: number;
  /** 轨迹运行到的位置（ms） */
  runTimeMs: number;
  /** 上报缺失帧位置时，不能把显示用的 0 当成反向终点。 */
  missingFrame?: true;
  /** 这一次运行已经走到终点附近 */
  atEnd?: true;
  reportedAt: number;
};

export type ExecCard = {
  id: string;
  kind: ExecCardKind;
  name: string;
  source: ExecCardSource;
  durationMs: number | null;
  elapsedMs: number;
  speedPercent: number;
  /** 调速范围给出的速度上限（百分比）；缺省为不限 */
  maxSpeedPercent?: number;
  status: ExecCardStatus;
  startedAt: number;
  emergencyStopped: boolean;
  sequenceId?: number;
  sequenceHandle?: SequenceRuntimeHandle;
  trajectoryMode?: TrajectoryMode;
  /** 序列单次时长（ms），来自序列本身 */
  totalMs?: number;
  /** 走到哪一帧就没有运动了：总时长算上了末尾的指令，设备在最后一个位姿就停。缺省按 0 到 totalMs */
  endMs?: number;
  /** 反向运行，来自执行槽 */
  reverse?: boolean;
  /** 单帧动作：速度固定，停下后只能重新准备，没有继续和反向回 */
  singleFrame?: boolean;
  /** 单帧的出发表，准备时算出；不是本机准备的（如重启后接着上报）没有 */
  departures?: readonly SingleFrameDeparture[];
  referenceMotion?: ReferenceMotion;
  /** 到末帧却未确认全部到位，保留当次停点判定供操作员查看。 */
  arrivalAtStop?: ReadonlyMap<number, SingleFrameArrival>;
  /** 运行中离线、报过错的成员和当时的原因。恢复后也不再加入，不等它到位 */
  dropped?: ReadonlyMap<number, string>;
  /** PLC 还没上报过时为 undefined */
  run?: ExecCardRun;
  /** PLC 仍在上报这个动作 */
  plcActive?: boolean;
  stopRequestedAt?: number;
  /** 总停止后要清掉，PLC 还在上报（减速中）：停稳后直接移除 */
  dismissWhenSettled?: boolean;
};

export type FaderCompletion = {
  sequenceId: number;
  referenceMotion?: ReferenceMotion;
  reverse?: boolean;
  deviceIds: readonly number[];
};

type TaskState = {
  cards: ExecCard[];
  completedByItem: ReadonlyMap<string, FaderCompletion>;
};

type ExecCardsContextValue = TaskState & {
  forgetCompletion: (itemKey: string) => void;
  /** 没有要走的运动（单帧全部已在位）：直接按走完记下，C 键可以接着往下 */
  recordCompletion: (itemKey: string, completion: FaderCompletion) => void;
  /** 物体是不是正被运行中的动作占着；读的是最新状态，任务卡每帧更新也不会重渲染 */
  occupancyOf: (objectId: number) => MemberOccupancy | null;
  launch: (input: {
    kind: ExecCardKind;
    name: string;
    durationMs: number | null;
    source: ExecCardSource;
    speedPercent?: number;
    maxSpeedPercent?: number;
    sequenceId?: number;
    sequenceHandle?: SequenceRuntimeHandle;
    trajectoryMode?: TrajectoryMode;
    totalMs?: number;
    endMs?: number;
    reverse?: boolean;
    singleFrame?: boolean;
    departures?: readonly SingleFrameDeparture[];
    referenceMotion?: ReferenceMotion;
    /** 发 GO 前旧任务已有的停止记录，避免把这次 GO 之后的停止一并清除。 */
    previousStopRequestedAt?: number;
  }) => string;
  pause: (id: string) => void;
  stop: (id: string) => void;
  skipNext: (id: string) => void;
  setSpeed: (id: string, percent: number) => void;
  emergencyStopAll: () => void;
  /** 总停止成功后清掉全部任务卡；PLC 还在上报的停稳后再移除 */
  clearAll: () => void;
  /** 只结束本地任务，不重复下发停止。 */
  close: (id: string, options?: { release?: boolean }) => void;
};

type ExecCardActions = Omit<ExecCardsContextValue, keyof TaskState>;

const ExecCardsContext = createContext<ExecCardsContextValue | null>(null);
const ExecCardActionsContext = createContext<ExecCardActions | null>(null);
const NO_MEMBERS: ReadonlyMap<number, string> = new Map();
const OccupiedMembersContext = createContext<ReadonlyMap<number, string>>(NO_MEMBERS);

type ExecCardsProviderProps = {
  children: ReactNode;
  /** PLC 上报了没有任务卡的动作时，从序列 / 执行槽取补建任务卡的信息 */
  resolveActionSeed?: (actionId: number) => ActionCardSeed;
  /** false 时不处理 Info|act（没有能用的主控） */
  listenActionReports?: boolean;
  idleObjectIds?: ReadonlySet<number>;
  getById?: ReadModelFeedback;
  /** 离线、报错的物体 */
  problems?: MemberProblems;
  /** 去掉断开的主控上的物体，见 DeviceSessions.reachable */
  reachable?: DeviceSessions["reachable"];
};

const RUN_SETTLE_CHECK_MS = 100;

const isStoppable = (card: ExecCard) =>
  card.status === "running" || card.status === "stopping" || card.status === "paused" ||
  (panel.isHardwareEnabled() && (card.emergencyStopped || card.status === "error") && hasFreshMotionReport(card, Date.now()));

const hasActiveRunningCard = (cards: ExecCard[]) =>
  cards.some((card) => card.status === "running" && !card.emergencyStopped);

export const ExecCardsProvider = ({
  children,
  resolveActionSeed = fallbackActionCardSeed,
  listenActionReports = true,
  idleObjectIds,
  getById,
  problems = NO_PROBLEMS,
  reachable = NO_DEVICE_SESSIONS.reachable,
}: ExecCardsProviderProps) => {
  const [state, setState] = useState<TaskState>(() => ({ cards: [], completedByItem: new Map() }));
  const { cards } = state;
  const setCards = useCallback((update: (cards: ExecCard[]) => ExecCard[]) => {
    setState(current => {
      const next = update(current.cards);
      if (next === current.cards) return current;
      if (!current.completedByItem.size) return { ...current, cards: next };
      let completed: Map<string, FaderCompletion> | undefined;
      for (const card of next) {
        if (card.source.kind === "fader" && current.completedByItem.has(card.source.itemKey)) {
          (completed ??= new Map(current.completedByItem)).delete(card.source.itemKey);
        }
      }
      return { cards: next, completedByItem: completed ?? current.completedByItem };
    });
  }, []);
  const forgetCompletion = useCallback((itemKey: string) => {
    setState(current => {
      if (!current.completedByItem.has(itemKey)) return current;
      const completedByItem = new Map(current.completedByItem);
      completedByItem.delete(itemKey);
      return { ...current, completedByItem };
    });
  }, []);
  const recordCompletion = useCallback((itemKey: string, completion: FaderCompletion) => {
    setState(current => ({ ...current, completedByItem: new Map(current.completedByItem).set(itemKey, completion) }));
  }, []);
  const feedbackRef = useRef({ idleObjectIds, getById, problems, reachable });
  feedbackRef.current = { idleObjectIds, getById, problems, reachable };
  const cardsRef = useRef(cards);
  cardsRef.current = cards;
  const resolveActionSeedRef = useRef(resolveActionSeed);
  resolveActionSeedRef.current = resolveActionSeed;
  const rafRef = useRef<number | null>(null);
  const lastTickRef = useRef(0);

  useEffect(() => {
    const api = typeof window !== "undefined" ? window.csocketApi : undefined;
    if (!listenActionReports || !api?.onReadActionRun) return;
    return api.onReadActionRun((msg) => {
      const reports = parseActionRunReports(msg);
      if (reports.length === 0) return;
      const now = Date.now();
      setCards(
        (current) =>
          applyActionRunReports(current, reports, now, (actionId) =>
            resolveActionSeedRef.current(actionId),
          ) ?? current,
      );
    });
  }, [listenActionReports, setCards]);

  const hasUnsettledCard = cards.some((card) => card.plcActive || card.status === "stopping");
  const missedReports = useRef(false);
  useEffect(() => {
    if (!listenActionReports) {
      missedReports.current = hasUnsettledCard;
      return;
    }
    if (!hasUnsettledCard) return;
    // 没有能用的主控时订阅会暂停，不能用没有监听到的时间判定一条任务已停。恢复后先等一轮真实遥测。
    const listeningSince = missedReports.current ? Date.now() : 0;
    const settleAfter = missedReports.current ? listeningSince + ACTION_RUN_STALE_MS : 0;
    missedReports.current = false;
    const timer = setInterval(() => {
      const now = Date.now();
      if (now < settleAfter) return;
      const feedback = feedbackRef.current;
      const resting = feedback.idleObjectIds && new Set([...feedback.idleObjectIds, ...feedback.problems.keys()]);
      setState(current => {
        const settled = settleSilentCards(current.cards, now, listeningSince, resting, feedback.getById);
        if (!settled) return current;
        // 同一次提交释放任务占用并留下过渡来源，避免 C 短暂变成普通切条。
        const completedByItem = new Map(current.completedByItem);
        const cards = settled.filter(card => {
          if (card.source.kind !== "fader" || card.status !== "completed" || card.plcActive) return true;
          if (card.sequenceId !== undefined && card.sequenceHandle?.actionId === card.sequenceId) {
            completedByItem.set(card.source.itemKey, {
              sequenceId: card.sequenceId, reverse: card.reverse,
              deviceIds: (card.sequenceHandle.deviceId ?? []).filter(id => !card.dropped?.has(id)),
              ...(card.referenceMotion ? { referenceMotion: card.referenceMotion } : {}),
            });
          }
          return false;
        });
        return { cards, completedByItem };
      });
    }, RUN_SETTLE_CHECK_MS);
    return () => clearInterval(timer);
  }, [hasUnsettledCard, listenActionReports]);

  const stopLoop = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    lastTickRef.current = 0;
  }, []);

  const ensureLoop = useCallback(() => {
    if (rafRef.current !== null) return;
    if (!hasActiveRunningCard(cardsRef.current)) return;

    const tick = (now: number) => {
      rafRef.current = null;

      if (!hasActiveRunningCard(cardsRef.current)) {
        stopLoop();
        return;
      }

      const delta = lastTickRef.current ? now - lastTickRef.current : 0;
      lastTickRef.current = now;

      // 函数式更新：PLC 上报、静默结算（正常结束 / 已停止）可能已排在这一帧前面，不能拿渲染时的快照盖掉
      setCards((current) => advanceRunningCards(current, delta) ?? current);
      // 下一帧开头按最新的 cards 判断是否还要继续
      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
  }, [stopLoop, setCards]);

  useEffect(() => {
    if (hasActiveRunningCard(cards)) {
      ensureLoop();
      return;
    }
    stopLoop();
  }, [cards, ensureLoop, stopLoop]);

  useEffect(() => () => stopLoop(), [stopLoop]);

  const launch = useCallback<ExecCardsContextValue["launch"]>(
    ({
      kind,
      name,
      durationMs,
      source,
      speedPercent = 100,
      maxSpeedPercent,
      sequenceId,
      sequenceHandle,
      trajectoryMode,
      totalMs,
      endMs,
      reverse,
      singleFrame,
      departures,
      referenceMotion,
      previousStopRequestedAt,
    }) => {
      const launched: ExecCard = {
        id: `card-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        kind,
        name,
        source,
        durationMs,
        elapsedMs: 0,
        speedPercent,
        status: "running",
        startedAt: Date.now(),
        emergencyStopped: false,
        ...(maxSpeedPercent !== undefined ? { maxSpeedPercent } : {}),
        ...(sequenceId !== undefined ? { sequenceId } : {}),
        ...(sequenceHandle ? { sequenceHandle } : {}),
        ...(trajectoryMode !== undefined ? { trajectoryMode } : {}),
        ...(totalMs !== undefined ? { totalMs } : {}),
        ...(endMs !== undefined ? { endMs } : {}),
        ...(reverse !== undefined ? { reverse } : {}),
        ...(singleFrame ? { singleFrame } : {}),
        ...(departures ? { departures } : {}),
        ...(referenceMotion ? { referenceMotion } : {}),
      };
      const actionId = execCardActionId(launched);
      const existing =
        actionId === undefined
          ? undefined
          : cardsRef.current.find((card) => execCardActionId(card) === actionId);
      setCards((current) => addLaunchedCard(current, launched, previousStopRequestedAt));
      return existing?.id ?? launched.id;
    },
    [setCards],
  );

  const pause = useCallback((id: string) => {
    setCards((current) =>
      current.map((card) => (card.id === id && card.status === "running" ? { ...card, status: "paused" } : card)),
    );
  }, [setCards]);

  /** 下发停止后进入停止中；PLC 不再上报才算真正停下来（见 settleSilentCards） */
  const stop = useCallback((id: string) => {
    const card = cardsRef.current.find((entry) => entry.id === id);
    if (!card || !isStoppable(card)) return;
    const stopRequestedAt = Date.now();
    if (card.sequenceHandle) {
      void stopSequence(
        {
          actionId: card.sequenceHandle.actionId,
          trajectoryMode: card.trajectoryMode === true,
          deviceId: feedbackRef.current.reachable(card.sequenceHandle.deviceId ?? []),
        },
        getSequenceTransport(),
      ).catch((error: unknown) => {
        if (!panel.isHardwareEnabled()) return;
        toast.error(`动作停止未确认：${error instanceof Error ? error.message : String(error)}`);
        setCards((current) => current.map((entry) =>
          entry.id === id && entry.status === "stopping" && entry.stopRequestedAt === stopRequestedAt && !entry.emergencyStopped
            // 恢复停止入口，保留这次运行的停止记录，避免静默后误认为正常完成。
            ? { ...entry, status: card.status }
            : entry,
        ));
      });
    }
    setCards((current) =>
      current.map((entry) =>
        entry.id === id && isStoppable(entry)
          ? { ...entry, status: "stopping" as const, stopRequestedAt }
          : entry,
      ),
    );
  }, [setCards]);

  // 运行中离线、报错的成员记下来，不等它到位，恢复后也不再加入。要不要停整条由 C++ 按安全组开关处理
  useEffect(() => {
    if (problems.size === 0) return;
    const dropouts = new Map<string, ReadonlyMap<number, string>>();
    for (const card of cards) {
      if (card.status !== "running" || card.emergencyStopped) continue;
      const hit = (card.sequenceHandle?.deviceId ?? []).filter((id) =>
        !card.dropped?.has(id) && dropsOut(problems.get(id), card.singleFrame === true));
      if (hit.length === 0) continue;
      dropouts.set(card.id, new Map([...card.dropped ?? [], ...hit.map((id) => [id, problems.get(id)!.label] as const)]));
    }
    if (dropouts.size > 0) {
      setCards((current) => current.map((card) => dropouts.has(card.id) ? { ...card, dropped: dropouts.get(card.id)! } : card));
    }
  }, [cards, problems, setCards]);

  const skipNext = useCallback(() => {}, []);

  const sendSpeedRef = useRef(createSpeedSender((message) => toast.error(message)));

  const setSpeed = useCallback((id: string, percent: number) => {
    const card = cardsRef.current.find((entry) => entry.id === id);
    // 回轨迹中、停止中不能调速；单帧固定按目标上的速度走
    if (!card || card.singleFrame || isExecCardInTransition(card) || card.status === "stopping") return;
    const speedPercent = capSpeedPercent(percent, card.maxSpeedPercent);
    if (speedPercent === card.speedPercent) return;
    // PLC 还在执行（暂停只是本地状态）时才下发新倍率
    if (card.status === "running" || card.status === "paused") {
      const { sequenceHandle } = card;
      sendSpeedRef.current(sequenceHandle?.deviceId
        ? { ...card, sequenceHandle: { ...sequenceHandle, deviceId: feedbackRef.current.reachable(sequenceHandle.deviceId) } }
        : card, speedPercent);
    }
    setCards((current) =>
      current.map((entry) => (entry.id === id ? { ...entry, speedPercent } : entry)),
    );
  }, [setCards]);

  // PLC 收到总停后统一清理动作，任务卡只更新本地状态。
  const emergencyStopAll = useCallback(() => {
    setState(current => ({
      cards: current.cards.map(card => ({ ...card, emergencyStopped: true, status: "error" })),
      completedByItem: new Map(),
    }));
  }, []);

  const clearAll = useCallback(() => {
    setState(current => ({
      cards: current.cards.flatMap(card => card.plcActive ? [{ ...card, dismissWhenSettled: true }] : []),
      completedByItem: new Map(),
    }));
  }, []);

  /** 停稳后结束只移除本地任务。按提交时的最新状态复核，避免误删刚恢复运行的任务。 */
  const close = useCallback((id: string) => {
    setCards(current => current.filter(card => card.id !== id || !canCloseExecCard(card)));
  }, [setCards]);

  const occupancyOf = useCallback((objectId: number) => memberOccupancy(cardsRef.current, objectId), []);
  const occupiedRef = useRef(NO_MEMBERS);
  occupiedRef.current = occupiedMembers(cards, occupiedRef.current);

  const actions = useMemo<ExecCardActions>(
    () => ({ launch, pause, stop, skipNext, setSpeed, emergencyStopAll, clearAll, close, forgetCompletion, recordCompletion, occupancyOf }),
    [launch, pause, stop, skipNext, setSpeed, emergencyStopAll, clearAll, close, forgetCompletion, recordCompletion, occupancyOf],
  );
  const value = useMemo(() => ({ ...state, ...actions }), [state, actions]);

  return (
    <ExecCardActionsContext.Provider value={actions}>
      <OccupiedMembersContext.Provider value={occupiedRef.current}>
        <ExecCardsContext.Provider value={value}>{children}</ExecCardsContext.Provider>
      </OccupiedMembersContext.Provider>
    </ExecCardActionsContext.Provider>
  );
};

/** 正被运行中的动作占着的物体 → 动作名；只在占用变化时更新 */
export const useOccupiedMembers = (): ReadonlyMap<number, string> => useContext(OccupiedMembersContext);

const NOT_OCCUPIED = (): MemberOccupancy | null => null;

/** 发运动指令前查物体有没有被运行中的动作占着。函数不变，读的是最新状态；不在任务卡里单独渲染时都算没有 */
export const useOccupancyOf = (): ((objectId: number) => MemberOccupancy | null) =>
  useContext(ExecCardActionsContext)?.occupancyOf ?? NOT_OCCUPIED;

export const useExecCards = (): ExecCardsContextValue => {
  const value = useContext(ExecCardsContext);
  if (!value) throw new Error("useExecCards must be used inside ExecCardsProvider");
  return value;
};

/** 任务卡运行时 cards 每帧都在变；只需要操作的组件用它，避免跟着每帧重渲染 */
export const useExecCardActions = (): ExecCardActions => {
  const value = useContext(ExecCardActionsContext);
  if (!value) throw new Error("useExecCardActions must be used inside ExecCardsProvider");
  return value;
};
