import { blocksChannelNavigation, canRerunExecCard } from "../../../hooks/exec-card-run-status";
import type { useChannelTransition } from "../../../hooks/use-channel-transition";
import type { ExecCard, FaderCompletion } from "../../../hooks/use-exec-cards";
import type { FaderSlotState } from "../../../hooks/use-executor-slots";

export type ChannelDestination = -1 | 1 | { itemKey: string };
export type ChannelTransfer = Pick<ReturnType<typeof useChannelTransition>, "active" | "stop"> & {
  pending: boolean;
  completedByItem?: ReadonlyMap<string, FaderCompletion>;
};

/** 完成记录只参与 C 键过渡，不占用模型、动作或推子槽。 */
export const transitionSource = (slot: FaderSlotState, completedByItem?: ReadonlyMap<string, FaderCompletion>) => {
  const completion = completedByItem?.get(slot.itemKey);
  return slot.nextSequence && slot.phase === "idle" && completion?.sequenceId === slot.sequence?.id
    ? completion : undefined;
};

const isMoving = (task: ExecCard) =>
  task.status === "running" || task.status === "stopping" || task.plcActive === true;

/** 屏幕和实体共用四键。D 优先停止过渡或运动，停稳后才可结束当前任务。 */
export function channelControls(
  slot: FaderSlotState, task: ExecCard | undefined, tasks: readonly ExecCard[], canRun: boolean,
  transfer?: ChannelTransfer,
) {
  const transitionNext = !tasks.length && !!transitionSource(slot, transfer?.completedByItem);
  const transitionPhase = transfer?.active && transfer.active.itemKey === slot.itemKey ? transfer.active.phase : undefined;
  const movingTask = task && isMoving(task) ? task : tasks.find(isMoving);
  const isRunning = !!movingTask || (!task && slot.phase === "running");
  const isReady = slot.phase === "ready";
  const halted = (task?.status === "stopped" || task?.status === "paused") &&
    !isRunning && !isReady && !task.emergencyStopped;
  // 单帧停下后没有继续，B 键重新准备、从头计时
  const resume = halted && !task.singleFrame;
  const endTask = halted && task.status === "stopped" && !transitionPhase;
  const action = isRunning || isReady ? "go" : resume ? "continue" : "prepare";
  const otherTaskBlocks = tasks.some(card => card !== task && blocksChannelNavigation(card));
  const idle = !!slot.sequence && canRun && !slot.isBusy && !transitionPhase && !isRunning && !otherTaskBlocks;
  const browse = idle && (!task || !blocksChannelNavigation(task));
  const buttons = {
    A: browse && slot.queuePosition > 0,
    C: browse && !endTask && slot.queuePosition + 1 < slot.queueLength && !(transitionNext && transfer?.pending),
    B: idle && tasks.length <= 1 && !task?.emergencyStopped && task?.status !== "error" &&
      (!resume || canRerunExecCard(task)),
    D: (endTask && idle && tasks.length === 1) || !!transitionPhase || (!!movingTask && !movingTask.emergencyStopped &&
      (movingTask.status === "running" || movingTask.status === "paused")),
  };
  return { buttons, action, movingTask, endTask, isRunning, otherTaskBlocks, canBrowse: browse, transitionNext, transitionPhase };
}
