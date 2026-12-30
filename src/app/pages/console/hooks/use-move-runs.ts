import { useCallback, useEffect, useRef, useState } from "react";
import { isCppAckOk } from "@shared/csocket/ack";
import type { ControlledObjectSnapshot } from "../components/monitor-grid/monitor-data";
import { isMovingModelStatus } from "../components/monitor-grid/monitor-status";
import { executionGeneration, onAllStop } from "./all-stop-generation";
import { GO_START_GRACE_MS, isOfflineSnapshot, positionsToAxisValues } from "./go-ready";
import { JOG_READY, type JogClearance } from "./jog-clearance";
import { cancelWaitingJog, forgetJogCoast } from "./jog-start-throttle";
import { buildStopItems } from "./manual-commands";
import { MOVE_ARRIVED_SHOWN_MS, moveRunProgress, stepMoveRun, trackTurn, type MoveKind, type MoveRun } from "./move-run";

type Lookup = (id: number) => ControlledObjectSnapshot | undefined;
type Takeover = { kind: MoveKind; startedAt: number; stop: "sent" | "acked" | "failed" };

const MOVE_LABEL: Record<MoveKind, string> = { go: "GO", home: "回原" };

/**
 * 本台下发的 GO 和回原：按遥测跟踪到有结果为止，并让点动能安全接管。
 * 每个物体只留最近一次，再次下发、设新目标或清除时换掉。
 */
