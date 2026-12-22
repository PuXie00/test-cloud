import { ACTION_RUN_STATE, blocksChannelNavigation, canRerunExecCard } from "../../../hooks/exec-card-run-status";
import type { useChannelTransition } from "../../../hooks/use-channel-transition";
import type { ExecCard } from "../../../hooks/use-exec-cards";
import type { FaderSlotState } from "../../../hooks/use-executor-slots";

export type ChannelDestination = -1 | 1 | { itemKey: string };
export type ChannelTransfer = Pick<ReturnType<typeof useChannelTransition>, "active" | "stop"> & { pending: boolean };

/** 静默只表示 PLC 不再上报。只有本条最后一轮正常结束才让 C 发起过渡，实位由过渡执行时再校验。 */
export const canTransitionToNext = (slot: FaderSlotState, task: ExecCard | undefined): task is ExecCard =>
  !!slot.sequence && !!slot.nextSequence && task?.status === "completed" &&
  task.source.kind === "fader" && task.source.itemKey === slot.itemKey &&
  task.sequenceId === slot.sequence.id && task.sequenceHandle?.actionId === slot.sequence.id &&
  !blocksChannelNavigation(task) && !task.dismissWhenSettled && task.stopRequestedAt === undefined &&
  task.run?.state === ACTION_RUN_STATE.running && task.run.loopCountSet > 0 &&
  task.run.loopCount === task.run.loopCountSet;

const isMoving = (task: ExecCard) =>
  task.status === "running" || task.status === "stopping" || task.plcActive === true;

/** 屏幕和实体共用四键。D 优先停止过渡或运动，停稳后才可结束当前任务。 */
export function channelControls(
  slot: FaderSlotState, task: ExecCard | undefined, tasks: readonly ExecCard[], canRun: boolean,
  transfer?: ChannelTransfer,
) {
  const transitionNext = tasks.length === 1 && canTransitionToNext(slot, task);
  const transitionPhase = transfer?.active && transfer.active.itemKey === slot.itemKey ? transfer.active.phase : undefined;
  const movingTask = task && isMoving(task) ? task : tasks.find(isMoving);
  const isRunning = !!movingTask || (!task && slot.phase === "running");
  const isReady = slot.phase === "ready";
  const resume = (task?.status === "stopped" || task?.status === "paused") &&
    !isRunning && !isReady && !task.emergencyStopped;
  const endTask = resume && task.status === "stopped" && !transitionPhase;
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
