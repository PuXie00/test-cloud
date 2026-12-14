import { describe, expect, it } from "vitest";
import { defaultMotionParamsForControlType, MOTION_DEFAULTS } from "./configuration-rules";
import { clampStroke, STROKE_LIMITS, strokeLimitsFor } from "./stroke-limits";

describe("stroke limits by object type", () => {
  it("follows the master description of each type", () => {
    expect(STROKE_LIMITS.multiLevelHoist.h).toEqual({
      minStroke: { min: -200000, max: 0 },
      maxStroke: { min: 0, max: 200000 },
    });
    expect(STROKE_LIMITS.singlePointMove.h?.minStroke.min).toBe(0);
    expect(STROKE_LIMITS.singlePointRotation.h).toEqual(STROKE_LIMITS.multiPointSwing.y);
    expect(STROKE_LIMITS.continuousRotation.h).toEqual(STROKE_LIMITS.multiPointSwing.y);
    expect(STROKE_LIMITS.multiPointSwing.y).toEqual({
      minStroke: { min: 0, max: 0 },
      maxStroke: { min: 360, max: 4294967040 },
      maxStrokeMultiple: 360,
    });
    expect(STROKE_LIMITS.railCar).toEqual({});
    expect(STROKE_LIMITS.staticProp).toEqual({});
  });

  it("intersects the limits of several types for batch editing", () => {
    expect(strokeLimitsFor(["multiLevelHoist", "singlePointMove"], "h")).toEqual({
      minStroke: { min: 0, max: 0 },
      maxStroke: { min: 0, max: 200000 },
    });
    expect(strokeLimitsFor(["dualTiltFourPointSwing", "multiPointSwing"], "p")).toEqual({
      minStroke: { min: -90, max: 0 },
      maxStroke: { min: 0, max: 90 },
    });
    expect(strokeLimitsFor(["dualTiltFourPointSwing", "multiPointSwing"], "y")).toBeUndefined();
    expect(strokeLimitsFor(["singlePointRotation", "continuousRotation"], "h"))
      .toEqual(STROKE_LIMITS.singlePointRotation.h);
    expect(strokeLimitsFor(["railCar"], "h")).toBeUndefined();
  });

  it.each([
    ["multiPointSwing", "p"],
    ["dualTiltFourPointSwing", "p"],
    ["dualTiltFourPointSwing", "y"],
  ] as const)("%s %s defaults to ±20° and allows up to ±90°", (controlType, axis) => {
    const defaults = defaultMotionParamsForControlType(controlType)[axis]!;
    const limits = STROKE_LIMITS[controlType][axis];
    expect(limits).toEqual({
      minStroke: { min: -90, max: 0 },
      maxStroke: { min: 0, max: 90 },
    });
    expect(defaults).toMatchObject({ minAngle: -20, maxAngle: 20 });
    expect(clampStroke(defaults, limits)).toBe(defaults);
    const atLimits = { ...defaults, minAngle: -90, maxAngle: 90 };
    expect(clampStroke(atLimits, limits)).toBe(atLimits);
    expect(clampStroke({ ...defaults, minAngle: -100, maxAngle: 360 }, limits)).toEqual(atLimits);
  });

  it.each([
    ["singlePointRotation", "h"],
    ["continuousRotation", "h"],
    ["multiPointSwing", "y"],
  ] as const)("keeps %s at 0 to a multiple of 360", (controlType, axis) => {
    const params = (minAngle: number, maxAngle: number) => ({
      ...(axis === "h" ? MOTION_DEFAULTS.rotation : MOTION_DEFAULTS.yawY),
      minAngle,
      maxAngle,
    });
    const limits = STROKE_LIMITS[controlType][axis];
    expect(clampStroke(params(-20, 20), limits)).toMatchObject({ minAngle: 0, maxAngle: 360 });
    expect(clampStroke(params(0, 500), limits)).toMatchObject({ maxAngle: 360 });
    expect(clampStroke(params(0, 540), limits)).toMatchObject({ maxAngle: 720 });
    expect(clampStroke(params(50, 1080), limits)).toMatchObject({ minAngle: 0, maxAngle: 1080 });
    expect(clampStroke(params(0, 4294967295), limits).maxAngle).toBe(4294967040);
    const inside = params(0, 720);
    expect(clampStroke(inside, limits)).toBe(inside);
  });

  it("clamps kept parameters into the new type's range", () => {
    const params = { ...MOTION_DEFAULTS.move, minAngle: -500, maxAngle: 300000 };
    expect(clampStroke(params, STROKE_LIMITS.multiLevelHoist.h)).toMatchObject({
      minAngle: -500,
      maxAngle: 200000,
    });
    expect(clampStroke(params, STROKE_LIMITS.singlePointMove.h)).toMatchObject({ minAngle: 0 });
    const inside = { ...MOTION_DEFAULTS.swingX };
    expect(clampStroke(inside, STROKE_LIMITS.multiPointSwing.p)).toBe(inside);
  });
});
