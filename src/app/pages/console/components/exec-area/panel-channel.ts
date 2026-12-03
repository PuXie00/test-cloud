import type { PanelLamp } from "@shared/panel/types";
import { hasFreshMotionReport, isExecCardInTransition } from "../../hooks/exec-card-run-status";
import type { FaderSlotPhase } from "../../hooks/use-executor-slots";
import type { ExecCard } from "../../hooks/use-exec-cards";
import { FADER_MAX } from "./executors/vertical-fader-math";

export const CHANNEL_CONTROLS = ["A", "C", "B", "D", "Fader"] as const;
export type ChannelControl = typeof CHANNEL_CONTROLS[number];
type Rgb = PanelLamp["rgb"];
const off: Rgb = [0, 0, 0];
const dim: Rgb = [13, 42, 53];
const cyan: Rgb = [76, 214, 251];
const white: Rgb = [205, 245, 255];
const green: Rgb = [74, 222, 128];
const amber: Rgb = [255, 183, 125];

type ChannelState = {
  hasSequence: boolean;
  allowed: boolean;
  mayStop: boolean;
  blocked?: boolean;
  phase: FaderSlotPhase;
  busy: boolean;
  task?: ExecCard;
  forced?: boolean;
};

export function channelFeedback(state: ChannelState, now: number) {
  const commands: Record<ChannelControl, boolean> = { A: false, C: false, B: false, D: false, Fader: false };
  const lights: Record<ChannelControl, Rgb> = { A: off, C: off, B: off, D: off, Fader: off };
  const { task, phase, busy } = state;
  if (!state.hasSequence) return { commands, lights };
  if (task && (task.emergencyStopped || task.status === "error")) {
    if (state.mayStop && hasFreshMotionReport(task, now)) {
      commands.D = true;
      lights.D = white;
      lights.Fader = amber;
    }
    return { commands, lights };
  }
  if (state.mayStop && (task?.status === "running" || task?.status === "paused")) {
    commands.D = true;
    lights.D = white;
  }
  if (!state.allowed) return { commands, lights };
  if (task) {
    const fresh = hasFreshMotionReport(task, now);
    if (task.status === "stopping" || task.status === "paused") {
      lights.Fader = amber;
    } else if (fresh && task.status === "running") {
      lights.B = lights.Fader = green;
      commands.Fader = !state.blocked && !isExecCardInTransition(task);
    } else if (task.status === "running" && !task.run) {
      lights.B = dim;
    }
  } else if (state.blocked) {
    commands.C = phase === "ready" && !busy;
    if (commands.C) lights.C = dim;
  } else if (busy) {
    if (phase === "ready") lights.B = amber;
    else {
      const intensity = 0.28 + 0.36 * (1 - Math.cos(now * Math.PI / 1000));
      lights.A = cyan.map((value) => Math.round(value * intensity)) as Rgb;
    }
  } else if (phase === "idle") {
    commands.A = true;
    lights.A = dim;
  } else if (phase === "ready") {
    commands.B = commands.C = true;
    commands.Fader = !state.forced;
    lights.A = lights.Fader = cyan;
    lights.B = white;
    lights.C = dim;
  }
  return { commands, lights };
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
