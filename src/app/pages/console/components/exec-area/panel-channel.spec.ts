import { describe, expect, it } from "vitest";
import { panelLampColor } from "@/app/panel/panel-lights";
import { channelFeedback, pickupFader } from "./panel-channel";
import { channelControls } from "./executors/channel-controls";
import type { FaderSlotState } from "../../hooks/use-executor-slots";
import type { ExecCard } from "../../hooks/use-exec-cards";

const motion = { status: "running", plcActive: true, run: { state: 4, reportedAt: 250 } } as ExecCard;
function row(patch: Partial<FaderSlotState> = {}, task?: ExecCard, canRun = true) {
  const slot = { sequence: { id: 1 }, phase: "idle", isBusy: false, queuePosition: 0, queueLength: 3,
    ...patch } as FaderSlotState;
  return { slot, task, controls: channelControls(slot, task, task ? [task] : [], canRun), prepareAllowed: true, motionAllowed: canRun, mayStop: true };
}

describe("physical channel feedback", () => {
  it("有动作时即使尚未获准运动也可以按 B 请求准备，保留总停、权限和动作有效性限制", () => {
    const idle = { ...row(), motionAllowed: false };
    const feedback = channelFeedback(idle, 500);
    expect(feedback.lights.B).toBe("available");
    expect(feedback.commands).toMatchObject({ B: true, Fader: false });
    expect(feedback.go).toBe(false);
    expect(channelFeedback(idle, 500, true).commands.B).toBe(false);
    expect(channelFeedback({ ...idle, prepareAllowed: false }, 500).commands.B).toBe(false);
    expect(channelFeedback(row({}, undefined, false), 500).commands.B).toBe(false);
    const resume = row({ phase: "running" }, { ...motion, status: "stopped", plcActive: false });
    expect(channelFeedback({ ...resume, motionAllowed: false }, 500).commands.B).toBe(false);
  });
  it("A/C follow previous and next, B prepares then runs, independent GO needs ready", () => {
    const first = channelFeedback(row(), 500);
    expect(first.commands).toEqual({ A: false, C: true, B: true, D: false, Fader: false });
    expect(first.go).toBe(false);
    expect(first.lights).toEqual({ A: "unavailable", C: "available", B: "available", D: "unavailable" });
    const ready = channelFeedback(row({ queuePosition: 1, phase: "ready" }), 500);
    expect(ready.commands).toEqual({ A: true, C: true, B: true, D: false, Fader: true });
    expect(ready.go).toBe(true);
    expect(ready.lights.B).toBe("active");
    const last = channelFeedback({ ...row({ queuePosition: 2, phase: "ready" }), motionAllowed: false }, 500);
    expect(last.commands).toEqual({ A: true, C: false, B: false, D: false, Fader: false });
    expect(last.go).toBe(false);
    expect(last.lights.B).toBe("unavailable");
    expect(channelFeedback(row({ sequence: null, queueLength: 0 }), 500).lights).toEqual({
      A: "unavailable", C: "unavailable", B: "unavailable", D: "unavailable",
    });
  });
  it("uses the same cyan pulse for preparation and stopping, without enabling another command", () => {
    const preparing = channelFeedback(row({ isBusy: true }), 500);
    const stopping = channelFeedback(row({}, { ...motion, status: "stopping" }), 500);
    expect(preparing.lights.B).toBe("pending");
    expect(stopping.lights.D).toBe("pending");
    for (const state of [preparing, stopping]) {
      expect(Object.values(state.commands).some(Boolean)).toBe(false);
      expect(Object.values(state.lights)).not.toContain("warning");
    }
    expect(panelLampColor("pending", 0)).not.toEqual(panelLampColor("pending", 1000));
    expect(panelLampColor("pending", 1000)).toEqual([76, 214, 251]);
  });
  it("B resumes stopped or paused tasks but prepares again after completion", () => {
    for (const status of ["paused", "stopped", "completed"] as const) {
      const state = row({ phase: "running" }, { ...motion, status, plcActive: false });
      expect(state.controls.action).toBe(status === "completed" ? "prepare" : "continue");
      const feedback = channelFeedback(state, 500);
      expect(feedback.go).toBe(false);
      expect(feedback.commands).toMatchObject({ B: true, C: status === "completed", D: status === "stopped" });
      expect(channelFeedback(state, 500, true).commands.D).toBe(false);
      expect(feedback.lights.B).toBe(status === "completed" ? "available" : "active");
    }
  });
  it("单帧待发和运行时实体推子都不接管，停下后 B 重新准备、D 结束，没有继续", () => {
    const single = { sequence: { id: 1, singleFrame: true } } as Partial<FaderSlotState>;
    const ready = channelFeedback(row({ ...single, phase: "ready" }), 500);
    expect([ready.go, ready.commands]).toEqual([true, expect.objectContaining({ B: true, Fader: false })]);
    const running = channelFeedback(row({ ...single, phase: "running" }, { ...motion, singleFrame: true }), 500);
    expect(running.commands).toMatchObject({ D: true, Fader: false });
    const stopped = row({ ...single, phase: "running" }, { ...motion, singleFrame: true, status: "stopped", plcActive: false });
    expect(stopped.controls.action).toBe("prepare");
    expect(channelFeedback(stopped, 500).commands).toMatchObject({ B: true, D: true, Fader: false });
  });
  it("回轨迹时 B 灯显示运行，允许停止，推子暂不可调速", () => {
    const task = { ...motion, run: { ...motion.run!, state: 2 } };
    const feedback = channelFeedback(row({ phase: "running" }, task), 500);
    expect(feedback.lights.B).toBe("running");
    expect(feedback.commands).toMatchObject({ D: true, Fader: false });
  });
  it("lights B green only for fresh confirmed motion and keeps D available during a stop interlock", () => {
    const running = row({ phase: "running" }, motion);
    const feedback = channelFeedback(running, 500);
    expect(feedback.lights.B).toBe("running");
    expect(feedback.commands).toEqual({ A: false, C: false, B: false, D: true, Fader: true });
    expect(channelFeedback(running, 500, true).commands).toEqual({ ...feedback.commands, Fader: false });
    expect(channelFeedback(row({}, { ...motion, plcActive: false }), 500).lights.B).not.toBe("running");
    expect(channelFeedback(running, 3200).lights.B).not.toBe("running");
    expect(channelFeedback(running, 3200).commands.Fader).toBe(false);
  });
  it("keeps a verified stop retry and reserves amber for a fault", () => {
    const state = row({}, { ...motion, status: "error", emergencyStopped: true }, false);
    const feedback = channelFeedback(state, 500);
    expect(feedback.commands).toEqual({ A: false, C: false, B: false, D: true, Fader: false });
    expect(feedback.lights.B).toBe("warning");
    expect(feedback.lights.D).toBe("available");
    expect(channelFeedback(state, 3200).commands.D).toBe(false);
    expect(channelFeedback({ ...state, mayStop: false }, 500).commands.D).toBe(false);
  });
  it("requires fresh pickup after changing cue, session or external setpoint", () => {
    const pickup = new Map();
    expect(pickupFader(pickup, "Fader1", "s1-cue1", 0, 100)).toBeNull();
    expect(pickupFader(pickup, "Fader1", "s1-cue1", 110, 100)).toBeNull();
    expect(pickupFader(pickup, "Fader1", "s1-cue1", 134, 100)).toBe(105);
    expect(pickupFader(pickup, "Fader1", "s1-cue1", 153, 105)).toBe(120);
    expect(pickupFader(pickup, "Fader1", "s1-cue1", 180, 50)).toBeNull();
    expect(pickupFader(pickup, "Fader1", "s2-cue2", 5, 100)).toBeNull();
  });
});
