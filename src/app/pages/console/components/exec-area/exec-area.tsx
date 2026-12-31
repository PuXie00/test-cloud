import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import type { SignalExecutionResult, SignalTrigger } from "@shared/external-signals";
import { usePermissions } from "@/app/auth/permissions";
import { cn } from "@/app/components/ui/utils";
import { buildBusyEntries } from "@/app/hot-standby/ha-busy";
import { useHaProjectSync } from "@/app/hot-standby/ha-project-sync-provider";
import { getManualHoldIds, hasOtherManualHold, setManualHold } from "@/app/hot-standby/manual-hold-registry";
import {
  capturePreparedPoses,
  evaluateStartGate,
  hpyFromPositions,
  preparedPosesMatchTelemetry,
  type HpyPose,
  type PreparedPoses,
  type StartGateOptions,
  type StartGateResult,
} from "@/app/project/action-sequence/initial-pose-gate";
import type { NearestStartPlan } from "@/app/project/action-sequence/nearest-start";
import { defaultStartEntry } from "@/app/project/action-sequence/start-entry";
import { sequenceObjectIds, withParticipants } from "@/app/project/action-sequence/sequence-object-ids";
import { isSingleFrame, planSingleFrame, type SingleFrameRun } from "@/app/project/action-sequence/single-frame";
import { expandStaggeredRefs, hasStaggeredRefs } from "@/app/project/action-sequence/single-frame-references";
import type { ActionSequenceConfig, KeyframePose } from "@/app/project/action-sequence/types";
import { resolveMotionLaunchBlock, sequenceValidationContextFromSetup } from "@/app/project/project-motion-readiness";
import { useProject } from "@/app/project/use-project";
import { sequenceEndMs, sequenceTotalMs } from "../../hooks/action-card-seed";
import { blocksChannelNavigation, canRerunExecCard, execCardActionId, isExecCardAtRest } from "../../hooks/exec-card-run-status";
import { useSignalExecutor } from "../../hooks/external-signals";
import { useControlledObjects } from "../../hooks/use-controlled-objects";
import { isOfflineSnapshot, positionsToAxisValues } from "../../hooks/go-ready";
import { withExecutionSequence } from "../../hooks/execution-document";
import { memberOccupancy, occupancyNotice } from "../../hooks/member-occupancy";
import { absenceNotice, absentMembers, splitMembers, useMemberProblems } from "../../hooks/member-problems";
import { isPreparationStale, NO_DEVICE_SESSIONS } from "../../hooks/plc-sessions";
import { useChannelTransition } from "../../hooks/use-channel-transition";
import { useConsoleMode } from "../../hooks/use-console-mode";
import { useOptionalGoReady } from "../../hooks/go-ready-provider";
import { useExecutorSlots, type FaderSlotState } from "../../hooks/use-executor-slots";
import { useExecCards, type ExecCard, type FaderCompletion } from "../../hooks/use-exec-cards";
import { useProgram } from "../../hooks/use-program";
import {
  cancelPreparedSequence,
  goSequence,
  readySequence,
  releaseSequence,
  resolveSequenceSpeedCap,
  sequenceReadyFingerprint,
  type ReferenceMotion,
} from "../../hooks/sequence-execution";
import { useSequencePreview } from "../../hooks/use-sequence-preview";
import { faderToSpeedPercent, PROGRAMMED_SPEED_PERCENT } from "../../hooks/speed-cap";
import { isIdleModelStatus } from "../monitor-grid/monitor-status";
import { Executors } from "./executors/executors";
import { transitionSource, type ChannelDestination } from "./executors/channel-controls";
import { useChannelReplanDialog } from "./channel-replan-dialog";
import { PreparedPoseDialog } from "./prepared-pose-dialog";
import { panel } from "@/app/panel/panel-events";
import { usePlcSessions } from "../../hooks/plc-runtime-provider";
import { PanelExecutors } from "./panel-executors";
import { executionGeneration } from "../../hooks/all-stop-generation";
import {
  StartEntryDialog,
  type StartEntryIntent,
  type StartEntryRequest,
} from "./start-entry-dialog";

type ExecAreaProps = { className?: string };

type EntryDialogState = {
  referenceMotion?: ReferenceMotion;
  intent: StartEntryIntent;
  /** 推子槽所挂节目项（FaderSlotState.itemKey）；翻页、换章节后不在当前页，弹窗就关掉 */
  itemKey: string;
  cardId: string | null;
  sequenceId: number;
  /** 这次带上的模型 */
  memberIds: readonly number[];
  reverse: boolean;
  /** 继续 / 反向回：停下时的 runTime */
  referenceFrameMs?: number;
  nearest: boolean;
  /** 打开时冻结的设备位置，弹窗里的方案都按它算 */
  telemetryByObjectId: Map<number, HpyPose>;
  notice: string | null;
};

/** memberIds：准备回执到了才发现位置变过，槽上没有准备记录，取消时按它撤 */
type PreparedPoseAlert = { itemKey: string; sequenceId: number; memberIds?: readonly number[] };

const posesOf = (poses: PreparedPoses, ids: readonly number[]): PreparedPoses =>
  Object.fromEntries(ids.flatMap((id) => (poses[id] ? [[id, poses[id]]] : [])));

const sameIds = (left: Iterable<number>, right: Iterable<number>): boolean => {
  const known = new Set(left);
  const others = [...right];
  return known.size === others.length && others.every((id) => known.has(id));
};

const matchesCurrentPosition = (...args: Parameters<typeof preparedPosesMatchTelemetry>): boolean => {
  const [prepared, , telemetry] = args;
  if (panel.isHardwareEnabled() && Object.keys(prepared).some((id) => !telemetry.has(Number(id)))) return false;
  return preparedPosesMatchTelemetry(...args);
};

const POSITION_CHANGED_NOTICE = "设备位置在弹窗打开后变了，已按现在的位置重新计算，请再确认一次。";
const MEMBERS_CHANGED_NOTICE = "能参加的模型在弹窗打开后变了，已重新计算，请再确认一次。";

/** 掉线重连的主控可能是实机，别的还在仿真：操作员以为都在仿真，它会真动 */
const MIXED_SIMULATION_NOTICE = "动作里有的主控在仿真，有的是实机，先切成一致";

/** 继续沿卡片原来的方向，反向回方向反过来 */
type RerunIntent = "continue" | "reverse-back";

/** 准备时的速度：推子位置（按调速范围换算），或指定的速度百分比（继续 / 反向回沿用卡上的） */
type ReadySlotOptions = {
  referenceMotion?: ReferenceMotion;
  safeGroup: number;
  runDirection: boolean;
  faderValue?: number;
  speedPercent?: number;
};

/** 引用已展开的轨迹也只留这次参加的 */
const forMembers = (motion: ReferenceMotion | undefined, members: Iterable<number>): ReferenceMotion | undefined =>
  motion && { ...motion, sequence: withParticipants(motion.sequence, members) };

const slotReadyOptions = (slot: FaderSlotState): ReadySlotOptions => ({
  safeGroup: slot.runOptions.safeGroup ? 1 : 0,
  runDirection: !slot.runOptions.reverse,
  faderValue: slot.faderValue,
});

/** 准备的结果：调速上限（百分比，null 为不限）和准备时下发的速度 */
type SlotReadied = { maxSpeedPercent: number | null; speedPercent: number | null; referenceMotion?: ReferenceMotion };

/**
 * 要先过渡、算不出方案时都弹；不用过渡但从曲线中间开始（就近落在中间）也弹，免得 GO 后跳着跑。
 * 继续 / 反向回本来就是从停下处接着走，只有要先过渡时才弹。
 */
const needsEntryDialog = (gate: StartGateResult, intent: StartEntryIntent): boolean =>
  gate.status !== "at-start" || (intent !== "rerun" && gate.midCurve);

const reportSequenceResult = (result: { toast: "warning" | "error"; message: string }) => {
  if (result.toast === "warning") toast.warning(result.message);
  else toast.error(result.message);
};

