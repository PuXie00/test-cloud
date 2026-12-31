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
import { PROGRAM_CHANNEL_COUNT, type ChannelTransitionConfig } from "@/app/project/program-channels";
import type { ChapterItem } from "../components/program-panel/program-data";
import type { PageItems } from "./program-context";
import type { PreparedPoses } from "@/app/project/action-sequence/initial-pose-gate";
import type { NearestStartPlan } from "@/app/project/action-sequence/nearest-start";
import type { SingleFrameRun } from "@/app/project/action-sequence/single-frame";
import type { ReferenceMotion } from "./sequence-execution";
import {
  resolveSlotRunOptions,
  type SlotRunOptions,
} from "@/app/project/program-item-run-options";
import type { ActionSequence } from "../components/program-panel/program-data";
import { executionGeneration } from "./all-stop-generation";
import type { MemberProblems } from "./member-problems";
import { isPreparationStale, type PlcSessions } from "./plc-sessions";
import { faderToSpeedPercent } from "./speed-cap";

export { DEFAULT_SLOT_RUN_OPTIONS, type SlotRunOptions } from "@/app/project/program-item-run-options";

export type FaderSlotPhase = "idle" | "ready" | "running";

export const programItemKey = (
  chapterId: string,
  entry: string | number,
  sequenceId: number | null,
): string => `${encodeURIComponent(chapterId)}#${encodeURIComponent(entry)}#${sequenceId ?? ""}`;

type QueueItem = { item: ChapterItem; itemIndex: number; entryId: string; key: string };

/** 单帧准备时按实机位置算出的出发表和总时长 */
export type SingleFrameSchedule = Pick<SingleFrameRun, "departures" | "totalMs">;

export type FaderSlotState = {
  /** 当前页上的槽位（0–11），只用于显示 F1–F12 */
  index: number;
  label: string;
  /** 所挂节目项的章节 */
  chapterId: string;
  /** 所挂节目项在章节内的序号（跨页） */
  itemIndex: number;
  /** 节目项身份，见 programItemKey；推子槽的状态都按它存取 */
  itemKey: string;
  entryId?: string;
  channelNote: string;
  itemNote?: string;
  nextItemNote?: string;
  /** 多条目时供推子槽直接选取，沿用相邻切换的队列和节目项身份。 */
  queue?: readonly QueueItem[];
  queuePosition: number;
  queueLength: number;
  nextSequence: ActionSequence | null;
  /** 只匹配当前条目及本通道紧邻的后一条，未配置时由执行侧取默认值。 */
  nextTransition?: ChannelTransitionConfig;
  /** 本章节保存的通道过渡，推子槽据此显示相邻条目之间的过渡时长。 */
  channelTransitions?: readonly ChannelTransitionConfig[];
  sequence: ActionSequence | null;
  /** 推子位置 0–200 */
  faderValue: number;
  /** 推子位置按调速范围换算出的实际速度百分比，GO 下发它 */
  speedPercent: number;
  phase: FaderSlotPhase;
  /** 设备端仍有本项的准备，包含浏览离开后等待重新准备的条目。 */
  hasHeldPreparation?: boolean;
  /** 设备端留着准备的模型，取消和换条时按它撤掉 */
  heldMembers?: readonly number[];
  isBusy: boolean;
  runOptions: SlotRunOptions;
  startPlan: NearestStartPlan | null;
  /** 单帧的出发表，只在已准备时有；GO 后在任务卡上 */
  schedule?: SingleFrameSchedule;
  referenceMotion?: ReferenceMotion;
  preparedPoses: PreparedPoses | null;
  /** 本次准备带上、现在还能执行的模型；只在已准备时有。准备好以后不会变多 */
  members?: readonly number[];
  /** 调速范围给出的推子上限（百分比）；准备后到运行中有效，null 为不限 */
  maxSpeedPercent: number | null;
  /** 准备时下发的速度（百分比）：强制轨迹的 1006 在准备时就按它发了，GO 沿用它；只在已准备时有 */
  readySpeedPercent: number | null;
  /** 准备时各主控的会话。别的主控上线、掉线不影响本次准备 */
  readySessions?: PlcSessions;
  /** 只在 PLC 确认准备后生成。总停前或准备完成前的信号不能启动本次准备。 */
  readyConfirmation?: { at: number; stopGeneration: number };
};

