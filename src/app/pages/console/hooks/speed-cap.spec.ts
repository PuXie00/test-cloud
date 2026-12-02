import { describe, expect, it } from "vitest";
import { faderToSpeedPercent, speedPercentToFader, speedTopPercent } from "./speed-cap";

describe("faderToSpeedPercent", () => {
  it("keeps the lower half 1:1 and stretches the upper half to the speed range", () => {
    expect([0, 50, 100].map((position) => faderToSpeedPercent(position, 150))).toEqual([0, 50, 100]);
    expect([125, 150, 200].map((position) => faderToSpeedPercent(position, 150))).toEqual([113, 125, 150]);
  });

  it("stops at a configured ceiling of 200%", () => {
    expect(faderToSpeedPercent(150, 380, 200)).toBe(150);
    expect(faderToSpeedPercent(200, 380, 200)).toBe(200);
    expect(faderToSpeedPercent(200, null, 200)).toBe(200);
    expect(speedTopPercent(380, 200)).toBe(200);
  });

  it("maps a task's speed back onto the same physical fader scale", () => {
    expect(speedPercentToFader(50, 140)).toBe(50);
    expect(speedPercentToFader(120, 140)).toBe(150);
    expect(speedPercentToFader(250, 140)).toBe(200);
    expect(speedPercentToFader(100, 80)).toBe(80);
  });

  it("reaches the top at full travel whatever the system ceiling is", () => {
    // 系统上限调到 700 时，450 的范围推到顶就是 450%，不能只到 158%
    expect(speedTopPercent(450, 700)).toBe(450);
    expect([150, 200].map((position) => faderToSpeedPercent(position, 450, 700))).toEqual([275, 450]);
  });

  it("holds at the top when even the programmed speed is too fast", () => {
    expect(faderToSpeedPercent(60, 80)).toBe(60);
    expect(faderToSpeedPercent(100, 80)).toBe(80);
    expect(faderToSpeedPercent(200, 80)).toBe(80);
  });
});
