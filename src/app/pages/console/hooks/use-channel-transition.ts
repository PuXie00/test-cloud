import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { isCppAckOk } from "@shared/csocket/ack";
import { panel } from "@/app/panel/panel-events";
import { useProject } from "@/app/project/use-project";
import { isIdleModelStatus } from "../components/monitor-grid/monitor-status";
import { executionGeneration, onAllStop } from "./all-stop-generation";
import { buildChannelMove, channelMoveArrived } from "./channel-transition-motion";
import { GO_START_GRACE_MS } from "./go-ready";
import { useControlledObjects } from "./use-controlled-objects";
import type { FaderSlotState } from "./use-executor-slots";
import type { ReferenceMotion } from "./sequence-execution";

type RunRequest = {
  from: FaderSlotState;
  to: FaderSlotState;
  previous: { reverse?: boolean; referenceMotion?: ReferenceMotion };
  referenceMotion?: ReferenceMotion;
  confirmReplan: () => Promise<boolean>;
  beforeMove: () => Promise<boolean>;
  isCurrent: () => boolean;
};

type ActiveTransition = {
  itemKey: string;
  toItemKey: string;
  phase: "moving" | "stopping";
};

type Pending = {
  controller: AbortController;
  sent: { deviceId: number }[];
  sentAt: number;
  stopping?: Promise<void>;
};

const halt = (job: Pending) => {
  if (!job.sent.length || job.stopping) return;
  job.stopping = (async () => {
    try {
      const ack = await window.csocketApi?.stopModel(job.sent);
      if (!isCppAckOk(ack)) toast.error("通道过渡停止未确认，请检查设备状态");
    } catch {
      toast.error("通道过渡停止失败，请检查设备状态");
    }
  })().finally(() => { job.stopping = undefined; });
};

/** 过渡单独下发目标位置，绝不启动正片。只有目标到位后才允许调用方准备下一条。 */
export const useChannelTransition = ({ physicalSession }: { physicalSession: symbol | null }) => {
  const { currentProject } = useProject();
  const { snapshots } = useControlledObjects();
  const latest = useRef({ currentProject, physicalSession, snapshots });
  latest.current = { currentProject, physicalSession, snapshots };
  const pending = useRef<Pending | null>(null);
  const [active, setActive] = useState<ActiveTransition | null>(null);
  const stop = useCallback(() => {
    const job = pending.current;
    if (!job) return;
    setActive((state) => state && { ...state, phase: "stopping" });
    job.controller.abort();
    halt(job);
  }, []);

  useLayoutEffect(() => {
    const unsubscribe = onAllStop(() => pending.current?.controller.abort());
    return () => {
      unsubscribe();
      const job = pending.current;
      if (!job) return;
      job.controller.abort();
      halt(job);
      pending.current = null;
    };
  }, []);

  const run = useCallback(async (request: RunRequest): Promise<boolean> => {
    const { from, to, previous, isCurrent } = request;
    const generation = executionGeneration();
    const { currentProject: project, physicalSession: session } = latest.current;
    const document = project?.document;
    if (pending.current || !document || generation === null || !isCurrent()) return false;
    const source = document.motion.actionSequences.find((item) => item.id === from.sequence?.id);
    const target = document.motion.actionSequences.find((item) => item.id === to.sequence?.id);
    if (!source || !target || from.chapterId !== to.chapterId || from.index !== to.index ||
      !from.entryId || !to.entryId || from.entryId === to.entryId || to.queuePosition !== from.queuePosition + 1) {
      return false;
    }
    const job: Pending = { controller: new AbortController(), sent: [], sentAt: 0 };
    const { signal } = job.controller;
    const cancelled = new Promise<false>((resolve) => {
      signal.addEventListener("abort", () => resolve(false), { once: true });
    });
    const valid = () =>
      !signal.aborted && generation === executionGeneration() && isCurrent() &&
      latest.current.currentProject?.id === project.id &&
      latest.current.currentProject.document?.motion === document.motion &&
      latest.current.currentProject.document?.setup === document.setup &&
      (!panel.isHardwareEnabled() || (!!session && latest.current.physicalSession === session && !panel.getStatus().stopBlocked));
    if (!valid()) {
      toast.warning("通道过渡需要主控全部在线");
      return false;
    }
    pending.current = job;
    setActive({ itemKey: from.itemKey, toItemKey: to.itemKey, phase: "moving" });
    const config = from.nextTransition;
    const plan = () => buildChannelMove({
      document, from: previous.referenceMotion?.sequence ?? source, to: request.referenceMotion?.sequence ?? target,
      fromReverse: previous.reverse ?? from.runOptions.reverse, toReverse: to.runOptions.reverse,
      config: config && config.fromEntryId === from.entryId && config.toEntryId === to.entryId &&
        config.channelIndex === from.index ? config : undefined,
      snapshots: latest.current.snapshots,
    });
    let timer: ReturnType<typeof setInterval> | undefined;
    try {
      const initial = plan();
      if (initial.deviated && !await Promise.race([request.confirmReplan(), cancelled])) return false;
      if (!valid() || !await Promise.race([request.beforeMove(), cancelled]) || !valid()) return false;
      // 撤销旧准备需要等待设备应答，运动前再按最新实位核对。
      const move = plan();
      if (move.deviated && !initial.deviated) throw new Error("设备位置已变化，请重新确认过渡");
      if (!move.items.length) return channelMoveArrived(move.destinations, latest.current.snapshots);
      const api = window.csocketApi;
      if (!api?.moveTargetModel || !api.stopModel) throw new Error("目标运动未连接，无法执行通道过渡");
      job.sent = move.items.map(({ deviceId }) => ({ deviceId }));
      job.sentAt = Date.now();
      const deadline = job.sentAt + move.durationMs + 5000;
      const arrived = new Promise<boolean>((resolve, reject) => {
        let confirmed = false;
        const check = () => {
          if (signal.aborted) return;
          try {
            if (!valid()) throw new Error("通道或主控状态已变化，已中止过渡");
            if (channelMoveArrived(move.destinations, latest.current.snapshots) && confirmed) resolve(true);
            else if (Date.now() > deadline) throw new Error("通道过渡未在预计时间内到位，请检查设备状态");
          } catch (error) {
            reject(error);
          }
        };
        timer = setInterval(check, 100);
        api.moveTargetModel(move.items).then((ack) => {
          if (!isCppAckOk(ack)) return reject(new Error("通道过渡指令未确认"));
          confirmed = true;
          check();
        }, reject);
      });
      return await Promise.race([arrived, cancelled]) && valid();
    } catch (error) {
      if (!signal.aborted) {
        toast.error(error instanceof Error ? error.message : "通道过渡失败");
        if (job.sent.length) stop();
      }
      return false;
    } finally {
      clearInterval(timer);
      // 停止指令是减速停止。应答只说明指令已收到，保留占用及 D 键重试直到遥测证实已停。
      if (signal.aborted && job.sent.length) {
        while (pending.current === job && generation === executionGeneration() &&
            latest.current.currentProject?.id === project.id && latest.current.physicalSession === session) {
          const settled = Date.now() - job.sentAt >= GO_START_GRACE_MS && job.sent.every(({ deviceId }) => {
            const state = latest.current.snapshots.find((item) => item.descriptor.id === deviceId);
            return state?.live && isIdleModelStatus(state.modelStatus);
          });
          if (settled && !job.stopping) break;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      if (pending.current === job) {
        pending.current = null;
        setActive(null);
      }
    }
  }, [stop]);

  return { active, run, stop };
};