type SlotReadyRecord = {
  /** 浏览离开后，设备端的准备仍须在下一次显式准备时撤掉。 */
  needsReprepare?: boolean;
  sequenceId: number;
  fingerprint: string;
  settings?: string;
  startPlan: NearestStartPlan | null;
  schedule?: SingleFrameSchedule;
  referenceMotion?: ReferenceMotion;
  /** 键就是本次准备带上的模型 */
  preparedPoses: PreparedPoses;
  speedPercent: number | null;
  sessions?: PlcSessions;
  confirmation?: FaderSlotState["readyConfirmation"];
  /** 准备时的安全组开关；准备期间选项锁住，不会变 */
  safeGroup?: boolean;
  /**
   * 强制轨迹准备好以后报过错、掉过耦合的模型：曲线和准备存在主控里，这时已经没了，
   * 恢复后也要重新准备才能带上。只是掉线又连上的不算，还耦合着就说明主控没有重启。
   * 非强制的帧表在 C++ 里，恢复后照样会发给它，不能算在里面。
   */
  lost?: readonly number[];
};

/** 准备时除了起点、位置和速度还要记下的 */
export type SlotPreparation = Pick<SlotReadyRecord, "sessions" | "schedule" | "referenceMotion" | "safeGroup">;

const preparedIds = ({ preparedPoses }: SlotReadyRecord): number[] => Object.keys(preparedPoses).map(Number);

/** 本次准备还能带上的模型 */
const membersOf = (ready: SlotReadyRecord): number[] => preparedIds(ready).filter((id) => !ready.lost?.includes(id));

/** 准备好以后有模型离线或报错：安全组开着，这次准备作废；关着，准备留着，执行时不带它 */
const withMemberProblems = (ready: SlotReadyRecord, problems: MemberProblems): SlotReadyRecord => {
  if (ready.needsReprepare) return ready;
  const hit = membersOf(ready).filter((id) => problems.has(id));
  if (hit.length === 0) return ready;
  if (ready.safeGroup) return { ...ready, needsReprepare: true };
  const lost = ready.startPlan?.forced ? hit.filter((id) => problems.get(id)!.kind !== "offline") : [];
  return lost.length > 0 ? { ...ready, lost: [...ready.lost ?? [], ...lost] } : ready;
};

/** 准备时算出的调速上限；GO 后准备记录清掉了，运行中仍按它封顶 */
type SlotSpeedCap = { sequenceId: number; maxPercent: number | null };

/** 以下操作都传 FaderSlotState.itemKey：异步的准备 / GO 回来时可能已翻页或换章节，按槽位序号会落到别的项上 */
type ExecutorSlotsValue = {
  faderSlots: FaderSlotState[];
  nextFaderSlot: (slot: FaderSlotState) => FaderSlotState | null;
  adjacentFaderSlot: (slot: FaderSlotState, direction: -1 | 1) => FaderSlotState | null;
  preparedSlotForChannel: (slot: FaderSlotState) => FaderSlotState | undefined;
  invalidateSlotReady: (itemKey: string) => void;
  slotForProgramItem: (itemKey: string) => FaderSlotState | undefined;
  occupiedSlotForSequence: (sequenceId: number, exceptItemKey: string, replacingPreparedKey?: string, ownBusyKeys?: ReadonlySet<string>) => boolean;
  setFaderValue: (itemKey: string, value: number) => void;
  setSlotRunning: (itemKey: string, running: boolean) => void;
  /** 按任务卡整体同步哪些节目项在运行（含不在当前页的），不在集合里的都不算运行 */
  syncRunningSlots: (itemKeys: ReadonlySet<string>) => void;
  setSlotBusy: (itemKey: string, busy: boolean) => void;
  setSlotRunOptions: (itemKey: string, patch: Partial<SlotRunOptions>) => void;
  markSlotReady: (
    itemKey: string,
    sequenceId: number,
    fingerprint: string,
    startPlan: NearestStartPlan | null,
    preparedPoses: PreparedPoses,
    maxSpeedPercent?: number | null,
    readySpeedPercent?: number | null,
    preparation?: SlotPreparation,
  ) => void;
  clearSlotReady: (itemKey: string) => void;
  /** 去掉切过仿真、总停过或 C++ 重连过的准备，以及没有主控确认的 */
  clearStalePreparations: (sessions: PlcSessions) => void;
};

