import { describe, expect, it } from "vitest";
import type { ControlledObject, Motor } from "../../right-sidebar/config-wizard/config-wizard-types";
import { resolveDetailMotors } from "./use-detail-axes";

const object = (id: number, keys: string[]) => ({ id, axes: keys.map(key => ({ key })) }) as ControlledObject;
const motor = (id: number, controlledObjectId: number | null, axisKey: string | null) => ({ id, controlledObjectId, axisKey }) as Motor;

describe("monitor detail drive order", () => {
  const objects = [object(10, ["R", "L", "missing"]), object(20, ["X"])];
  const motors = [motor(1, null, null), motor(2, 20, "X"), motor(3, 10, "L"), motor(4, 10, "R"), motor(5, 10, "old")];
  it("uses model and drive order instead of selection order, skips missing bindings and deduplicates", () => {
    expect(resolveDetailMotors(objects, motors, [20, 10], [3, 1, 99, 1]).map(m => m.id)).toEqual([4, 3, 2, 1]);
    expect(resolveDetailMotors(objects, motors, [10], []).map(m => m.id)).toEqual([4, 3]);
  });
  it("includes directly selected standalone motors and never polls a placeholder", () => {
    const withInvalidAxis = [motor(0, 10, "missing"), ...motors];
    expect(resolveDetailMotors(objects, withInvalidAxis, [], [1, 2, 4, 0]).map(m => m.id)).toEqual([4, 2, 1]);
    expect(resolveDetailMotors(objects, withInvalidAxis, [], [])).toEqual([]);
  });
});
