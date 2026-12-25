import type { PanelLampState } from "@/app/panel/panel-lights";
import { hasFreshMotionReport, isExecCardInTransition } from "../../hooks/exec-card-run-status";
import type { FaderSlotState } from "../../hooks/use-executor-slots";
import type { ExecCard } from "../../hooks/use-exec-cards";
import type { channelControls } from "./executors/channel-controls";
import { FADER_MAX } from "./executors/vertical-fader-math";

export const CHANNEL_BUTTONS = ["A", "C", "B", "D"] as const;
type ChannelButton = typeof CHANNEL_BUTTONS[number];
export type ChannelControl = ChannelButton | "Fader";

type ChannelState = {
  slot: FaderSlotState;
  task?: ExecCard;
  controls: ReturnType<typeof channelControls>;
  prepareAllowed: boolean;
  motionAllowed: boolean;
  transitionAllowed?: boolean;
  mayStop: boolean;
};

export function channelFeedback(state: ChannelState, now: number, stopBlocked = false) {
  const { slot, task, controls, motionAllowed, mayStop } = state;
  const { buttons, action, movingTask, transitionNext, transitionPhase } = controls;
  const current = movingTask ?? task;
  const fault = current?.emergencyStopped || current?.status === "error";
  const fresh = !!movingTask && hasFreshMotionReport(movingTask, now);
  const running = fresh && movingTask.status === "running" && !fault;
  const launch = motionAllowed && !stopBlocked;
  const commands: Record<ChannelControl, boolean> = {
    A: buttons.A && !stopBlocked,
    C: buttons.C && !stopBlocked && (!transitionNext || (state.transitionAllowed ?? motionAllowed)),
    // 准备键与屏幕共用入口，按下后再提示未耦合、未静止等原因。GO 和继续仍须具备运动许可。
    B: buttons.B && !stopBlocked && (action === "prepare" ? state.prepareAllowed : motionAllowed),
    // 故障后 PLC 仍确认本路在动时保留停止重试。
    D: controls.endTask ? buttons.D && !stopBlocked : mayStop && (buttons.D || (!!fault && fresh)),
    // 单帧固定按目标上的速度走，实体推子不接管
    Fader: launch && !slot.isBusy && !slot.sequence?.singleFrame && (task
      ? running && movingTask === task && !isExecCardInTransition(task)
      : slot.phase === "ready" && !movingTask && slot.sequence?.trajectoryMode !== true),
  };
  // 独立执行键只能消费当前明确选中的准备结果，不能替代 B 的准备或继续。
  const go = commands.B && slot.phase === "ready" && action === "go";
  const lights: Record<ChannelButton, PanelLampState> = {
    A: commands.A ? "available" : "unavailable",
    C: commands.C ? (transitionNext ? "active" : "available") : "unavailable",
    B: "unavailable",
    D: transitionPhase === "stopping" || movingTask?.status === "stopping" ? "pending" : commands.D ? "available" : "unavailable",
  };
  if (transitionPhase) lights.C = transitionPhase === "stopping" ? "pending" : "running";
  if (fault) lights.B = "warning";
  else if (running) lights.B = "running";
  else if (slot.isBusy || (movingTask?.status === "running" && !movingTask.run)) lights.B = "pending";
  else if (commands.B) lights.B = action === "prepare" ? "available" : "active";
  return { commands, lights, go };
}

export type PickupState = { binding: string; last: number; applied: number | null };

/** 首帧只记位置。实体推子靠近或连续跨过屏幕位置时才接管。 */
export function pickupFader(
  memory: Map<string, PickupState>, control: string, binding: string, raw: number, target: number,
): number | null {
  if (!Number.isInteger(raw) || raw < 0 || raw > 255) return null;
  const value = Math.round(raw * FADER_MAX / 255);
  let state = memory.get(control);
  if (!state || state.binding !== binding || (state.applied !== null && Math.abs(state.applied - target) > 1)) {
    state = { binding, last: value, applied: null };
    memory.set(control, state);
    return null;
  }
  const crossed = (state.last - target) * (value - target) <= 0 && Math.abs(value - state.last) <= 24;
  const changed = state.last !== value;
  state.last = value;
  if (!changed || (state.applied === null && Math.abs(value - target) > 2 && !crossed)) return null;
  state.applied = value;
  return value;
}