type ExecutorSlotActions = {
  /** 总停止后全部推子槽回到未准备 */
  resetAllSlots: () => void;
  /** 模型离线、报错时处理已准备的节目项。所有章节的都要看，不只当前页，离开控制页时也要看 */
  trackMemberProblems: (problems: MemberProblems) => void;
};

const ExecutorSlotsContext = createContext<ExecutorSlotsValue | null>(null);
const ExecutorSlotActionsContext = createContext<ExecutorSlotActions | null>(null);

type ExecutorSlotsProviderProps = {
  children: ReactNode;
  pageItems: PageItems;
  entrySettings?: ReadonlyMap<string, string>;
  sequenceFingerprints: Readonly<Record<number, string>>;
  /** 运行选项存于节目条目；改动交给节目写回工程（章节 + 章节内序号） */
  onSlotRunOptionsChange?: (chapterId: string, itemIndex: number, runOptions: SlotRunOptions, entryId?: string) => void;
};

export const deriveFaderSlotPhase = (args: {
  sequenceId: number | null;
  fingerprint: string | null;
  ready: SlotReadyRecord | null;
  isRunning: boolean;
}): FaderSlotPhase => {
  if (args.isRunning) return "running";
  if (
    args.ready && !args.ready.needsReprepare &&
    args.sequenceId !== null &&
    args.fingerprint !== null &&
    args.ready.sequenceId === args.sequenceId &&
    args.ready.fingerprint === args.fingerprint
  ) {
    return "ready";
  }
  return "idle";
};

const EMPTY_KEYS: ReadonlySet<string> = new Set();

const toggleKey = (
  current: ReadonlySet<string>,
  key: string,
  on: boolean,
): ReadonlySet<string> => {
  if (current.has(key) === on) return current;
  const next = new Set(current);
  if (on) next.add(key);
  else next.delete(key);
  return next;
};

const sameKeys = (left: ReadonlySet<string>, right: ReadonlySet<string>): boolean => {
  if (left.size !== right.size) return false;
  for (const key of left) if (!right.has(key)) return false;
  return true;
};

