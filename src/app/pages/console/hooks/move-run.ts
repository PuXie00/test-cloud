import type { VirtualAxisValues } from "@/app/project/project-document-types";
import { rotaryTravel, shortestTurn, TURN_DEGREES, type RotaryApproach, type RotaryAxisId } from "@/app/project/rotary-travel";
import type { ControlledObjectSnapshot } from "../components/monitor-grid/monitor-data";
import {
  goAxisMoves,
  goAxisTravel,
  goSecondsLeft,
  type GoAxisMove,
  type GoObjectInfo,
  type GoObjectPlan,
} from "./go-motion";
import { ARRIVAL_TOLERANCE, goEntryProgress, isArrived, isOfflineSnapshot, positionsToAxisValues } from "./go-ready";

/** 本台下发的目标位置运动：GO，或回原（各轴回 0，不是找参考点） */
export type MoveKind = "go" | "home";

/** moving 还在走，其余是结果 */
export type MovePhase = "moving" | "arrived" | "stopped" | "interrupted" | "fault" | "lost";

export type MoveRun = {
  objectId: string;
  kind: MoveKind;
  /** 下发时刻（Date.now()） */
  startedAt: number;
  target: VirtualAxisValues;
  axes: readonly GoAxisMove[];
  rotaryAxis: GoObjectInfo["rotaryAxis"];
  /**
   * 转过半圈的才有：读数只有 0–360°，路过目标时看着像到位，要按每帧的变化累计。
   * travel、done 是要转和已转的角度（带正负），last 是上一帧读数
   */
  turn?: { axis: RotaryAxisId; travel: number; done: number; last: number };
  /** 按计划要多久；有轴没配速度时算不出 */
  plannedMs: number | null;
  phase: MovePhase;
  endedAt?: number;
  /** 结束时走了多少（0～1） */
  endRatio?: number;
};

/** 超过预计这么久还没到位算超时，和通道过渡一致 */
export const MOVE_OVERDUE_MS = 5000;
/** 到位的结果显示这么久后收起；没到位的留到下一次操作 */
export const MOVE_ARRIVED_SHOWN_MS = 5000;

export const startMoveRun = (input: {
  objectId: string;
  kind: MoveKind;
  target: VirtualAxisValues;
  current: VirtualAxisValues;
  /** 转动轴这次怎么转 */
  approach?: RotaryApproach;
  info: GoObjectInfo | null;
  planned?: GoObjectPlan["axes"];
  now: number;
}): MoveRun => {
  const { objectId, kind, target, current, approach, info, planned, now } = input;
  const axes = goAxisMoves({ objectId, target, current, approach }, info, planned);
  const seconds = axes.map(({ travel, vad }) => (vad ? goSecondsLeft(travel, travel, vad) : null));
  const rotaryAxis = info?.rotaryAxis;
  const from = rotaryAxis && current[rotaryAxis];
  const to = rotaryAxis && target[rotaryAxis];
  const travel = from === undefined || to === undefined ? 0 : rotaryTravel(from, to, approach);
  return {
    objectId,
    kind,
    startedAt: now,
    target,
    axes,
    rotaryAxis,
    ...(rotaryAxis && Math.abs(travel) > TURN_DEGREES / 2
      ? { turn: { axis: rotaryAxis, travel, done: 0, last: from! } } : {}),
    plannedMs: seconds.includes(null) ? null : Math.max(0, ...(seconds as number[])) * 1000,
    phase: "moving",
  };
};

/** 已经转了多少：上一帧累计的加上到现在这个读数的短弧 */
const turnedTo = ({ done, last }: NonNullable<MoveRun["turn"]>, reading: number): number =>
  done + shortestTurn(last, reading);

/** 把新读数累计进去；读数没变返回原来的 */
export const trackTurn = (run: MoveRun, current: VirtualAxisValues): MoveRun => {
  const reading = run.turn && current[run.turn.axis];
  if (!run.turn || reading === undefined || reading === run.turn.last) return run;
  return { ...run, turn: { ...run.turn, done: turnedTo(run.turn, reading), last: reading } };
};

/** 还差多少度，没转够时读数在目标上也不算到位 */
const turnLeft = (turn: NonNullable<MoveRun["turn"]>, reading: number | undefined): number =>
  Math.abs(turn.travel - (reading === undefined ? turn.done : turnedTo(turn, reading)));

export const turnPending = (run: Pick<MoveRun, "turn">, current: VirtualAxisValues): boolean =>
  run.turn !== undefined && turnLeft(run.turn, current[run.turn.axis]) > TURN_DEGREES / 2;