export const ExecArea = ({ className }: ExecAreaProps) => {
  const { faderSlots, adjacentFaderSlot, preparedSlotForChannel, invalidateSlotReady, slotForProgramItem, occupiedSlotForSequence, setSlotBusy, setSlotRunning, syncRunningSlots, markSlotReady, clearSlotReady, clearStalePreparations } =
    useExecutorSlots();
  const canRun = usePermissions().can("control.run");
  const { isLocked } = useConsoleMode();
  const { cards, launch, close, completedByItem, forgetCompletion, recordCompletion } = useExecCards();
  const { program, currentChapterId, selectChannelEntry } = useProgram();
  const { currentProject } = useProject();
  const { snapshots, getById } = useControlledObjects();
  const { stopPreview } = useSequencePreview();
  const problems = useMemberProblems();
  const plc = usePlcSessions();
  const transition = useChannelTransition();
  const replan = useChannelReplanDialog();
  // 点击到准备回执之间一直持有，包含确认弹窗、旧任务释放及到位后的 Ready。
  const transferSequences = useRef<ReadonlySet<number> | null>(null);
  const [transferPending, setTransferPending] = useState(false);
  const holdKey = "channel-transition-" + useId();
  const manualGo = useOptionalGoReady()?.state;
  // 离线影子在连上之前不能 GO，没有占用设备，不挡节目
  const manualTargets = manualGo?.entries.filter((entry) =>
    !entry.offline || !isOfflineSnapshot(getById(Number(entry.objectId))));
  const { snapshot: ha } = useHaProjectSync();
  const peerBusy = useMemo(() => new Set(
    buildBusyEntries(ha.peerHolders, currentProject?.document?.setup ?? null).map((entry) => entry.id),
  ), [ha.peerHolders, currentProject?.document?.setup]);
  const panelStatus = useSyncExternalStore(panel.subscribeStatus, panel.getStatus);
  const plcRef = useRef(plc);
  useLayoutEffect(() => {
    plcRef.current = plc;
    return () => { plcRef.current = NO_DEVICE_SESSIONS; };
  }, [plc]);
  /** 这些模型所在的主控都能起动运动：能用，没在切仿真，也没在总停。别的主控不管 */
  const canDrive = (members: Iterable<number>) =>
    !panel.getStatus().stopBlocked && plcRef.current.keyOf(members) !== null;
  const [poseDialog, setPoseDialog] = useState<EntryDialogState | null>(null);
  const [preparedPoseAlert, setPreparedPoseAlert] = useState<PreparedPoseAlert | null>(null);
  const { telemetryByObjectId, livePoses, idleObjectIds } = useMemo(() => {
    const poses = new Map<number, HpyPose>();
    // 单帧要拿实机位置当起点：没有读数的轴留空，不能像上面那样补 0
    const live = new Map<number, KeyframePose>();
    const idle = new Set<number>();
    for (const snapshot of snapshots) {
      const id = snapshot.descriptor.id;
      if (snapshot.live && isIdleModelStatus(snapshot.modelStatus)) idle.add(id);
      if (!snapshot.positions) continue;
      poses.set(id, hpyFromPositions(snapshot.positions));
      live.set(id, positionsToAxisValues(snapshot.positions));
    }
    return { telemetryByObjectId: poses, livePoses: live, idleObjectIds: idle };
  }, [snapshots]);
  const controls = {
    projectId: currentProject?.id, document: currentProject?.document, canRun, faderSlots, cards, completedByItem,
    idleObjectIds, peerBusy, manualTargets, adjacentFaderSlot, occupiedSlotForSequence, problems,
  };
  const liveControl = useRef(controls);
  liveControl.current = controls;
  useLayoutEffect(() => () => {
    transferSequences.current = null;
    setManualHold(holdKey, null);
  }, [holdKey]);
  const poseConfirmLockRef = useRef(false);
  const releasedForPreparation = useRef(new Set<string>());
  const pendingKeys = useRef(new Set<string>());
  // 屏幕、实体按键和外部信号共用启动占用，GO 下发前锁住全部模型，直到回执后的任务卡提交。
  const pendingStarts = useRef(new Map<string, { members: ReadonlySet<number>; sequenceId: number; reported: boolean }>());
  useLayoutEffect(() => {
    for (const [key, pending] of pendingStarts.current) {
      if (!pendingKeys.current.has(key)) pendingStarts.current.delete(key);
      else if (!pending.reported) pending.reported = cards.some(card =>
        card.plcActive && execCardActionId(card) === pending.sequenceId);
    }
  });
  // GO 回执到 React 提交“运行中”之间，按准备记录同步挡住同一条的第二次 GO。
  const consumed = useRef(new WeakSet<NonNullable<FaderSlotState["readyConfirmation"]>>());
  const acquireSlots = (...keys: string[]): boolean => {
    if (keys.some((key) => pendingKeys.current.has(key))) return false;
    keys.forEach((key) => {
      pendingKeys.current.add(key);
      setSlotBusy(key, true);
    });
    return true;
  };
  const releaseSlots = (...keys: string[]) => {
    keys.forEach((key) => {
      pendingKeys.current.delete(key);
      setSlotBusy(key, false);
    });
  };

  useEffect(() => {
    for (const id of releasedForPreparation.current) {
      if (!cards.some((card) => card.id === id && isExecCardAtRest(card))) releasedForPreparation.current.delete(id);
    }
  }, [cards]);

  const memberName = (id: number) =>
    liveControl.current.document?.setup.controlledObjects.find(object => object.id === id)?.name ?? `模型 ${id}`;
  /** 运行中的动作占着这些模型。还没出发、停着等下一段的模型看着是静止的，也算 */
  const occupiedIssue = (members: Iterable<number>) => {
    for (const id of members) {
      const occupancy = memberOccupancy(liveControl.current.cards, id);
      if (occupancy) return occupancyNotice(memberName(id), occupancy);
    }
    return null;
  };
  /** 现在走不了的成员。准备好以后（prepared）掉了耦合也算；准备前未耦合的不算，由 preparationIssue 拦下整条 */
  const awayIn = (members: Iterable<number>, prepared = false) => absentMembers(members, liveControl.current.problems, prepared);
  const without = (members: Iterable<number>, away: readonly { id: number }[]) =>
    [...members].filter((id) => !away.some((item) => item.id === id));
  /** 这次带哪几台，见 splitMembers。不能走时 issue 说明是哪台 */
  const chooseMembers = (
    sequence: ActionSequenceConfig, options: Parameters<typeof splitMembers>[2],
  ): { sequence: ActionSequenceConfig; issue: null } | { sequence: null; issue: string } => {
    const { going, away, blocked } = splitMembers(sequenceObjectIds(sequence), liveControl.current.problems, options);
    if (!blocked) return { sequence: withParticipants(sequence, going), issue: null };
    return { sequence: null, issue: `${options.safeGroup ? "安全组开着，" : ""}${absenceNotice(away, memberName)}` };
  };
  // 屏幕和 B 键共用。确认弹窗、释放旧任务和等待回执期间都可能收到新状态。
  const preparationIssue = (members: Iterable<number>) => {
    const live = liveControl.current;
    const ids = [...members];
    const stuck = ids.find(id => live.problems.has(id));
    if (stuck !== undefined) return `${memberName(stuck)} ${live.problems.get(stuck)!.label}，无法准备`;
    if (plcRef.current.isMixedSimulation(ids)) return MIXED_SIMULATION_NOTICE;
    if (ids.some(id => live.peerBusy.has(id))) return "动作涉及的模型已被其他控台占用";
    const occupied = occupiedIssue(ids);
    if (occupied) return occupied;
    const moving = ids.find(id => !live.idleObjectIds.has(id));
    return moving === undefined ? null : `${memberName(moving)} 未静止，无法准备`;
  };
  const canPrepare = (members: Iterable<number>) => {
    const issue = preparationIssue(members);
    if (issue) toast.warning(issue);
    return !issue;
  };

  const telemetryRef = useRef(telemetryByObjectId);
  telemetryRef.current = telemetryByObjectId;
  const livePosesRef = useRef(livePoses);
  livePosesRef.current = livePoses;
  // 先展开再算接入点。选择接入、准备、GO 和停后续跑共享同一条多帧曲线。
  const planReferences = (sequence: ActionSequenceConfig): ReferenceMotion | undefined | null => {
    const setup = currentProject?.document?.setup;
    if (!setup || !hasStaggeredRefs(sequence)) return undefined;
    const result = expandStaggeredRefs({
      sequence, objects: setup.controlledObjects, motors: setup.motors, livePoses: livePosesRef.current,
    });
    if (result.status === "error") {
      toast.warning(result.message);
      return null;
    }
    const totalMs = sequenceTotalMs(result.sequence);
    if (totalMs === undefined) {
      toast.warning("无法计算引用动作时长，请检查编排");
      return null;
    }
    return { sequence: result.sequence, fingerprint: sequenceReadyFingerprint(sequence), totalMs };
  };
  const pendingPoseChecks = useRef(new Set<(poses: ReadonlyMap<number, HpyPose>) => void>());
  useLayoutEffect(() => {
    for (const check of pendingPoseChecks.current) check(telemetryByObjectId);
  }, [telemetryByObjectId]);

  useEffect(() => {
    if (panelStatus.state !== "disabled") clearStalePreparations(plc.current);
  }, [plc, panelStatus.state, clearStalePreparations]);

  useEffect(() => {
    if (!poseDialog) poseConfirmLockRef.current = false;
  }, [poseDialog]);

  // 按任务卡来源的节目项同步运行状态（不是按槽位序号）：不同章节、不同页同一个槽位上的项互不影响
  useEffect(() => {
    const runningItemKeys = new Set(
      cards.flatMap((card) =>
        card.source.kind === "fader" &&
        (card.status === "running" ||
          card.status === "paused" ||
          card.status === "stopping" ||
          isExecCardAtRest(card)) &&
        !card.emergencyStopped
          ? [card.source.itemKey]
          : [],
      ),
    );
    syncRunningSlots(runningItemKeys);
  }, [cards, syncRunningSlots]);

  const slotForItem = slotForProgramItem;
  const sequenceClaimed = (sequenceId: number, itemKey: string, ownCardId?: string, replacingPreparedKey?: string) =>
    transferSequences.current?.has(sequenceId) ||
    occupiedSlotForSequence(sequenceId, itemKey, replacingPreparedKey) ||
    cards.some((card) => card.id !== ownCardId && execCardActionId(card) === sequenceId);

  const cardsInChannel = (slot: FaderSlotState) => cards.filter(card => {
    if (card.source.kind !== "fader") return false;
    const origin = slotForItem(card.source.itemKey);
    return origin?.chapterId === slot.chapterId && origin.index === slot.index;
  });

  const handleNavigateChannel = (index: number, destination: ChannelDestination) => {
    const from = faderSlots[index];
    if (!canRun || !from || from.isBusy || pendingKeys.current.has(from.itemKey) || poseDialog || preparedPoseAlert) return;
    const attached = cardsInChannel(from);
    if (attached.some(blocksChannelNavigation) || (from.phase === "running" && !attached.length)) return;
    const target = typeof destination === "number"
      ? adjacentFaderSlot(from, destination)
      : slotForItem(destination.itemKey);
    if (!target?.entryId || target.chapterId !== from.chapterId || target.index !== from.index ||
        target.itemKey === from.itemKey || target.isBusy || pendingKeys.current.has(target.itemKey)) return;
    // 仅 C 可触发运动。按队列项直选（包括紧邻的下一项）始终只浏览。
    if (destination === 1) {
      if (attached.some(card => card.status === "stopped" && card.source.kind === "fader" && card.source.itemKey === from.itemKey)) return;
      const previous = !attached.length && transitionSource(from, completedByItem);
      if (previous) {
        void transitionToNext(from, target, previous);
        return;
      }
    }
    if (from.phase === "ready") invalidateSlotReady(from.itemKey);
    forgetCompletion(from.itemKey);
    selectChannelEntry(from.chapterId, index, target.entryId);
  };

  // 只依赖槽上的序列 id：推子一动 faderSlots 就变，不能每次都重跑就近搜索
  const dialogSlot = faderSlots.find((slot) => slot.itemKey === poseDialog?.itemKey);
  const dialogSlotSequenceId = dialogSlot?.itemKey === poseDialog?.itemKey ? dialogSlot?.sequence?.id : undefined;
  const entryRequest = useMemo((): StartEntryRequest | null => {
    if (!poseDialog) return null;
    const document = currentProject?.document;
    if (!document) return null;
    if (dialogSlotSequenceId !== poseDialog.sequenceId) return null;
    const saved = document.motion.actionSequences.find((entry) => entry.id === poseDialog.sequenceId);
    if (!saved) return null;
    const authored = withParticipants(saved, poseDialog.memberIds);
    if (poseDialog.referenceMotion && poseDialog.referenceMotion.fingerprint !== sequenceReadyFingerprint(authored)) return null;
    return {
      intent: poseDialog.intent,
      defaultChoice: defaultStartEntry(poseDialog),
      notice: poseDialog.notice,
      input: {
        sequence: poseDialog.referenceMotion?.sequence ?? authored,
        objects: document.setup.controlledObjects,
        motors: document.setup.motors,
        telemetryByObjectId: poseDialog.telemetryByObjectId,
        nearestEnabled: poseDialog.nearest,
        reverse: poseDialog.reverse,
        ...(poseDialog.referenceFrameMs !== undefined
          ? { referenceFrameMs: poseDialog.referenceFrameMs }
          : {}),
      },
    };
  }, [poseDialog, currentProject, dialogSlotSequenceId]);

  // 槽换了序列或序列被删了：弹窗里的方案已经对不上，直接关掉
  useEffect(() => {
    if (poseDialog && !entryRequest) setPoseDialog(null);
  }, [poseDialog, entryRequest]);

  useEffect(() => {
    if (preparedPoseAlert && !faderSlots.some(slot =>
      slot.itemKey === preparedPoseAlert.itemKey && slot.sequence?.id === preparedPoseAlert.sequenceId,
    )) setPreparedPoseAlert(null);
  }, [preparedPoseAlert, faderSlots]);

  /**
   * 准备一个推子槽；成功后槽显示“已准备”，推子按调速范围封顶。
   * 强制轨迹准备时就发 1006，速度按此刻的推子（受调速上限封顶），GO 沿用它，所以调速上限要在准备前算好。
   * 单帧不看 startPlan 和速度：按下发这一刻的实机位置算出发表，不用就近算法，速度固定。
   * 返回调速上限和准备时下发的速度；单帧全部已在位时没有要下发的，返回 in-place；失败返回 false。
   */
  const readySlot = async (
    itemKey: string,
    /** 已标好这次不参加的模型，见 chooseMembers */
    authored: ActionSequenceConfig,
    startPlan: NearestStartPlan | null,
    options: ReadySlotOptions,
    askedFrom = telemetryRef.current,
    isCurrent?: () => boolean,
  ): Promise<SlotReadied | "in-place" | false> => {
    const document = currentProject?.document;
    const generation = executionGeneration();
    if (!document || generation === null) return false;
    const sequenceId = authored.id;
    const members = [...sequenceObjectIds(authored)];
    if (!canPrepare(members)) return false;
    if (panel.isHardwareEnabled() && !canDrive(members)) {
      toast.warning("主控正在总停或切换仿真，稍后再准备");
      return false;
    }
    const sessions = plcRef.current.of(members);
    const atSend = telemetryRef.current;
    const single = isSingleFrame(authored);
    const { referenceMotion } = options;
    if (hasStaggeredRefs(authored) && referenceMotion?.fingerprint !== sequenceReadyFingerprint(authored)) {
      toast.warning("引用动作已变化，请重新准备");
      return false;
    }
    const executionDocument = withExecutionSequence(document, referenceMotion?.sequence ?? authored);
    const plannedFrom = single ? atSend : askedFrom;
    let run: SingleFrameRun | undefined;
    if (single) {
      const plan = planSingleFrame({
        sequence: authored, objects: document.setup.controlledObjects, motors: document.setup.motors,
        livePoses: livePosesRef.current, validation: sequenceValidationContextFromSetup(document),
      });
      if (plan.status === "in-place") return "in-place";
      if (plan.status === "error") {
        clearSlotReady(itemKey);
        toast.warning(plan.message);
        return false;
      }
      run = plan.run;
    }
    const preparedPoses = capturePreparedPoses(members, plannedFrom);
    // 等回执期间又离线、报错的：安全组关着就不带它，和准备好以后一样；开着就不准备
    const present = () => without(members, awayIn(members));
    const interruption = () => {
      const { issue } = chooseMembers(authored, { safeGroup: options.safeGroup === 1 });
      return issue ? `${issue}，无法准备` : preparationIssue(present());
    };
    const poseStillValid = (current: ReadonlyMap<number, HpyPose>) => {
      const here = present();
      return (!panel.isHardwareEnabled() || here.every((id) => plannedFrom.has(id))) &&
        matchesCurrentPosition(posesOf(preparedPoses, here), document.setup.controlledObjects, current, single);
    };
    if (!poseStillValid(atSend)) {
      clearSlotReady(itemKey);
      toast.warning("设备位置未确认，请按当前实机位置重新准备");
      return false;
    }
    const speedCap = single
      ? { ok: true as const, maxPercent: null }
      : resolveSequenceSpeedCap(executionDocument, sequenceId, atSend);
    const faderPercent =
      options.speedPercent ??
      (options.faderValue !== undefined
        ? faderToSpeedPercent(options.faderValue, speedCap.maxPercent)
        : undefined);
    let movedWhilePreparing = false;
    let blockedWhilePreparing: string | null = null;
    const observe = (poses: ReadonlyMap<number, HpyPose>) => {
      blockedWhilePreparing ??= interruption();
      if (!movedWhilePreparing && !poseStillValid(poses)) movedWhilePreparing = true;
    };
    pendingPoseChecks.current.add(observe);
    const readied = await readySequence({
      document: executionDocument,
      sequenceId,
      startPlan,
      telemetryByObjectId: atSend,
      safeGroup: options.safeGroup,
      runDirection: options.runDirection,
      ...(faderPercent !== undefined ? { faderPercent } : {}),
      maxSpeedPercent: speedCap.maxPercent,
      ...(run ? { singleFrame: run } : {}),
    }).finally(() => pendingPoseChecks.current.delete(observe));
    if (executionGeneration() !== generation) return false;
    if (!readied.ok) {
      clearSlotReady(itemKey);
      reportSequenceResult(readied);
      return false;
    }
    if (panel.isHardwareEnabled() && (isPreparationStale(sessions, plcRef.current.current) || !canDrive(present()))) {
      clearSlotReady(itemKey);
      toast.warning("主控状态已变化，请重新准备");
      return false;
    }
    if (isCurrent && !isCurrent()) {
      clearSlotReady(itemKey);
      toast.warning("通道状态已变化，请重新准备");
      return false;
    }
    const blocked = blockedWhilePreparing ?? interruption();
    if (blocked) {
      clearSlotReady(itemKey);
      toast.warning(blocked);
      return false;
    }
    if (movedWhilePreparing || !poseStillValid(telemetryRef.current)) {
      clearSlotReady(itemKey);
      if (liveControl.current.faderSlots.some((slot) => slot.itemKey === itemKey && slot.sequence?.id === sequenceId)) {
        setPreparedPoseAlert({ itemKey, sequenceId, memberIds: members });
      } else {
        toast.warning("设备位置已变化，需要重新准备");
      }
      return false;
    }
    if (!speedCap.ok) toast.warning(speedCap.message);
    else if (speedCap.maxPercent !== null && speedCap.maxPercent < PROGRAMMED_SPEED_PERCENT) {
      toast.warning(`该动作最高只能 ${speedCap.maxPercent}%，低于编程速度`);
    }
    forgetCompletion(itemKey);
    const confirmed = readied.plcConfirmed && canDrive(present()) &&
      members.every((id) => plannedFrom.has(id) && atSend.has(id)) ? sessions : undefined;
    markSlotReady(
      itemKey,
      sequenceId,
      referenceMotion?.fingerprint ?? readied.fingerprint,
      run?.startPlan ?? startPlan,
      preparedPoses,
      speedCap.maxPercent,
      readied.speedPercent,
      {
        sessions: confirmed,
        referenceMotion,
        safeGroup: options.safeGroup === 1,
        ...(run ? { schedule: { departures: run.departures, totalMs: run.totalMs } } : {}),
      },
    );
    return { maxSpeedPercent: speedCap.maxPercent, speedPercent: readied.speedPercent, referenceMotion };
  };

  /**
   * GO 一个推子槽；成功后槽显示“启动”，并出一张来源为该槽的任务卡（同一动作已有卡片时沿用那张）。
   * run 给任务卡的继续 / 反向回用：速度沿用卡上的，方向按按钮定；缺省按推子和槽的反向开关。
   * 强制轨迹的速度在准备时已经随 1006 发了，GO 不再带速度：沿用准备时的，准备后再动推子不算。
   */
  const goSlot = async (
    slot: FaderSlotState,
    /** 已标好不参加的，以及准备好以后走不了的模型 */
    authored: ActionSequenceConfig,
    startPlan: NearestStartPlan | null,
    ready: SlotReadied,
    options: {
      run?: { speedPercent: number; reverse: boolean };
      external?: boolean;
      /** 准备时带上的全部模型；没写就是这次启动的 */
      prepared?: readonly number[];
    } = {},
  ): Promise<SignalExecutionResult> => {
    const { run, external } = options;
    const document = currentProject?.document;
    const generation = executionGeneration();
    const needsSession = external || panel.isHardwareEnabled();
    const starting = sequenceObjectIds(authored);
    if (!document || generation === null || (needsSession && !canDrive(starting))) {
      return { status: "skipped", reason: "工程或主控状态已变化" };
    }
    const sequenceId = authored.id;
    const sessions = plcRef.current.of(starting);
    // 非强制的帧表在 C++ 里，准备时带上的都可能收到指令，掉线的恢复后也算占用
    const members: ReadonlySet<number> = authored.trajectoryMode === true ? starting : new Set([...starting, ...options.prepared ?? []]);
    for (const pending of pendingStarts.current.values()) {
      if ([...members].some(id => pending.members.has(id))) {
        const reason = "动作涉及的设备正在启动";
        if (!external) toast.warning(reason);
        return { status: "skipped", reason };
      }
    }
    const pending = { members, sequenceId, reported: false };
    pendingStarts.current.set(slot.itemKey, pending);
    const previousStopRequestedAt = liveControl.current.cards.find(card => execCardActionId(card) === sequenceId)?.stopRequestedAt;
    const forcedReadySpeed =
      authored.trajectoryMode === true && typeof ready.speedPercent === "number" ? ready.speedPercent : undefined;
    const single = isSingleFrame(authored);
    const reverse = !single && (run?.reverse ?? slot.runOptions.reverse);
    const referenceMotion = forMembers(ready.referenceMotion ?? slot.referenceMotion, starting);
    const started = await goSequence({
      document: withExecutionSequence(document, referenceMotion?.sequence ?? authored),
      sequenceId,
      ...(external ? { requirePlcAck: true } : {}),
      // 非强制用本次准备的调速上限换算：下一条连做时 slot 还是准备前的快照
      faderPercent:
        run?.speedPercent ??
        forcedReadySpeed ??
        faderToSpeedPercent(slot.faderValue, ready.maxSpeedPercent),
      reverse,
      startPlan,
      maxSpeedPercent: ready.maxSpeedPercent,
    });
    // 启动期间有一台掉线不算失败，其余已经在走
    if (executionGeneration() !== generation ||
        (needsSession && (panel.getStatus().stopBlocked || isPreparationStale(sessions, plcRef.current.current)))) {
      return { status: "failed", reason: "启动期间发生总停或主控状态变化" };
    }
    if (!started.ok) {
      if (!external) reportSequenceResult(started);
      return { status: "failed", reason: started.message };
    }
    clearSlotReady(slot.itemKey);
    // 运行上报先到、任务已正常完成或已被操作员结束，迟到的 GO 回执不能重建任务。
    if (pending.reported) {
      const task = liveControl.current.cards.find(card => execCardActionId(card) === sequenceId);
      if (!task || task.status === "completed") {
        stopPreview();
        return { status: "started" };
      }
    }
    setSlotRunning(slot.itemKey, true);
    launch({
      kind: "sequence",
      previousStopRequestedAt,
      name: started.name,
      durationMs: null,
      source: { kind: "fader", slotIndex: slot.index, itemKey: slot.itemKey },
      speedPercent: started.speedPercent,
      ...(ready.maxSpeedPercent !== null ? { maxSpeedPercent: ready.maxSpeedPercent } : {}),
      sequenceId,
      sequenceHandle: members.size > starting.size
        ? { ...started.sequenceHandle, deviceId: [...members].sort((left, right) => left - right) } : started.sequenceHandle,
      trajectoryMode: slot.sequence?.trajectoryMode,
      // 单帧按准备时算出的总时长。拿末次出发时刻当总时长，正常走完会被判成中途停下
      totalMs: single ? slot.schedule?.totalMs : referenceMotion?.totalMs ?? sequenceTotalMs(authored),
      endMs: single ? undefined : sequenceEndMs(referenceMotion?.sequence ?? authored, reverse),
      ...(referenceMotion ? { referenceMotion } : {}),
      reverse,
      ...(single ? { singleFrame: true, departures: slot.schedule?.departures } : {}),
    });
    stopPreview();
    return { status: "started" };
  };

  /** 单帧的模型都已在目标上：没有运动可发，按走完处理，C 键可以接着往下 */
  const finishInPlace = (itemKey: string, authored: ActionSequenceConfig) => {
    recordCompletion(itemKey, { sequenceId: authored.id, reverse: false, deviceIds: [...sequenceObjectIds(authored)] });
    toast.info(`「${authored.name}」${authored.absentObjectIds ? "参加" : ""}的模型都已在目标位置`);
  };

  // 释放会停掉同一批物体，必须在准备或过渡运动前做。失败重试不重复释放。
  const releaseForPreparation = async (
    held: FaderSlotState | undefined, previous: ExecCard | undefined, valid: () => boolean,
  ) => {
    const document = currentProject?.document;
    if (!document || !valid()) return false;
    if (held?.sequence) {
      const authored = document.motion.actionSequences.find(entry => entry.id === held.sequence?.id);
      if (!authored) return false;
      const result = await cancelPreparedSequence({
        actionId: authored.id, trajectoryMode: authored.trajectoryMode === true,
        deviceId: plcRef.current.reachable(held.heldMembers ?? sequenceObjectIds(authored)),
      });
      if (!result.ok) { reportSequenceResult(result); return false; }
      clearSlotReady(held.itemKey);
    }
    if (!valid()) return false;
    if (previous?.sequenceHandle && !releasedForPreparation.current.has(previous.id)) {
      const released = await releaseSequence({
        actionId: previous.sequenceHandle.actionId,
        trajectoryMode: previous.trajectoryMode === true,
        deviceId: plcRef.current.reachable(previous.sequenceHandle.deviceId ?? []),
      });
      if (!released.ok) { reportSequenceResult(released); return false; }
      releasedForPreparation.current.add(previous.id);
    }
    return valid();
  };

  const transitionToNext = async (from: FaderSlotState, to: FaderSlotState, previous: FaderCompletion) => {
    const document = currentProject?.document;
    const generation = executionGeneration();
    if (transferSequences.current || generation === null || !document || !to.sequence || !to.entryId ||
        to.queuePosition !== from.queuePosition + 1 || to.sequence.id !== from.nextSequence?.id) return;
    const sequences = document.motion.actionSequences;
    const id = to.sequence.id;
    const saved = sequences.find(entry => entry.id === id);
    const { safeGroup } = to.runOptions;
    const chosen = saved && chooseMembers(saved, { safeGroup });
    if (chosen?.issue) { toast.warning(`${chosen.issue}，无法准备`); return; }
    const target = chosen?.sequence;
    const referenceMotion = target && planReferences(target);
    if (referenceMotion === null) return;
    const issue = resolveMotionLaunchBlock(referenceMotion ? withExecutionSequence(document, referenceMotion.sequence) : document, "sequence", id);
    if (issue) { toast.warning(issue.message); return; }
    if (!target) return;
    const targetIds = sequenceObjectIds(target);
    const stuck = [...targetIds].find((member) => problems.has(member));
    if (stuck !== undefined) { toast.warning(`${memberName(stuck)} ${problems.get(stuck)!.label}，无法准备`); return; }
    if (plcRef.current.isMixedSimulation(targetIds)) { toast.warning(MIXED_SIMULATION_NOTICE); return; }
    if (panel.isHardwareEnabled() && !canDrive(targetIds)) {
      toast.warning("主控正在总停或切换仿真，稍后再过渡");
      return;
    }
    // 上一条走完的要确认还停在终点。没走完、没参加的，下一条要带才看它停在哪；现在走不了的不看
    const previousAuthored = previous.referenceMotion?.sequence ?? sequences.find((entry) => entry.id === previous.sequenceId);
    const previousIds = previousAuthored ? [...sequenceObjectIds({ ...previousAuthored, absentObjectIds: undefined })]
      .filter((member) => previous.deviceIds.length === 0 || previous.deviceIds.includes(member) || targetIds.has(member)) : [];
    const staying = without(previousIds, awayIn(previousIds, true));

    // 过渡及解除旧占用都可能影响物体。锁定涉及的序列，其它物体仍可正常执行。
    const held = preparedSlotForChannel(from);
    const keys = new Set([from.itemKey, to.itemKey]);
    if (held) keys.add(held.itemKey);
    const members = new Set(targetIds);
    const sessions = plcRef.current.of(targetIds);
    // 单帧从设备现在的位置起步，这一步只准备，不发过渡运动，也就不涉及上一条的模型
    const single = isSingleFrame(target);
    if (!single) for (const member of staying) members.add(member);
    const prepared = held && sequences.find((entry) => entry.id === held.sequence?.id);
    if (prepared) for (const member of sequenceObjectIds(prepared)) members.add(member);
    const affected = new Set([previous.sequenceId, id]);
    for (const sequence of sequences) {
      if ([...sequenceObjectIds(sequence)].some((member) => members.has(member))) affected.add(sequence.id);
    }
    const devices = new Set(members);
    for (const motor of document.setup.motors) {
      if (motor.controlledObjectId !== null && members.has(motor.controlledObjectId)) devices.add(motor.id);
    }
    const conflicts = () => {
      const live = liveControl.current;
      return hasOtherManualHold(holdKey, devices) || [...members].some((member) => live.peerBusy.has(member)) ||
        live.manualTargets?.some((entry) => members.has(Number(entry.objectId))) ||
        live.cards.some((card) => {
          const actionId = execCardActionId(card);
          return (actionId !== undefined && affected.has(actionId)) ||
            card.sequenceHandle?.deviceId?.some((member) => devices.has(member));
        }) ||
        [...affected].some((sequenceId) => live.occupiedSlotForSequence(sequenceId, to.itemKey, held?.itemKey, keys));
    };
    if (conflicts()) { toast.warning("过渡涉及的模型已由其他任务或通道占用"); return; }
    if (!acquireSlots(...keys)) return;
    transferSequences.current = affected;
    setTransferPending(true);
    let ending = false;
    // 过渡中又有掉线、报错的：安全组关着，其余照常走完；开着就中止
    const remaining = () => chooseMembers(target, { safeGroup, prepared: true });
    const isCurrent = () => {
      const live = liveControl.current;
      const slot = live.faderSlots[from.index];
      const left = remaining().sequence;
      return !ending && transferSequences.current === affected && generation === executionGeneration() && !!left &&
        (!panel.isHardwareEnabled() || (canDrive(sequenceObjectIds(left)) && !isPreparationStale(sessions, plcRef.current.current))) && live.canRun &&
        live.projectId === currentProject.id && live.document?.motion === document.motion &&
        live.document.setup === document.setup && slot?.itemKey === from.itemKey &&
        live.adjacentFaderSlot(slot, 1)?.itemKey === to.itemKey &&
        transitionSource(slot, live.completedByItem) === previous && !conflicts();
    };
    let release: Promise<boolean> | undefined;
    try {
      if (single) {
        release = releaseForPreparation(held, undefined, isCurrent);
        if (!await release || !isCurrent()) return;
        const ready = await readySlot(to.itemKey, target, null, slotReadyOptions(to), telemetryRef.current, isCurrent);
        if (!ready || !isCurrent()) return;
        forgetCompletion(from.itemKey);
        selectChannelEntry(from.chapterId, from.index, to.entryId);
        if (ready === "in-place") finishInPlace(to.itemKey, target);
        return;
      }
      if (!previousAuthored) return;
      const arrived = await transition.run({
        from, to, previous, isCurrent,
        source: withParticipants(previousAuthored, staying),
        target: referenceMotion?.sequence ?? target,
        isAway: (member) => awayIn([member], true).length > 0,
        awayReason: () => remaining().issue,
        confirmReplan: () => replan.confirm(target.name, isCurrent),
        beforeMove: async () => {
          if (!isCurrent()) return false;
          setManualHold(holdKey, [...members]);
          release ??= releaseForPreparation(held, undefined, isCurrent);
          return release;
        },
      });
      const left = remaining().sequence;
      if (!arrived || !left || !isCurrent()) return;
      const motion = forMembers(referenceMotion, sequenceObjectIds(left));
      // 过渡已经把设备带到下一条的运行起点，禁止就近接入中间帧。
      const telemetry = telemetryRef.current;
      const gate = evaluateStartGate({
        sequence: motion?.sequence ?? left, objects: document.setup.controlledObjects, motors: document.setup.motors,
        telemetryByObjectId: telemetry, nearest: false, reverse: to.runOptions.reverse,
      });
      if (gate.status !== "at-start" || gate.midCurve) {
        toast.warning(gate.status === "error" ? gate.message : "设备不在下一条起点，未准备");
        return;
      }
      const ready = await readySlot(to.itemKey, left, gate.plan, { ...slotReadyOptions(to), referenceMotion: motion }, telemetry, isCurrent);
      if (!ready || !isCurrent()) return;
      forgetCompletion(from.itemKey);
      selectChannelEntry(from.chapterId, from.index, to.entryId);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "通道过渡失败");
    } finally {
      ending = true;
      replan.cancel();
      // D 或总停可能先于旧任务的解除应答返回。等应答完成后才允许重试。
      await release?.catch(() => false);
      setManualHold(holdKey, null);
      transferSequences.current = null;
      setTransferPending(false);
      releaseSlots(...keys);
    }
  };

  // 停点仍属于旧任务，浏览不动它。只有显式准备成功，才将本路交给新条目。
  const beginReady = async (
    slot: FaderSlotState, authored: ActionSequenceConfig, startPlan: NearestStartPlan | null,
    cardId?: string | null, referenceMotion?: ReferenceMotion,
  ) => {
    const document = currentProject?.document;
    const generation = executionGeneration();
    const plannedFrom = telemetryRef.current;
    const sequenceId = authored.id;
    const validSession = () => generation !== null && generation === executionGeneration() &&
      (!panel.isHardwareEnabled() || (!panel.getStatus().stopBlocked && plcRef.current.online));
    if (!validSession()) {
      if (generation !== null) toast.warning(panel.getStatus().stopBlocked ? "正在总停止，结束后再准备" : "主控未连接，无法准备");
      return;
    }
    const channelCards = cardsInChannel(slot);
    const previous = channelCards[0];
    if (!canRun || !document || channelCards.length > 1 || (previous?.id ?? null) !== (cardId ?? null)) return;
    if (previous && blocksChannelNavigation(previous)) return;
    const held = preparedSlotForChannel(slot);
    if (sequenceClaimed(sequenceId, slot.itemKey, previous?.id, held?.itemKey)) return;
    const keys = new Set([slot.itemKey]);
    if (held) keys.add(held.itemKey);
    if (previous?.source.kind === "fader") keys.add(previous.source.itemKey);
    if (!acquireSlots(...keys)) return;
    try {
      if ((held || previous) && !await releaseForPreparation(held, previous, validSession)) return;
      // 操作员可能在等待解除旧占用时切换工程、章节，或执行总停止。
      const live = liveControl.current;
      if (!validSession() || !live.canRun || live.projectId !== currentProject?.id || live.faderSlots[slot.index]?.itemKey !== slot.itemKey) return;
      if (previous && !live.cards.some(card => card.id === previous.id && !blocksChannelNavigation(card))) return;
      const ready = await readySlot(slot.itemKey, authored, startPlan, { ...slotReadyOptions(slot), referenceMotion }, plannedFrom);
      if (ready && previous) {
        close(previous.id, { release: false });
        releasedForPreparation.current.delete(previous.id);
      }
      if (ready === "in-place") finishInPlace(slot.itemKey, authored);
    } finally {
      releaseSlots(...keys);
    }
  };

  /**
   * 任务卡的继续 / 反向回：同一个动作在它的推子槽上先释放、再按就近计划准备、再 GO，
   * 速度沿用卡上的，GO 后沿用原来那张卡。准备是按这次的方向和接入帧算的，GO 没成功就撤掉准备，
   * 免得推子槽之后按槽自己的开关直接 GO。
   */
  const rerunOnSlot = (
    cardId: string,
    slot: FaderSlotState,
    authored: ActionSequenceConfig,
    startPlan: NearestStartPlan | null,
    reverse: boolean,
  ) => {
    if (!currentProject?.document) return;
    const card = cards.find((entry) => entry.id === cardId);
    if (!card || !canRerunExecCard(card)) return;
    if (!acquireSlots(slot.itemKey)) return;
    void (async () => {
      try {
        // if (card.sequenceHandle) {
        //   const released = await releaseSequence({
        //     actionId: card.sequenceHandle.actionId,
        //     trajectoryMode: card.trajectoryMode === true,
        //     deviceId: card.sequenceHandle.deviceId ?? [],
        //   });
        //   if (!released.ok) {
        //     reportSequenceResult(released);
        //     return;
        //   }
        // }
        const members = sequenceObjectIds(authored);
        const readied = await readySlot(slot.itemKey, authored, startPlan, {
          safeGroup: slot.runOptions.safeGroup ? 1 : 0,
          runDirection: !reverse,
          speedPercent: card.speedPercent,
          referenceMotion: forMembers(card.referenceMotion, members),
        });
        if (!readied || readied === "in-place") return;
        // 准备回执和 GO 之间又有掉线的
        const chosen = chooseMembers(authored, { safeGroup: slot.runOptions.safeGroup, prepared: true });
        if (chosen.issue) toast.warning(`${chosen.issue}，不能执行`);
        const started = chosen.sequence && await goSlot(slot, chosen.sequence, startPlan, readied, {
          run: { speedPercent: card.speedPercent, reverse }, prepared: [...members],
        });
        if (started?.status !== "started") clearSlotReady(slot.itemKey);
      } finally {
        releaseSlots(slot.itemKey);
      }
    })();
  };

  const handleConfirmEntry = (plan: NearestStartPlan) => {
    if (!canRun || !poseDialog || !entryRequest) return;
    if (poseConfirmLockRef.current) return;
    const slot = dialogSlot;
    if (!slot || slot.isBusy) return;
    if (poseDialog.intent !== "fader" && !poseDialog.cardId) return;
    if (sequenceClaimed(poseDialog.sequenceId, slot.itemKey, poseDialog.cardId ?? undefined, preparedSlotForChannel(slot)?.itemKey)) {
      toast.warning("该动作已由其他任务占用");
      setPoseDialog(null);
      return;
    }
    const saved = currentProject?.document?.motion.actionSequences.find((item) => item.id === poseDialog.sequenceId);
    if (!saved) return;
    const card = cards.find((entry) => entry.id === poseDialog.cardId);
    const chosen = chooseMembers(saved, {
      safeGroup: slot.runOptions.safeGroup,
      joined: poseDialog.intent === "rerun" ? card?.sequenceHandle?.deviceId : undefined,
    });
    if (chosen.issue !== null) {
      toast.warning(`${chosen.issue}，无法准备`);
      return;
    }
    const authored = chosen.sequence;
    const members = sequenceObjectIds(authored);
    if (!canPrepare(members)) return;
    // 弹窗开着时设备动过（别的动作、手动），或者有模型掉线、恢复：按现在的重算，让操作者再确认一次
    const membersChanged = !sameIds(members, poseDialog.memberIds);
    const atOpen = capturePreparedPoses(members, poseDialog.telemetryByObjectId);
    if (membersChanged || !matchesCurrentPosition(atOpen, entryRequest.input.objects, telemetryRef.current)) {
      const referenceMotion = poseDialog.intent === "rerun"
        ? forMembers(poseDialog.referenceMotion, members) : planReferences(authored);
      if (referenceMotion === null) {
        setPoseDialog(null);
        return;
      }
      setPoseDialog({
        ...poseDialog,
        referenceMotion,
        memberIds: [...members],
        telemetryByObjectId: new Map(telemetryRef.current),
        notice: membersChanged ? MEMBERS_CHANGED_NOTICE : POSITION_CHANGED_NOTICE,
      });
      return;
    }
    poseConfirmLockRef.current = true;
    const { cardId } = poseDialog;
    setPoseDialog(null);
    if (poseDialog.intent === "rerun" && cardId) {
      rerunOnSlot(cardId, slot, authored, plan, poseDialog.reverse);
      return;
    }
    void beginReady(slot, authored, plan, cardId, poseDialog.referenceMotion);
  };

  const openEntryDialog = (
    state: Omit<EntryDialogState, "nearest" | "telemetryByObjectId" | "notice">,
    options: StartGateOptions,
  ) =>
    setPoseDialog({
      ...state,
      nearest: options.nearest,
      telemetryByObjectId: new Map(telemetryByObjectId),
      notice: null,
    });

  /**
   * 继续 / 反向回：开启就近。runTime 就是原曲线帧，正向和反向都把它作为 stopped_time_ms，
   * 沿这次的运行方向找位置最近的接入帧，准备后直接 GO。
   * 只是这一次按就近和该方向走，槽上保存的就近 / 反向开关不变。PLC 没上报过时没有参考帧，从方向起点找。
   */
  const handleRerun = (cardId: string, intent: RerunIntent) => {
    const card = cards.find((entry) => entry.id === cardId);
    if (!canRun || !card || !canRerunExecCard(card) || card.sequenceId === undefined || poseDialog) return;
    const sequenceId = card.sequenceId;
    const slot = card.source.kind === "fader" ? slotForItem(card.source.itemKey) : undefined;
    if (!slot || slot.sequence?.id !== sequenceId || faderSlots[slot.index]?.itemKey !== slot.itemKey) {
      toast.warning("请切换到该任务所属章节再操作");
      return;
    }
    if (slot.isBusy || sequenceClaimed(sequenceId, slot.itemKey, cardId)) return;
    const document = currentProject?.document;
    const source = document?.motion.actionSequences.find(entry => entry.id === sequenceId);
    if (source && (card.referenceMotion || hasStaggeredRefs(source)) &&
      card.referenceMotion?.fingerprint !== sequenceReadyFingerprint(source)) {
      toast.warning("本次运行的引用轨迹不可用或已变化，请重新准备");
      return;
    }
    const issue = resolveMotionLaunchBlock(document && card.referenceMotion
      ? withExecutionSequence(document, card.referenceMotion.sequence) : document, "sequence", sequenceId);
    if (issue) {
      toast.warning(issue.message);
      return;
    }
    if (!document || !source) return;
    // 上次没带上的停在别处，接着走也不带它
    const chosen = chooseMembers(source, { safeGroup: slot.runOptions.safeGroup, joined: card.sequenceHandle?.deviceId });
    if (chosen.issue !== null) {
      toast.warning(`${chosen.issue}，无法准备`);
      return;
    }
    const authored = chosen.sequence;
    const members = sequenceObjectIds(authored);
    if (!canPrepare(members)) return;
    const referenceMotion = forMembers(card.referenceMotion, members);
    const reverse = intent === "continue" ? card.reverse === true : card.reverse !== true;
    const referenceFrameMs = card.run?.runTimeMs;
    const options: StartGateOptions = {
      nearest: true,
      reverse,
      ...(referenceFrameMs !== undefined ? { referenceFrameMs } : {}),
    };
    const gate = evaluateStartGate({
      sequence: referenceMotion?.sequence ?? authored,
      objects: document.setup.controlledObjects,
      motors: document.setup.motors,
      telemetryByObjectId,
      ...options,
    });
    if (needsEntryDialog(gate, "rerun")) {
      openEntryDialog(
        {
          intent: "rerun",
          referenceMotion,
          memberIds: [...members],
          itemKey: slot.itemKey,
          cardId,
          sequenceId,
          reverse,
          ...(referenceFrameMs !== undefined ? { referenceFrameMs } : {}),
        },
        options,
      );
      return;
    }
    rerunOnSlot(cardId, slot, authored, gate.status === "at-start" ? gate.plan : null, reverse);
  };

  /** 推子槽 Ready：按槽的就近 / 反向开关判断，需要时先弹接入点选择。单帧只能从头，不用选 */
  const readyFromSlot = (slot: FaderSlotState, authored: ActionSequenceConfig, referenceMotion?: ReferenceMotion, cardId?: string) => {
    const document = currentProject?.document;
    if (poseDialog || !document) return;
    const members = sequenceObjectIds(authored);
    if (!canPrepare(members)) return;
    if (isSingleFrame(authored)) {
      void beginReady(slot, authored, null, cardId);
      return;
    }
    const gate = evaluateStartGate({
      sequence: referenceMotion?.sequence ?? authored,
      objects: document.setup.controlledObjects,
      motors: document.setup.motors,
      telemetryByObjectId,
      ...slot.runOptions,
    });
    if (needsEntryDialog(gate, "fader")) {
      openEntryDialog(
        {
          intent: "fader", itemKey: slot.itemKey, cardId: cardId ?? null, sequenceId: authored.id, memberIds: [...members],
          reverse: slot.runOptions.reverse, referenceMotion,
        },
        slot.runOptions,
      );
      return;
    }
    void beginReady(slot, authored, gate.status === "at-start" ? gate.plan : null, cardId, referenceMotion);
  };

  /** 手动 B 可发起准备。外部信号只消费已确认的 GO，不切换条目、补准备或等待人工确认。 */
  const triggerSlot = async (
    slot: FaderSlotState,
    sequenceId: number,
    signal?: SignalTrigger,
  ): Promise<SignalExecutionResult> => {
    const skip = (reason: string, warn = false): SignalExecutionResult => {
      if (warn && !signal) toast.warning(reason);
      return { status: "skipped", reason };
    };
    if (!canRun) return skip("无动作运行权限");
    if (signal && (isLocked || panel.isKeyLocked())) return skip("控台已锁定");
    if (slot.isBusy || pendingKeys.current.has(slot.itemKey) || poseDialog || preparedPoseAlert) return skip("执行器忙或正在等待确认");
    if (signal && slot.phase !== "ready") return skip("节目项未准备或已运行");
    const channelCards = cardsInChannel(slot);
    const prior = channelCards[0];
    if (channelCards.length > 1 || (prior && (signal || blocksChannelNavigation(prior)))) return skip("通道已被占用");
    // 单帧停下后不能继续，再按准备就是从头来
    const restartable = prior?.status === "completed" || (prior?.singleFrame && prior.status === "stopped");
    if (slot.phase === "running" && !restartable) return skip("节目项正在运行");
    if (sequenceClaimed(sequenceId, slot.itemKey, prior?.id, preparedSlotForChannel(slot)?.itemKey)) {
      return skip("该动作已由其他任务占用", true);
    }
    const document = currentProject?.document;
    const saved = document?.motion.actionSequences.find(item => item.id === sequenceId);
    // 没准备时定这次带哪几台。准备好以后只会少不会多，走不了的不带
    const isReady = slot.phase === "ready";
    const chosen = saved && chooseMembers(saved, { safeGroup: slot.runOptions.safeGroup, joined: slot.members, prepared: isReady });
    if (chosen?.issue) return skip(`${chosen.issue}，${isReady ? "不能执行" : "无法准备"}`, true);
    const authored = chosen?.sequence;
    const referenceMotion = isReady ? slot.referenceMotion : authored && planReferences(authored);
    if (referenceMotion === null) return skip("引用动作无法展开");
    if (authored && hasStaggeredRefs(authored) && referenceMotion?.fingerprint !== sequenceReadyFingerprint(authored)) {
      return skip("引用动作已变化，请重新准备", true);
    }
    const issue = resolveMotionLaunchBlock(document && referenceMotion
      ? withExecutionSequence(document, referenceMotion.sequence) : document, "sequence", sequenceId);
    if (issue) return skip(issue.message, true);
    if (!document) return skip("未打开工程");
    if (!authored) return skip("动作序列不存在");

    if (!isReady) {
      readyFromSlot(slot, authored, referenceMotion, prior?.id);
      return skip("节目项未准备");
    }

    const members = [...sequenceObjectIds(authored)];
    const preparedPoses = slot.preparedPoses && posesOf(slot.preparedPoses, members);
    const confirmation = slot.readyConfirmation;
    if (confirmation && consumed.current.has(confirmation)) return skip("本次准备已使用");
    const stale = !slot.readySessions || isPreparationStale(slot.readySessions, plcRef.current.current);
    if (signal) {
      if (!confirmation || stale || !canDrive(members)) return skip("当前主控未确认准备");
      if (confirmation.stopGeneration !== executionGeneration()) return skip("总停后需重新准备");
      if (signal.timestamp < confirmation.at) return skip("信号早于准备完成");
      if (!preparedPoses || members.some(id => !preparedPoses[id] || !telemetryByObjectId.has(id))) {
        return skip("缺少设备位置");
      }
      const devices = new Set(members);
      for (const motor of document.setup.motors) {
        if (motor.controlledObjectId !== null && devices.has(motor.controlledObjectId)) devices.add(motor.id);
      }
      if ([...devices].some(id => peerBusy.has(id)) || getManualHoldIds().some(id => devices.has(id)) ||
          manualTargets?.some(entry => devices.has(Number(entry.objectId))) ||
          cards.some(card => card.sequenceHandle?.deviceId?.some(id => devices.has(id)))) {
        return skip("动作涉及的设备已被占用");
      }
    } else if (panel.isHardwareEnabled() && stale) {
      clearSlotReady(slot.itemKey);
      return skip("主控状态已变化，请重新准备", true);
    }
    if (plcRef.current.isMixedSimulation(members)) return skip(MIXED_SIMULATION_NOTICE, true);
    // 准备之后别的动作可能先走了。它等着出发的模型位置没变，下面的位置核对看不出来
    const occupied = occupiedIssue(members);
    if (occupied) return skip(occupied, true);
    if (preparedPoses && !matchesCurrentPosition(
      preparedPoses, document.setup.controlledObjects, telemetryByObjectId, isSingleFrame(authored),
    )) {
      if (!signal) setPreparedPoseAlert({ itemKey: slot.itemKey, sequenceId });
      return skip("设备位置已变化，请重新准备");
    }
    if (!acquireSlots(slot.itemKey)) return skip("执行器忙");
    try {
      const result = await goSlot(slot, authored, slot.startPlan, {
        maxSpeedPercent: slot.maxSpeedPercent,
        speedPercent: slot.readySpeedPercent,
      }, { external: !!signal, prepared: slot.members });
      if (confirmation && (result.status === "started" || (signal && result.status === "failed"))) consumed.current.add(confirmation);
      // 中断或超时不能说明 PLC 没有收到 GO。下一次外部启动前必须显式重备。
      if (signal && result.status === "failed") invalidateSlotReady(slot.itemKey);
      return result;
    } finally {
      releaseSlots(slot.itemKey);
    }
  };

  const handleTriggerSequence = (slotIndex: number, sequenceId: number) => {
    const slot = faderSlots[slotIndex];
    if (slot?.sequence?.id === sequenceId) void triggerSlot(slot, sequenceId);
  };

  useSignalExecutor(async (target, event) => {
    if (program.id !== target.programId || currentChapterId !== target.chapterId) {
      return { status: "skipped", reason: "目标节目或章节未加载" };
    }
    const slot = faderSlots.find(item => item.chapterId === target.chapterId &&
      item.entryId === target.entryId && item.sequence?.id === target.sequenceId);
    if (!slot) return { status: "skipped", reason: "通道当前条目与触发目标不匹配" };
    return triggerSlot(slot, target.sequenceId, event);
  });

  /** 主动取消准备：先通知 PLC，成功后再清掉该节目项的已准备 */
  const handleCancelReady = (itemKey: string) => {
    const slot = slotForItem(itemKey);
    if (!canRun || !slot || slot.isBusy || (slot.sequence && transferSequences.current?.has(slot.sequence.id))) return;
    const alerted = preparedPoseAlert?.itemKey === itemKey ? preparedPoseAlert : null;
    if (slot.phase !== "ready" && !slot.hasHeldPreparation && !alerted) return;
    if (!acquireSlots(itemKey)) return;
    const sequenceId = slot.sequence?.id;
    const authored = currentProject?.document?.motion.actionSequences.find(
      (entry) => entry.id === sequenceId,
    );
    void (async () => {
      try {
        if (authored) {
          const canceled = await cancelPreparedSequence({
            actionId: authored.id,
            trajectoryMode: authored.trajectoryMode === true,
            deviceId: plcRef.current.reachable(slot.heldMembers ?? alerted?.memberIds ?? sequenceObjectIds(authored))
              .sort((left, right) => left - right),
          });
          if (!canceled.ok) {
            reportSequenceResult(canceled);
            return;
          }
        }
        clearSlotReady(itemKey);
        setPreparedPoseAlert((current) => (current?.itemKey === itemKey ? null : current));
      } finally {
        releaseSlots(itemKey);
      }
    })();
  };

  /** 准备后设备被移动过：撤掉准备，按现在的位置重新走 Ready（需要时弹接入点选择） */
  const handleReprepare = (alert: PreparedPoseAlert) => {
    if (!canRun || pendingKeys.current.has(alert.itemKey)) return;
    setPreparedPoseAlert(null);
    invalidateSlotReady(alert.itemKey);
    const slot = slotForItem(alert.itemKey);
    const saved = currentProject?.document?.motion.actionSequences.find((entry) => entry.id === alert.sequenceId);
    if (!slot || !saved || slot.isBusy || slot.sequence?.id !== alert.sequenceId) return;
    const chosen = chooseMembers(saved, { safeGroup: slot.runOptions.safeGroup });
    if (chosen.issue !== null) {
      toast.warning(`${chosen.issue}，无法准备`);
      return;
    }
    const referenceMotion = planReferences(chosen.sequence);
    if (referenceMotion !== null) readyFromSlot(slot, chosen.sequence, referenceMotion);
  };

  const handleContinue = (cardId: string) => handleRerun(cardId, "continue");
  const triggerSequenceRef = useRef(handleTriggerSequence);
  triggerSequenceRef.current = handleTriggerSequence;
  const handleStableTriggerSequence = useCallback(
    (slotIndex: number, sequenceId: number) => triggerSequenceRef.current(slotIndex, sequenceId),
    [],
  );
  const transfer = {
    active: transition.active,
    pending: transferPending,
    completedByItem,
    stop: () => { replan.cancel(); transition.stop(); },
  };

  return (
    <section className={cn("flex min-h-0 overflow-hidden rounded-lg bg-card", className)}>
      {panelStatus.state === "online" ? (
        <PanelExecutors onTrigger={handleStableTriggerSequence}
          transfer={transfer}
          onNavigate={handleNavigateChannel} onContinue={handleContinue}
          poseValid={(slot, members) => !!slot.preparedPoses && !!currentProject?.document && matchesCurrentPosition(
            posesOf(slot.preparedPoses, members), currentProject.document.setup.controlledObjects, telemetryByObjectId,
            slot.sequence?.singleFrame === true,
          )} />
      ) : null}
      <div data-guide="console-action-faders" className="min-w-0 flex-1">
        <Executors
          problems={problems}
          transfer={transfer}
          hardwareOnline={panelStatus.state === "online"}
          onTriggerSequence={handleStableTriggerSequence}
          onCancelReady={handleCancelReady}
          onNavigateChannel={handleNavigateChannel}
          onContinue={handleContinue}
          onReverseBack={(cardId) => handleRerun(cardId, "reverse-back")}
        />
      </div>
      {replan.dialog}
      <StartEntryDialog
        request={entryRequest}
        onCancel={() => setPoseDialog(null)}
        onConfirm={handleConfirmEntry}
      />
      {preparedPoseAlert !== null ? (
        <PreparedPoseDialog
          open
          onCancelReady={() => handleCancelReady(preparedPoseAlert.itemKey)}
          onReprepare={() => handleReprepare(preparedPoseAlert)}
        />
      ) : null}
    </section>
  );
};