export const useMoveRuns = (snapshots: readonly ControlledObjectSnapshot[], getById: Lookup) => {
  const [runs, setRuns] = useState<readonly MoveRun[]>([]);
  const runsRef = useRef(runs);
  const lookupRef = useRef(getById);
  lookupRef.current = getById;
  const arrivedSince = useRef(new Map<string, { startedAt: number; since: number }>());
  const takeovers = useRef(new Map<string, Takeover>());
  const [recheck, setRecheck] = useState(0);

  const update = useCallback((change: (current: readonly MoveRun[]) => readonly MoveRun[]) => {
    const next = change(runsRef.current);
    if (next === runsRef.current) return;
    runsRef.current = next;
    setRuns(next);
  }, []);

  const finish = useCallback((run: MoveRun, phase: MoveRun["phase"], now: number, endRatio?: number): MoveRun => ({
    ...run,
    phase,
    endedAt: now,
    endRatio: endRatio ??
      moveRunProgress(run, positionsToAxisValues(lookupRef.current(Number(run.objectId))?.positions ?? null)).ratio,
  }), []);

  /** 发指令之前登记：应答还没回来时按点动，也要先停下它 */
  const begin = useCallback((started: readonly MoveRun[]) => {
    const ids = new Set(started.map((run) => run.objectId));
    for (const id of ids) takeovers.current.delete(id);
    forgetJogCoast("model", [...ids].map(Number));
    update((current) => [...current.filter((run) => !ids.has(run.objectId)), ...started]);
  }, [update]);

  /** 指令没被接受，不算走过 */
  const withdraw = useCallback((started: readonly MoveRun[]) => {
    update((current) => current.filter((run) => !started.some((item) =>
      item.objectId === run.objectId && item.startedAt === run.startedAt)));
  }, [update]);

  /** 收起已有结果；还在走的不动，停止还没应答的也不动：没停下时要接着跟踪 */
  const dismiss = useCallback((objectIds?: readonly string[]) => {
    update((current) => {
      const next = current.filter((run) => run.phase === "moving" || takeovers.current.get(run.objectId)?.stop === "sent" ||
        (objectIds !== undefined && !objectIds.includes(run.objectId)));
      return next.length === current.length ? current : next;
    });
  }, [update]);

  useEffect(() => onAllStop(() => {
    cancelWaitingJog();
    const now = Date.now();
    update((current) => current.some((run) => run.phase === "moving")
      ? current.map((run) => (run.phase === "moving" ? finish(run, "stopped", now) : run))
      : current);
  }), [update, finish]);

  // 主进程只在数值变化时转发遥测，物体停下后就没有帧了，到了该再判断的时刻补一次
  useEffect(() => {
    const now = Date.now();
    let recheckAt = Number.POSITIVE_INFINITY;
    const since = new Map<string, { startedAt: number; since: number }>();
    let changed = false;
    const next = runsRef.current.flatMap((current) => {
      const snapshot = getById(Number(current.objectId));
      const run = snapshot && !isOfflineSnapshot(snapshot) && current.phase === "moving"
        ? trackTurn(current, positionsToAxisValues(snapshot.positions)) : current;
      if (run !== current) changed = true;
      if (!snapshot) {
        // 物体删了或换了工程
        changed = true;
        return [];
      }
      if (run.phase === "arrived") {
        const until = (run.endedAt ?? now) + MOVE_ARRIVED_SHOWN_MS;
        if (now >= until) {
          changed = true;
          return [];
        }
        recheckAt = Math.min(recheckAt, until);
      }
      if (run.phase !== "moving") return [run];
      const known = arrivedSince.current.get(run.objectId);
      const step = stepMoveRun(run, snapshot, now, known?.startedAt === run.startedAt ? known.since : undefined);
      if (step.done) {
        changed = true;
        return [finish(run, step.phase, now, step.phase === "lost" ? undefined : step.ratio)];
      }
      if (step.arrivedSince !== undefined) since.set(run.objectId, { startedAt: run.startedAt, since: step.arrivedSince });
      if (step.recheckAt !== undefined) recheckAt = Math.min(recheckAt, step.recheckAt);
      return [run];
    });
    arrivedSince.current = since;
    if (changed) {
      update(() => next);
      return;
    }
    if (!Number.isFinite(recheckAt)) return;
    const timer = setTimeout(() => setRecheck((value) => value + 1), Math.max(0, recheckAt - now));
    return () => clearTimeout(timer);
  }, [runs, snapshots, getById, recheck, update, finish]);

  /**
   * 点动前调用。所选物体正在 GO 或回原时先发停止，应答成功并确认停稳后才放行，
   * 两条运动指令不会同时生效。一次按住期间可以反复调用，停止只发一次；停止失败后重按会再发。
   */
  const clearForJog = useCallback((ids: readonly number[]): JogClearance => {
    if (executionGeneration() === null) return { state: "blocked", notice: "正在总停止，结束后再操作" };
    const keys = new Set(ids.map(String));
    const failed = [...keys].filter((key) => takeovers.current.get(key)?.stop === "failed");
    if (failed.length > 0) {
      const { kind } = takeovers.current.get(failed[0]!)!;
      for (const key of failed) takeovers.current.delete(key);
      return { state: "blocked", notice: `${MOVE_LABEL[kind]}没有停下，请按「停止」或松开后重试` };
    }
    // 断过线的运动结果未知，连上后还报在动，就当它还在走
    const moving = runsRef.current.filter((run) => keys.has(run.objectId) && (run.phase === "moving" ||
      (run.phase === "lost" && isMovingModelStatus(lookupRef.current(Number(run.objectId))?.modelStatus))));
    if (moving.length > 0) {
      const now = Date.now();
      for (const { objectId, kind, startedAt } of moving) {
        takeovers.current.set(objectId, { kind, startedAt, stop: "sent" });
      }
      update((current) => current.map((run) => (moving.includes(run) ? finish(run, "interrupted", now) : run)));
      const settle = (ok: boolean) => {
        for (const { objectId, startedAt } of moving) {
          const takeover = takeovers.current.get(objectId);
          if (takeover?.startedAt === startedAt) takeover.stop = ok ? "acked" : "failed";
        }
        // 没停下来就还在走，继续跟踪原来的运动
        if (!ok) {
          update((current) => current.map((run) =>
            moving.find((item) => item.objectId === run.objectId && item.startedAt === run.startedAt) ?? run));
        }
      };
      const stop = window.csocketApi?.stopModel;
      if (!stop) settle(false);
      else void stop(buildStopItems(moving.map((run) => Number(run.objectId))))
        .then((result) => settle(isCppAckOk(result)), () => settle(false));
    }
    let waiting: Takeover | undefined;
    for (const key of keys) {
      const takeover = takeovers.current.get(key);
      if (!takeover) continue;
      // 刚下发就接管时，遥测报的静止可能是起步前的，过了起步时间才算数。停成报警也不再等，由后面的检查说明
      const settled = Date.now() - takeover.startedAt >= GO_START_GRACE_MS &&
        !isMovingModelStatus(lookupRef.current(Number(key))?.modelStatus);
      if (settled && takeover.stop === "acked") takeovers.current.delete(key);
      else waiting = takeover;
    }
    if (waiting) return { state: "wait", notice: `正在停止${MOVE_LABEL[waiting.kind]}，停稳后点动` };
    return JOG_READY;
  }, [update, finish]);

  /** 正在为点动让路，还没确认停稳 */
  const isYielding = useCallback((id: number) => takeovers.current.has(String(id)), []);

  return { runs, begin, withdraw, dismiss, clearForJog, isYielding };
};
