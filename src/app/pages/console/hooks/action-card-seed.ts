import { useCallback, useRef } from "react";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import { isSequenceLooping } from "@/app/project/action-sequence/sequence-loop";
import { sequenceObjectIds } from "@/app/project/action-sequence/sequence-object-ids";
import { hasStaggeredRefs } from "@/app/project/action-sequence/single-frame-references";
import { isSingleFrame } from "@/app/project/action-sequence/single-frame-shape";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import type { ProjectDocument } from "@/app/project/project-document-types";
import { useProject } from "@/app/project/use-project";
import { fallbackActionCardSeed, type ActionCardSeed } from "./exec-card-run-status";
import { useExecutorSlots, type FaderSlotState } from "./use-executor-slots";

/** 序列单次时长（ms）；序列无法解析时为 undefined */
export const sequenceTotalMs = (sequence: ActionSequenceConfig | undefined): number | undefined => {
  if (!sequence || hasStaggeredRefs(sequence)) return undefined;
  try {
    return resolveActionSequence(sequence).totalMs;
  } catch {
    return undefined;
  }
};

/**
 * PLC 上报里没有的信息从序列和执行槽取：名称、时长、强制轨迹来自序列（actionId 即序列 id），
 * 来源、速度比例、运行方向来自挂着这条序列的执行槽。
 */
export const buildActionCardSeed = (
  actionId: number,
  document: ProjectDocument | undefined,
  faderSlots: readonly FaderSlotState[],
): ActionCardSeed => {
  const sequence = document?.motion.actionSequences.find((entry) => entry.id === actionId);
  if (!sequence) return fallbackActionCardSeed(actionId);
  const candidates = faderSlots.filter((entry) => entry.sequence?.id === actionId);
  const active = candidates.filter((entry) => entry.phase === "ready" || entry.phase === "running");
  const slot = active.length === 1 ? active[0] : candidates.length === 1 ? candidates[0] : undefined;
  const singleFrame = isSingleFrame(sequence);
  // 单帧和错峰引用都依赖准备时的起点。重启或无法识别槽位时不能拿末次出发时刻充当总时长。
  const totalMs = singleFrame ? slot?.schedule?.totalMs
    : slot?.referenceMotion?.totalMs ?? sequenceTotalMs(sequence);
  return {
    name: sequence.name,
    source: slot
      ? { kind: "fader", slotIndex: slot.index, itemKey: slot.itemKey }
      : { kind: "external" },
    speedPercent: singleFrame ? 100 : slot?.speedPercent ?? 100,
    ...(slot?.maxSpeedPercent != null ? { maxSpeedPercent: slot.maxSpeedPercent } : {}),
    sequenceId: sequence.id,
    sequenceHandle: {
      actionId,
      deviceId: [...sequenceObjectIds(sequence)].sort((left, right) => left - right),
      loopCount: isSequenceLooping(sequence) ? 0 : 1,
    },
    trajectoryMode: sequence.trajectoryMode,
    ...(totalMs !== undefined ? { totalMs } : {}),
    ...(slot?.referenceMotion ? { referenceMotion: slot.referenceMotion } : {}),
    ...(slot ? { reverse: slot.runOptions.reverse && !singleFrame } : {}),
    ...(singleFrame ? {
      singleFrame,
      ...(slot ? { safeGroup: slot.runOptions.safeGroup } : {}),
      ...(slot?.schedule ? { departures: slot.schedule.departures } : {}),
    } : {}),
  };
};

export const useActionCardSeed = (): ((actionId: number) => ActionCardSeed) => {
  const { currentProject } = useProject();
  const { faderSlots } = useExecutorSlots();
  const documentRef = useRef(currentProject?.document);
  documentRef.current = currentProject?.document;
  const faderSlotsRef = useRef(faderSlots);
  faderSlotsRef.current = faderSlots;
  return useCallback(
    (actionId) => buildActionCardSeed(actionId, documentRef.current, faderSlotsRef.current),
    [],
  );
};