/** 按实际位置算走了多少、还要多久。几根轴一起走时取走得最少的和剩得最久的，都到了才是 100% */
export const moveRunProgress = (
  run: Pick<MoveRun, "axes" | "rotaryAxis" | "turn">,
  current: VirtualAxisValues,
): { ratio: number; remainingMs: number | null } => {
  let ratio = 1;
  let remainingMs: number | null = 0;
  for (const { axis, to, travel, vad } of run.axes) {
    const have = current[axis];
    const left = run.turn?.axis === axis ? turnLeft(run.turn, have)
      : have === undefined ? travel : goAxisTravel(axis, have, to, run.rotaryAxis);
    if (left <= ARRIVAL_TOLERANCE[axis]) continue;
    ratio = Math.min(ratio, Math.max(0, 1 - left / travel));
    remainingMs = remainingMs === null || !vad ? null : Math.max(remainingMs, goSecondsLeft(travel, left, vad) * 1000);
  }
  return { ratio, remainingMs };
};

export type MoveRunStep =
  | { done: true; phase: Exclude<MovePhase, "moving" | "interrupted">; ratio: number }
  | { done: false; arrivedSince?: number; recheckAt?: number };

/** 走完没有、什么结果。判断走完和 GO 目标的收起用同一套规则（goEntryProgress） */
export const stepMoveRun = (
  run: MoveRun,
  snapshot: ControlledObjectSnapshot,
  now: number,
  arrivedSince: number | undefined,
): MoveRunStep => {
  if (isOfflineSnapshot(snapshot)) return { done: true, phase: "lost", ratio: 0 };
  const current = positionsToAxisValues(snapshot.positions);
  const pending = turnPending(run, current);
  const progress = goEntryProgress(
    { objectId: run.objectId, target: run.target, current: {}, dispatched: true, dispatchedAt: run.startedAt },
    snapshot,
    now,
    arrivedSince,
    pending,
  );
  if (!progress.done) return progress;
  const { ratio } = moveRunProgress(run, current);
  if (!pending && isArrived(current, run.target, ARRIVAL_TOLERANCE, run.rotaryAxis)) return { done: true, phase: "arrived", ratio: 1 };
  return { done: true, phase: snapshot.descriptor.status === "alarm" ? "fault" : "stopped", ratio };
};

export type MoveRunSummary = {
  kind: MoveKind;
  count: number;
  /** 还有在走的就是 moving，否则是最需要注意的那个结果 */
  phase: MovePhase;
  /** 没到位的台数（还在走的不算） */
  missed: number;
  ratio: number;
  elapsedMs: number;
  remainingMs: number | null;
  /** 比预计多用了多久，没超时为 null */
  overdueMs: number | null;
};

const OUTCOME_ORDER: readonly MovePhase[] = ["fault", "lost", "interrupted", "stopped", "arrived"];

/** 几台一起走时合成一条：以最后到位的为准 */
export const summarizeMoveRuns = (
  runs: readonly MoveRun[],
  positionsOf: (objectId: string) => VirtualAxisValues,
  now: number,
): MoveRunSummary | null => {
  const [first] = runs;
  if (!first) return null;
  const moving = runs.filter((run) => run.phase === "moving");
  const missed = runs.filter((run) => run.phase !== "moving" && run.phase !== "arrived").length;
  const kind: MoveKind = (moving[0] ?? first).kind;
  if (moving.length === 0) {
    const phase = OUTCOME_ORDER.find((item) => runs.some((run) => run.phase === item)) ?? "arrived";
    return {
      kind,
      count: runs.length,
      phase,
      missed,
      ratio: Math.min(...runs.map((run) => run.endRatio ?? (run.phase === "arrived" ? 1 : 0))),
      elapsedMs: Math.max(...runs.map((run) => (run.endedAt ?? run.startedAt) - run.startedAt)),
      remainingMs: null,
      overdueMs: null,
    };
  }
  const progress = moving.map((run) => ({ run, ...moveRunProgress(run, positionsOf(run.objectId)) }));
  const remaining = progress.map((item) => item.remainingMs);
  const late = moving.flatMap((run) =>
    run.plannedMs !== null && now - run.startedAt > run.plannedMs + MOVE_OVERDUE_MS
      ? [now - run.startedAt - run.plannedMs]
      : [],
  );
  return {
    kind,
    count: runs.length,
    phase: "moving",
    missed,
    ratio: Math.min(...progress.map((item) => item.ratio)),
    elapsedMs: now - Math.min(...moving.map((run) => run.startedAt)),
    remainingMs: remaining.includes(null) ? null : Math.max(...(remaining as number[])),
    overdueMs: late.length > 0 ? Math.max(...late) : null,
  };
};
