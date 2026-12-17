import { describe, expect, it } from "vitest";
import type { MotionProfile } from "@/app/project/action-sequence/types";
import { trapezoidRatesOf } from "./phase-rates";
import {
  matchingRampPreset,
  presetRate,
  profileForDuration,
  rampPresetOf,
  referencePlan,
  withRampPreset,
  type AxisRateLimits,
  type SegmentRampAxis,
} from "./segment-presets";

const trap = (accelMs: number, decelMs: number): MotionProfile => ({
  kind: "trapezoid",
  params: { accelMs, decelMs },
});

// 搭建：默认 100 mm/s、100 mm/s²；上限 400 mm/s、400 mm/s²
const limits: AxisRateLimits = { defaultSpeed: 100, defaultAccel: 100, maxSpeed: 400, maxAccel: 400 };

// 5 s 走 400 mm，1 s 加减速：匀速 100 mm/s，加减速度正好是默认的 100 mm/s²
const axis = (profile: MotionProfile = trap(1000, 1000), extra: Partial<SegmentRampAxis> = {}) => ({
  axis: "v1" as const,
  profile,
  distance: 400,
  durationMs: 5000,
  limits,
  ...extra,
});

describe("presetRate", () => {
  it("halves and doubles the configured acceleration", () => {
    expect(presetRate(limits, "standard")).toBe(100);
    expect(presetRate(limits, "soft")).toBe(50);
    expect(presetRate(limits, "quick")).toBe(200);
  });

  it("keeps 快 under 95% of the limit and never below 标准", () => {
    expect(presetRate({ defaultAccel: 300, maxAccel: 400 }, "quick")).toBe(380);
    expect(presetRate({ defaultAccel: 500, maxAccel: 400 }, "standard")).toBe(400);
    expect(presetRate({ defaultAccel: 500, maxAccel: 400 }, "quick")).toBe(400);
  });

  it("has no presets without a configured acceleration", () => {
    expect(presetRate({ maxAccel: 400 }, "standard")).toBeNull();
  });
});

describe("ramp presets", () => {
  it("recognises the configured acceleration as 标准 at both ends", () => {
    expect(matchingRampPreset(axis(), "accel", limits)).toBe("standard");
    expect(matchingRampPreset(axis(), "decel", limits)).toBe("standard");
  });

  it("sets both ramps to one preset without changing the duration", () => {
    const next = withRampPreset(axis(), "quick");
    expect(next).toEqual(trap(500, 500));
    // 变速时间取整到 0.1 s，变化率只会差一点，而且不超过这一档
    const rates = trapezoidRatesOf(next!, 400, 5000);
    expect(rates?.acceleration).toBeLessThanOrEqual(200);
    expect(rates?.deceleration).toBeLessThanOrEqual(200);
    expect(rampPresetOf(axis(next!))).toBe("quick");
  });

  it("refuses a preset too gentle for the time", () => {
    expect(withRampPreset(axis(), "soft")).toBeNull();
  });

  it("reads one preset only when both ends are on it", () => {
    expect(rampPresetOf(axis())).toBe("standard");
    expect(rampPresetOf(axis(trap(2600, 1300)))).toBeNull();
  });

  it("ignores an end that keeps its speed (no ramp needed there)", () => {
    // 终点接着下一段、经过速度 100 和匀速（约 99）差不多：收尾按哪一档都用不到 0.1 s，只看起步
    const flowing = axis(trap(1000, 100), { durationMs: 4550, boundary: { startSpeed: 0, endSpeed: 100 } });
    expect(rampPresetOf(flowing)).toBe("standard");
  });

  it("calls a hand-tuned ramp 自定义", () => {
    expect(matchingRampPreset(axis(trap(1700, 1000)), "accel", limits)).toBeNull();
  });
});

