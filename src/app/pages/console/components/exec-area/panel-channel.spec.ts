import { describe, expect, it } from "vitest";
import { channelFeedback, pickupFader } from "./panel-channel";
import type { ExecCard } from "../../hooks/use-exec-cards";

const base = { hasSequence: true, allowed: true, mayStop: true, phase: "idle" as const, busy: false, task: undefined };
const motion = { status: "running", plcActive: true, run: { state: 3, reportedAt: 250 } } as ExecCard;

describe("physical channel feedback", () => {
  it("only enables B after preparation, even when A is repeated", () => {
    expect(channelFeedback(base, 500).commands).toMatchObject({ A: true, B: false, C: false, D: false });
    const ready = channelFeedback({ ...base, phase: "ready" }, 500);
    expect(ready.commands).toMatchObject({ A: false, B: true, C: true, D: false });
    expect(ready.commands.Fader).toBe(true);
    expect(ready.lights).toEqual({ A: [76, 214, 251], B: [205, 245, 255], C: [13, 42, 53], D: [0, 0, 0] });
    expect(channelFeedback({ ...base, phase: "ready", allowed: false }, 500).commands.B).toBe(false);
  });
  it("lights B green only for fresh confirmed motion", () => {
    const running = { ...base, phase: "running" as const, task: motion };
    expect(channelFeedback(running, 500).lights.B).toEqual([74, 222, 128]);
    for (const state of [
      { ...running, task: { ...motion, plcActive: false } },
      { ...running, task: { ...motion, status: "stopping" as const } },
    ]) expect(channelFeedback(state, 500).lights.B).not.toEqual([74, 222, 128]);
    expect(channelFeedback(running, 3200).lights.B).not.toEqual([74, 222, 128]);
  });
  it("keeps the stop retry and shows amber on B when a faulted task still reports motion", () => {
    const state = { ...base, phase: "running" as const, allowed: false,
      task: { ...motion, status: "error" as const, emergencyStopped: true } };
    const row = channelFeedback(state, 500);
    expect(row.commands).toEqual({ A: false, C: false, B: false, D: true, Fader: false });
    expect(row.lights.B).toEqual([255, 183, 125]);
    expect(row.lights.D).toEqual([205, 245, 255]);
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