export const ExecutorSlotsProvider = ({
  children,
  pageItems,
  entrySettings,
  sequenceFingerprints,
  onSlotRunOptionsChange,
}: ExecutorSlotsProviderProps) => {
  // 全部按节目项身份（programItemKey）存：键里带着序列，项换了序列旧状态自然对不上
  const [faderValues, setFaderValues] = useState<Record<string, number>>({});
  // 运行集合以 ref 为准：同一轮里 setSlotRunning 和 syncRunningSlots 先后调用也不会拿到旧值
  const runningSlotsRef = useRef<ReadonlySet<string>>(EMPTY_KEYS);
  const [runningSlots, setRunningSlots] = useState<ReadonlySet<string>>(EMPTY_KEYS);
  const [busySlots, setBusySlots] = useState<ReadonlySet<string>>(EMPTY_KEYS);
  const busySlotsRef = useRef(busySlots);
  const [readyBySlot, setReadyBySlot] = useState<Record<string, SlotReadyRecord>>({});
  const problemsRef = useRef<MemberProblems>(new Map());
  // Entries can be removed or their direction/entry options edited from another view while prepared.
  useEffect(() => {
    if (!entrySettings) return;
    setReadyBySlot(current => {
      const stale = Object.entries(current).filter(([key, ready]) =>
        !entrySettings.has(key) || entrySettings.get(key) !== ready.settings ||
        sequenceFingerprints[ready.sequenceId] !== ready.fingerprint,
      );
      if (!stale.length) return current;
      const next = { ...current };
      for (const [key] of stale) delete next[key];
      return next;
    });
  }, [entrySettings, sequenceFingerprints]);
  const [speedCapBySlot, setSpeedCapBySlot] = useState<Record<string, SlotSpeedCap>>({});
  const commitRunningSlots = useCallback((next: ReadonlySet<string>) => {
    if (next === runningSlotsRef.current) return;
    runningSlotsRef.current = next;
    setRunningSlots(next);
  }, []);

  const { chapterId, startIndex } = pageItems;
  const queues = useMemo(() => {
    const channels = Array.from({ length: PROGRAM_CHANNEL_COUNT }, (): QueueItem[] => []);
    pageItems.sequences.forEach((item, index) => {
      const itemIndex = startIndex + index;
      const entryId = item.entryId;
      channels[item.channelIndex]!.push({
        item, itemIndex, entryId, key: programItemKey(chapterId, item.entryId, item.sequence.id),
      });
    });
    return channels;
  }, [chapterId, startIndex, pageItems.sequences]);

  const makeSlot = useCallback((index: number, position: number): FaderSlotState => {
    const queue = queues[index]!;
    const entry = queue[position];
    const next = queue[position + 1];
    const sequence = entry?.item.sequence ?? null;
    const itemKey = entry?.key ?? programItemKey(chapterId, index, null);
    const fingerprint = sequence ? sequenceFingerprints[sequence.id] ?? null : null;
    const record = readyBySlot[itemKey];
    const ready = record && (!entrySettings || entrySettings.get(itemKey) === record.settings) ? record : null;
    const isRunning = sequence !== null && runningSlots.has(itemKey);
    const phase = deriveFaderSlotPhase({
      sequenceId: sequence?.id ?? null,
      fingerprint,
      ready,
      isRunning,
    });
    const cap = speedCapBySlot[itemKey];
    const maxSpeedPercent =
      phase !== "idle" && cap && cap.sequenceId === sequence?.id ? cap.maxPercent : null;
    const faderValue = faderValues[itemKey] ?? 100;
    const held = Boolean(ready && ready.sequenceId === sequence?.id && ready.fingerprint === fingerprint);
    return {
      index,
      label: `F${index + 1}`,
      chapterId,
      channelNote: pageItems.channelNotes?.[index] ?? "",
      itemNote: entry?.item.note,
      nextItemNote: next?.item.note,
      entryId: entry?.entryId,
      itemIndex: entry?.itemIndex ?? -1,
      itemKey,
      sequence,
      queue: queue.length > 1 ? queue : undefined,
      queueLength: queue.length,
      queuePosition: position,
      nextSequence: next?.item.sequence ?? null,
      nextTransition: entry && next ? pageItems.channelTransitions?.find((transition) =>
        transition.channelIndex === index && transition.fromEntryId === entry.entryId && transition.toEntryId === next.entryId,
      ) : undefined,
      channelTransitions: pageItems.channelTransitions,
      faderValue,
      speedPercent: faderToSpeedPercent(faderValue, maxSpeedPercent),
      phase,
      hasHeldPreparation: held,
      heldMembers: held && ready ? preparedIds(ready) : undefined,
      isBusy: queue.some(entry => busySlots.has(entry.key)),
      runOptions: resolveSlotRunOptions(entry?.item.runOptions),
      startPlan: phase === "ready" && ready ? ready.startPlan : null,
      schedule: phase === "ready" ? ready?.schedule : undefined,
      referenceMotion: phase === "ready" ? ready?.referenceMotion : undefined,
      preparedPoses: phase === "ready" && ready ? ready.preparedPoses : null,
      maxSpeedPercent,
      readySpeedPercent: phase === "ready" && ready ? ready.speedPercent : null,
      members: phase === "ready" && ready ? membersOf(ready) : undefined,
      readySessions: ready?.sessions,
      readyConfirmation: phase === "ready" ? ready?.confirmation : undefined,
    };
  }, [queues, chapterId, pageItems.channelNotes, pageItems.channelTransitions, sequenceFingerprints, entrySettings, faderValues, runningSlots,
    busySlots, readyBySlot, speedCapBySlot]);

  const faderSlots = useMemo(() => queues.map((queue, index) => {
    const selected = pageItems.selectedEntries?.[index];
    const position = selected ? queue.findIndex(entry => entry.entryId === selected) : 0;
    return makeSlot(index, Math.max(0, position));
  }), [queues, pageItems.selectedEntries, makeSlot]);

  const slotForProgramItem = useCallback((itemKey: string) => {
    for (const [index, queue] of queues.entries()) {
      const position = queue.findIndex(entry => entry.key === itemKey);
      if (position >= 0) return makeSlot(index, position);
    }
  }, [queues, makeSlot]);

  const adjacentFaderSlot = useCallback((slot: FaderSlotState, direction: -1 | 1) => {
    if (slot.chapterId !== chapterId) return null;
    const queue = queues[slot.index];
    const position = queue?.findIndex(entry => entry.key === slot.itemKey) ?? -1;
    return position >= 0 && queue?.[position + direction] ? makeSlot(slot.index, position + direction) : null;
  }, [queues, chapterId, makeSlot]);

  const nextFaderSlot = useCallback((slot: FaderSlotState) => adjacentFaderSlot(slot, 1), [adjacentFaderSlot]);

  const preparedSlotForChannel = useCallback((slot: FaderSlotState) => {
    if (slot.chapterId !== chapterId) return;
    const position = queues[slot.index]?.findIndex(entry => {
      const ready = readyBySlot[entry.key];
      return ready && sequenceFingerprints[ready.sequenceId] === ready.fingerprint &&
        (!entrySettings || entrySettings.get(entry.key) === ready.settings);
    }) ?? -1;
    return position >= 0 ? makeSlot(slot.index, position) : undefined;
  }, [chapterId, queues, readyBySlot, sequenceFingerprints, entrySettings, makeSlot]);

  const invalidateSlotReady = useCallback((itemKey: string) => {
    setReadyBySlot(current => {
      const record = current[itemKey];
      return record && !record.needsReprepare ? { ...current, [itemKey]: { ...record, needsReprepare: true } } : current;
    });
  }, []);

  const occupiedSlotForSequence = useCallback((sequenceId: number, exceptItemKey: string, replacingPreparedKey?: string, ownBusyKeys?: ReadonlySet<string>) => {
    const busy = [...busySlotsRef.current].some(key => key !== exceptItemKey && !ownBusyKeys?.has(key) && key.endsWith(`#${sequenceId}`));
    return busy || Object.entries(readyBySlot).some(([key, ready]) => key !== exceptItemKey && key !== replacingPreparedKey &&
      ready.sequenceId === sequenceId && ready.fingerprint === sequenceFingerprints[sequenceId] &&
      (!entrySettings || (entrySettings.has(key) && entrySettings.get(key) === ready.settings)));
  }, [readyBySlot, sequenceFingerprints, entrySettings]);

  const setFaderValue = useCallback((itemKey: string, value: number) => {
    setFaderValues((current) => ({ ...current, [itemKey]: value }));
  }, []);

  const setSlotRunning = useCallback(
    (itemKey: string, running: boolean) => {
      commitRunningSlots(toggleKey(runningSlotsRef.current, itemKey, running));
    },
    [commitRunningSlots],
  );

  const syncRunningSlots = useCallback(
    (itemKeys: ReadonlySet<string>) => {
      // 任务卡每帧都在变；集合没变就不 setState，免得每帧排一次更新
      if (sameKeys(runningSlotsRef.current, itemKeys)) return;
      commitRunningSlots(new Set(itemKeys));
    },
    [commitRunningSlots],
  );

  const setSlotBusy = useCallback((itemKey: string, busy: boolean) => {
    busySlotsRef.current = toggleKey(busySlotsRef.current, itemKey, busy);
    setBusySlots(busySlotsRef.current);
  }, []);

  const setSlotRunOptions = useCallback(
    (itemKey: string, patch: Partial<SlotRunOptions>) => {
      const slot = faderSlots.find((entry) => entry.itemKey === itemKey);
      if (!slot?.sequence || slot.isBusy || slot.phase !== "idle") return;
      onSlotRunOptionsChange?.(slot.chapterId, slot.itemIndex, {
        ...slot.runOptions,
        ...patch,
      }, slot.entryId);
    },
    [faderSlots, onSlotRunOptionsChange],
  );

  const markSlotReady = useCallback(
    (
      itemKey: string,
      sequenceId: number,
      fingerprint: string,
      startPlan: NearestStartPlan | null,
      preparedPoses: PreparedPoses,
      maxSpeedPercent: number | null = null,
      readySpeedPercent: number | null = null,
      preparation: SlotPreparation = {},
    ) => {
      const stopGeneration = executionGeneration();
      const confirmation = preparation.sessions && stopGeneration !== null ? { at: Date.now(), stopGeneration } : undefined;
      const record: SlotReadyRecord = {
        ...preparation,
        sequenceId, fingerprint, startPlan, preparedPoses, speedPercent: readySpeedPercent, confirmation,
        settings: entrySettings?.get(itemKey),
      };
      // 等准备回执期间可能已经有模型出问题
      setReadyBySlot((current) => ({ ...current, [itemKey]: withMemberProblems(record, problemsRef.current) }));
      setSpeedCapBySlot((current) => ({
        ...current,
        [itemKey]: { sequenceId, maxPercent: maxSpeedPercent },
      }));
    },
    [entrySettings],
  );

  const clearSlotReady = useCallback((itemKey: string) => {
    setReadyBySlot((current) => {
      if (!(itemKey in current)) return current;
      const next = { ...current };
      delete next[itemKey];
      return next;
    });
  }, []);

  const resetAllSlots = useCallback(() => {
    setReadyBySlot({});
    commitRunningSlots(EMPTY_KEYS);
    setSpeedCapBySlot({});
  }, [commitRunningSlots]);

  const clearStalePreparations = useCallback((now: PlcSessions) => {
    setReadyBySlot(current => {
      const stale = Object.keys(current).filter(key => {
        const { sessions } = current[key];
        return !sessions || isPreparationStale(sessions, now);
      });
      if (!stale.length) return current;
      const next = { ...current };
      for (const key of stale) delete next[key];
      return next;
    });
  }, []);

  const trackMemberProblems = useCallback((problems: MemberProblems) => {
    problemsRef.current = problems;
    if (problems.size === 0) return;
    setReadyBySlot((current) => {
      let next = current;
      for (const [key, ready] of Object.entries(current)) {
        const tracked = withMemberProblems(ready, problems);
        if (tracked !== ready) next = { ...next, [key]: tracked };
      }
      return next;
    });
  }, []);

  const actions = useMemo<ExecutorSlotActions>(
    () => ({ resetAllSlots, trackMemberProblems }),
    [resetAllSlots, trackMemberProblems],
  );

  const value = useMemo(
    () => ({
      faderSlots,
      nextFaderSlot, adjacentFaderSlot, preparedSlotForChannel, invalidateSlotReady, slotForProgramItem, occupiedSlotForSequence,
      setFaderValue,
      setSlotRunning,
      syncRunningSlots,
      setSlotBusy,
      setSlotRunOptions,
      markSlotReady,
      clearSlotReady,
      clearStalePreparations,
    }),
    [
      faderSlots,
      nextFaderSlot, adjacentFaderSlot, preparedSlotForChannel, invalidateSlotReady, slotForProgramItem, occupiedSlotForSequence,
      setFaderValue,
      setSlotRunning,
      syncRunningSlots,
      setSlotBusy,
      setSlotRunOptions,
      markSlotReady,
      clearSlotReady,
      clearStalePreparations,
    ],
  );

  return (
    <ExecutorSlotActionsContext.Provider value={actions}>
      <ExecutorSlotsContext.Provider value={value}>{children}</ExecutorSlotsContext.Provider>
    </ExecutorSlotActionsContext.Provider>
  );
};

export const useExecutorSlots = (): ExecutorSlotsValue => {
  const value = useContext(ExecutorSlotsContext);
  if (!value) throw new Error("useExecutorSlots must be used inside ExecutorSlotsProvider");
  return value;
};

/** 推子一动 faderSlots 就变；只需要操作的组件用它，避免跟着重渲染 */
export const useExecutorSlotActions = (): ExecutorSlotActions => {
  const value = useContext(ExecutorSlotActionsContext);
  if (!value) throw new Error("useExecutorSlotActions must be used inside ExecutorSlotsProvider");
  return value;
};