describe("referencePlan", () => {
  it("times the segment at the default speed with 标准 ramps", () => {
    const plan = referencePlan([axis()], "default");
    expect(plan?.durationMs).toBe(5000);
    expect(plan?.profiles.get("v1")).toEqual(trap(1000, 1000));
  });

  it("times the fastest run at 95% of the speed and acceleration limits", () => {
    // 按 380 mm/s² 加到 380 mm/s 要 1 s、走 190 mm，两头共 380 mm，再匀速 20 mm：约 2.05 s，取到 2.1 s
    const plan = referencePlan([axis()], "fastest");
    expect(plan?.durationMs).toBe(2100);
    expect(plan?.profiles.get("v1")).toEqual(trap(900, 900));
    const rates = trapezoidRatesOf(trap(900, 900), 400, 2100);
    expect(rates?.acceleration).toBeLessThanOrEqual(380);
    expect(rates?.deceleration).toBeLessThanOrEqual(380);
    expect(rates?.cruiseSpeed).toBeLessThanOrEqual(380);
  });

  it("takes the fastest from the limits alone, not from the setup defaults", () => {
    const limitsOnly = axis(trap(1000, 1000), { limits: { maxSpeed: 400, maxAccel: 400 } });
    expect(referencePlan([limitsOnly], "fastest")?.durationMs).toBe(2100);
    // 没配最短加速时间就没有加减速度上限，算不出最快
    const noAccelLimit = axis(trap(1000, 1000), { limits: { defaultSpeed: 100, defaultAccel: 100, maxSpeed: 400 } });
    expect(referencePlan([noAccelLimit], "fastest")).toBeNull();
  });

  it("waits one more 0.1 s when rounded ramps would go over the acceleration", () => {
    // 15 mm 精确要 0.397 s；0.4 s 里两段变速只能各 0.1 s，加速度 500，超过上限 400
    const plan = referencePlan([axis(trap(1000, 1000), { distance: 15 })], "fastest");
    expect(plan?.durationMs).toBe(500);
    expect(plan?.profiles.get("v1")).toEqual(trap(100, 100));
    expect(trapezoidRatesOf(trap(100, 100), 15, 500)?.acceleration).toBeLessThanOrEqual(380);
  });

  it("waits one more 0.1 s when rounded ramps would go over the speed", () => {
    // 上限 300 mm/s、400 mm/s²，走 374 mm：2.1 s 时变速只能取 0.7 s（加速度超）或 0.8 s（匀速 288 超过 285）
    const plan = referencePlan(
      [axis(trap(1000, 1000), { distance: 374, limits: { maxSpeed: 300, maxAccel: 400 } })],
      "fastest",
    );
    expect(plan?.durationMs).toBe(2200);
    const rates = trapezoidRatesOf(plan!.profiles.get("v1")!, 374, 2200);
    expect(rates?.cruiseSpeed).toBeLessThanOrEqual(285);
    expect(rates?.acceleration).toBeLessThanOrEqual(380);
  });

  it("takes the slowest axis and fits the others into the same time", () => {
    const plan = referencePlan(
      [axis(), { ...axis(), axis: "v2" as const, distance: 100 }],
      "default",
    );
    expect(plan?.durationMs).toBe(5000);
    expect(plan?.profiles.size).toBe(2);
    // 「默认」先到的轴仍按标准档起停
    expect(plan?.profiles.get("v2")).toEqual(trap(300, 300));
  });

  it("slows the quicker axis's own fastest run in proportion instead of ramping it at the limit", () => {
    // v2 走 100 mm 自己最快 1.1 s（变速各 0.4 s）；等比拉长到 v1 的 2.1 s：变速各 0.8 s，加减速度约 96 mm/s²
    const plan = referencePlan([axis(), { ...axis(), axis: "v2" as const, distance: 100 }], "fastest");
    expect(plan?.durationMs).toBe(2100);
    expect(plan?.profiles.get("v1")).toEqual(trap(900, 900));
    expect(plan?.profiles.get("v2")).toEqual(trap(800, 800));
    expect(trapezoidRatesOf(trap(800, 800), 100, 2100)?.acceleration).toBeLessThan(100);
  });

  it("has nothing to offer without configured speeds", () => {
    expect(referencePlan([axis(trap(1000, 1000), { limits: { defaultAccel: 100 } })], "default")).toBeNull();
    expect(referencePlan([axis(trap(1000, 1000), { distance: 0 })], "default")).toBeNull();
  });
});

describe("profileForDuration", () => {
  it("keeps 标准 ramps 标准 when the segment gets longer", () => {
    expect(profileForDuration(axis(), 6000)).toEqual(trap(800, 800));
  });

  it("keeps hand-tuned ramp times, shrinking them only when they no longer fit", () => {
    const custom = axis(trap(1500, 500), { limits: {} });
    expect(profileForDuration(custom, 6000)).toEqual(trap(1500, 500));
    expect(profileForDuration(custom, 2000)).toEqual(trap(1400, 400));
  });
});
