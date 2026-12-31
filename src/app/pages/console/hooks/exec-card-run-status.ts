import type { TrajectoryMode } from "@shared/action-sequence";
import type { SingleFrameDeparture } from "@/app/project/action-sequence/single-frame";
import { isCppAckOk } from "@shared/csocket/ack";
import { ACTION_RUN_STALE_MS, ACTION_RUN_STATE, isActionInMotion } from "@shared/csocket/action-run";
import type { ReferenceMotion, SequenceRuntimeHandle } from "./sequence-execution";
import { singleFrameArrival, type ReadModelFeedback } from "./single-frame-arrival";
import type { ExecCard, ExecCardRun, ExecCardSource } from "./use-exec-cards";

export { ACTION_RUN_STALE_MS, ACTION_RUN_STATE };

/** runTime（轨迹运行的当前帧）换算成毫秒的系数 */
export const ACTION_RUN_TIME_UNIT_MS = 1;

export type ActionRunReport = {
  actionId: number;
  state: number;
  loopCount: number;
  loopCountSet: number;
  runTimeMs: number;
  missingFrame?: true;
};

/** PLC 上报了没有任务卡的动作时，用来补建任务卡的信息（来自序列和执行槽） */
export type ActionCardSeed = {
  name: string;
  source: ExecCardSource;
  speedPercent: number;
  maxSpeedPercent?: number;
  sequenceId?: number;
  sequenceHandle: SequenceRuntimeHandle;
  trajectoryMode?: TrajectoryMode;
  totalMs?: number;
  endMs?: number;
  reverse?: boolean;
  singleFrame?: boolean;
  departures?: readonly SingleFrameDeparture[];
  referenceMotion?: ReferenceMotion;
};

export const fallbackActionCardSeed = (actionId: number): ActionCardSeed => ({
  name: `动作 ${actionId}`,
  source: { kind: "external" },
  speedPercent: 100,
  sequenceHandle: { actionId },
});

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const parseReport = (raw: unknown): ActionRunReport | null => {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  if (!isFiniteNumber(item.actionId) || !isActionInMotion(item.state)) return null;
  return {
    actionId: item.actionId,
    state: item.state,
    loopCount: isFiniteNumber(item.loopCount) ? item.loopCount : 0,
    loopCountSet: isFiniteNumber(item.loopCountSet) ? item.loopCountSet : 0,
    runTimeMs: isFiniteNumber(item.runTime) ? item.runTime * ACTION_RUN_TIME_UNIT_MS : 0,
    ...(!isFiniteNumber(item.runTime) ? { missingFrame: true as const } : {}),
  };
};

export const parseActionRunReports = (msg: unknown): ActionRunReport[] => {
  if (!isCppAckOk(msg) || !Array.isArray(msg.data)) return [];
  return msg.data.flatMap((raw) => {
    const report = parseReport(raw);
    return report ? [report] : [];
  });
};

export const execCardActionId = (card: ExecCard): number | undefined =>
  card.sequenceHandle?.actionId ?? card.sequenceId;

/** 回轨迹中不能调速 */
export const isExecCardInTransition = (card: ExecCard): boolean =>
  card.status === "running" && card.run?.state === ACTION_RUN_STATE.transition;

/** 动作真正停下来（PLC 不再上报）之后才允许关闭任务卡 */
export const canCloseExecCard = (card: ExecCard): boolean =>
  !card.plcActive && card.status !== "running" && card.status !== "stopping";

/** 停在半路或正常结束。推子槽的正常结束在结算时直接移出任务列表。 */
export const isExecCardAtRest = (card: ExecCard): boolean =>
  card.status === "stopped" || card.status === "completed";

export const blocksChannelNavigation = (card: ExecCard): boolean =>
  Boolean(card.plcActive || card.emergencyStopped || !isExecCardAtRest(card));

/** 继续 / 反向回：停稳、PLC 不再上报之后才能重新准备。单帧没有这两个，只能从头准备 */
export const canRerunExecCard = (card: ExecCard): boolean =>
  !card.singleFrame &&
  !card.plcActive &&
  !card.emergencyStopped &&
  (isExecCardAtRest(card) || card.status === "paused");

