import { blocksChannelNavigation, canRerunExecCard } from "../../../hooks/exec-card-run-status";
import type { ExecCard } from "../../../hooks/use-exec-cards";
import type { FaderSlotState } from "../../../hooks/use-executor-slots";

export type ChannelDestination = -1 | 1 | { itemKey: string };

const isMoving = (task: ExecCard) =>
  task.status === "running" || task.status === "stopping" || task.plcActive === true;

/** 屏幕和实体共用四键。B 始终针对当前条目，D 针对这一路实际在动的任务。 */
export function channelControls(
  slot: FaderSlotState, task: ExecCard | undefined, tasks: readonly ExecCard[], canRun: boolean,
) {
  const movingTask = task && isMoving(task) ? task : tasks.find(isMoving);
  const isRunning = !!movingTask || (!task && slot.phase === "running");
  const isReady = slot.phase === "ready";
  const resume = (task?.status === "stopped" || task?.status === "paused") &&
    !isRunning && !isReady && !task.emergencyStopped;
  const action = isRunning || isReady ? "go" : resume ? "continue" : "prepare";
  const otherTaskBlocks = tasks.some(card => card !== task && blocksChannelNavigation(card));
  const idle = !!slot.sequence && canRun && !slot.isBusy && !isRunning && !otherTaskBlocks;
  const browse = idle && (!task || !blocksChannelNavigation(task));
  const buttons = {
    A: browse && slot.queuePosition > 0,
    C: browse && slot.queuePosition + 1 < slot.queueLength,
    B: idle && tasks.length <= 1 && !task?.emergencyStopped && task?.status !== "error" &&
      (!resume || canRerunExecCard(task)),
    D: !!movingTask && !movingTask.emergencyStopped &&
      (movingTask.status === "running" || movingTask.status === "paused"),
  };
  return { buttons, action, movingTask, isRunning, otherTaskBlocks, canBrowse: browse };
}
