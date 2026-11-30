import { describe, expect, it } from "vitest";
import { formatDimensionAxisLabel, resolveVirtualAxisLabelValues } from "./virtual-axis-label-values";

describe("resolveVirtualAxisLabelValues", () => {
  it("maps current positions to v1/v2/v3", () => {
    expect(
      resolveVirtualAxisLabelValues({ mode: "current", positions: { h: 100, p: 2, y: 3 } }),
    ).toEqual({ v1: 100, v2: 2, v3: 3 });
  });

  it("returns empty when current positions are null", () => {
    expect(resolveVirtualAxisLabelValues({ mode: "current", positions: null })).toEqual({});
  });

  it("returns target values when mode is target", () => {
    expect(
      resolveVirtualAxisLabelValues({ mode: "target", positions: null, targetValues: { v1: 5 } }),
    ).toEqual({ v1: 5 });
  });

  it("returns empty for target mode without targetValues", () => {
    expect(
      resolveVirtualAxisLabelValues({ mode: "target", positions: { h: 1, p: 1, y: 1 } }),
    ).toEqual({});
  });
});

describe("formatDimensionAxisLabel", () => {
  it("keeps partial targets aligned with live axes in the session units", () => {
    expect(formatDimensionAxisLabel(
      "dualTiltFourPointSwing", "cm", { v1: 100, v2: -2, v3: 0 }, { v1: 0, v3: 5 },
    )).toBe("当前 10.00cm/-2.0°/0.0°\n目标 0.00cm/—/5.0°");
  });

  it("shows the target when telemetry is missing and removes the target line after clearing", () => {
    expect(formatDimensionAxisLabel("singlePointRotation", "mm", {}, { v1: 0 }))
      .toBe("当前 —\n目标 0.0°");
    expect(formatDimensionAxisLabel("singlePointRotation", "mm", { v1: 12 }, undefined))
      .toBe("12.0°");
  });
});