const cardFromSeed = (actionId: number, seed: ActionCardSeed, run: ExecCardRun): ExecCard => ({
  id: `card-action-${actionId}-${run.reportedAt.toString(36)}`,
  kind: "sequence",
  name: seed.name,
  source: seed.source,
  durationMs: null,
  elapsedMs: 0,
  speedPercent: seed.speedPercent,
  ...(seed.maxSpeedPercent !== undefined ? { maxSpeedPercent: seed.maxSpeedPercent } : {}),
  status: "running",
  startedAt: run.reportedAt,
  emergencyStopped: false,
  sequenceHandle: seed.sequenceHandle,
  run,
  plcActive: true,
  ...(seed.sequenceId !== undefined ? { sequenceId: seed.sequenceId } : {}),
  ...(seed.trajectoryMode !== undefined ? { trajectoryMode: seed.trajectoryMode } : {}),
  ...(seed.totalMs !== undefined ? { totalMs: seed.totalMs } : {}),
  ...(seed.endMs !== undefined ? { endMs: seed.endMs } : {}),
  ...(seed.reverse !== undefined ? { reverse: seed.reverse } : {}),
  ...(seed.singleFrame ? { singleFrame: true } : {}),
  ...(seed.departures ? { departures: seed.departures } : {}),
  ...(seed.referenceMotion ? { referenceMotion: seed.referenceMotion } : {}),
});

/**
 * 把 PLC 上报写进任务卡。已停止 / 已结束的任务卡又被上报时恢复为运行中；停止中的保持停止中（还在减速）。
 * 没有任务卡的执行中动作补建一张，保证执行中的动作一定在任务卡里。
 */
export const applyActionRunReports = (
  cards: ExecCard[],
  reports: readonly ActionRunReport[],
  now: number,
  seed: (actionId: number) => ActionCardSeed,
): ExecCard[] | null => {
  let next = cards;
  for (const report of reports) {
    const run: ExecCardRun = {
      state: report.state,
      loopCount: report.loopCount,
      loopCountSet: report.loopCountSet,
      runTimeMs: report.runTimeMs,
      ...(report.missingFrame ? { missingFrame: true } : {}),
      reportedAt: now,
    };
    const index = next.findIndex((card) => execCardActionId(card) === report.actionId);
    if (index < 0) {
      next = [cardFromSeed(report.actionId, seed(report.actionId), run), ...next];
      continue;
    }
    const card = next[index]!;
    const revive = isExecCardAtRest(card) || card.status === "paused";
    // 只跑一遍的正向动作到过终点，位置又回到 0，是走完后清零，不是停在起点
    const cleared = !revive && !card.reverse && run.loopCountSet === 1 && run.runTimeMs === 0 && card.run?.atEnd === true;
    const atEnd = cleared || nearEnd(card, run);
    const updated: ExecCard = {
      ...card,
      run: atEnd ? { ...run, atEnd } : run,
      plcActive: true,
      ...(card.arrivalAtStop ? { arrivalAtStop: undefined } : {}),
      ...(revive ? { status: "running" as const } : {}),
    };
    next = next.map((entry, entryIndex) => (entryIndex === index ? updated : entry));
  }
  return next === cards ? null : next;
};

/** 本机在运行的动作：正在运行（含暂停）的、已下发停止还没停稳的任务卡名 */
export type LocalActiveRuns = { running: string[]; stopping: string[] };

/**
 * 本机启动、还没停下的动作（退出软件、切工程前要先停）：运行中、暂停、停止中的任务卡。
 * 来源是「外部」的不算——不是本机启动的。
 * 热备时另一台运行的动作，主进程已从本机的上报里滤掉（filterActionReport），本机没有它们的卡，也不算。
 */
export const localActiveRuns = (cards: readonly ExecCard[]): LocalActiveRuns => {
  const running: string[] = [];
  const stopping: string[] = [];
  for (const card of cards) {
    if (card.source.kind === "external") continue;
    if (card.status === "running" || card.status === "paused") running.push(card.name);
    else if (card.status === "stopping") stopping.push(card.name);
  }
  return { running, stopping };
};

/**
 * GO 成功后登记任务卡。PLC 的上报可能比 GO 的应答先到，这时已经按上报补建过一张卡：
 * 同一动作只保留一张。继续 / 反向回会复用旧停卡，只有发 GO 前已有的停止记录才属于上一轮。
 */
export const addLaunchedCard = (cards: ExecCard[], launched: ExecCard, previousStopRequestedAt?: number): ExecCard[] => {
  const actionId = execCardActionId(launched);
  const index =
    actionId === undefined ? -1 : cards.findIndex((card) => execCardActionId(card) === actionId);
  if (index < 0) return [launched, ...cards];
  const existing = cards[index]!;
  if (existing.emergencyStopped || existing.dismissWhenSettled) return cards;
  // 等 GO 回执期间也能按停止，甚至可能已经停稳。停止未确认时状态会恢复为运行中，仍须保留停止记录。
  const stoppedDuringGo = existing.status === "stopping" ||
    (existing.stopRequestedAt !== undefined && existing.stopRequestedAt !== previousStopRequestedAt);
  const merged: ExecCard = {
    ...launched,
    id: existing.id,
    ...(existing.plcActive || stoppedDuringGo
      ? { startedAt: existing.startedAt, run: existing.run, plcActive: existing.plcActive }
      : {}),
    ...(stoppedDuringGo ? { status: existing.status, stopRequestedAt: existing.stopRequestedAt } : {}),
  };
  return cards.map((card, cardIndex) => (cardIndex === index ? merged : card));
};

const isReported = (card: ExecCard, now: number): boolean =>
  card.run !== undefined && now - card.run.reportedAt <= ACTION_RUN_STALE_MS;

export const hasFreshMotionReport = (card: ExecCard, now: number): boolean =>
  card.plcActive === true && isReported(card, now) && isActionInMotion(card.run?.state);

/**
 * 离终点只剩判静默那段时间就能走完的路。PLC 走完就不再上报，末帧常常收不到，
 * 这么近还没有人按停止，就是自己走完的，不能当成停在半路。
 */
const nearEnd = (card: ExecCard, run: ExecCardRun): boolean => {
  const end = card.endMs ?? (card.reverse ? 0 : card.totalMs);
  if (end === undefined || run.missingFrame || run.runTimeMs < 0) return false;
  const leftMs = card.reverse ? run.runTimeMs - end : end - run.runTimeMs;
  return leftMs <= ACTION_RUN_STALE_MS * (card.speedPercent / 100);
};

const silentRunStatus = (card: ExecCard, listeningSince: number): "completed" | "stopped" => {
  const { run } = card;
  if (card.stopRequestedAt !== undefined || card.emergencyStopped ||
      run?.state !== ACTION_RUN_STATE.running || run.loopCountSet <= 0) return "stopped";
  // 只跑一遍的不看第几次：有没有走完由位置判断
  if (card.source.kind === "fader" &&
      ((run.loopCountSet > 1 && run.loopCount < run.loopCountSet) || run.reportedAt < listeningSince ||
        !(run.atEnd || nearEnd(card, run)))) return "stopped";
  return "completed";
};

/**
 * PLC 不再上报的任务卡停下来。restingObjectIds 是已静止的模型，加上离线、报错等不到静止的：
 * 运行中的按 silentRunStatus 分正常结束 / 已停止；停止中的视为已真正停下（从未上报过的，按停止请求后的静默时间算）。
 * 总停止后待清掉的（dismissWhenSettled）停下来就直接移除。
 */
export const settleSilentCards = (
  cards: ExecCard[], now: number, listeningSince = 0, restingObjectIds?: ReadonlySet<number>,
  getById?: ReadModelFeedback,
): ExecCard[] | null => {
  let changed = false;
  const next = cards.flatMap((card): ExecCard[] => {
    if (isReported(card, now)) return [card];
    const wasActive = card.plcActive === true;
    const stopSettled =
      card.status === "stopping" && now - (card.stopRequestedAt ?? 0) > ACTION_RUN_STALE_MS;
    const runSettled = wasActive && card.status === "running";
    if (!wasActive && !stopSettled) return [card];
    // 动作上报先消失时，等相关模型也确认静止。总停仍由自己的清理流程处理。
    if ((stopSettled || runSettled) && !card.dismissWhenSettled && !card.emergencyStopped &&
        card.source.kind === "fader" && restingObjectIds &&
        card.sequenceHandle?.deviceId?.some(id => !restingObjectIds.has(id))) return [card];
    changed = true;
    if (card.dismissWhenSettled) return [];
    const status = runSettled ? silentRunStatus(card, listeningSince) : stopSettled ? "stopped" : card.status;
    if (runSettled && status === "completed" && card.singleFrame) {
      // 末帧时间只能说明时间轴走完。停在目标外或无法确认时保留任务，不能生成 C 键的完成记录。
      const { departures = [], run } = card;
      const arrivalAtStop = new Map(departures.map(row => {
        // 末帧允许缺两个采样周期，但不能据此跳过尚未出发的模型。
        const due = row.inPlace || (run && row.departMs <= run.runTimeMs);
        return [row.objectId, due ? singleFrameArrival(row, getById?.(row.objectId)) : "unknown"] as const;
      }));
      // 离线、报错的不等它到位，其余到位就算走完。一台都没有到位的不算
      const expected = [...arrivalAtStop].filter(([id, state]) => state !== "fault" && !card.dropped?.has(id));
      const confirmed = expected.length > 0 && expected.every(([, state]) => state === "arrived") &&
        !card.sequenceHandle?.deviceId?.some(id => !arrivalAtStop.has(id) && !card.dropped?.has(id));
      if (!confirmed) return [{ ...card, status: "stopped", plcActive: false, arrivalAtStop }];
    }
    return [{ ...card, plcActive: false, status }];
  });
  return changed ? next : null;
};
