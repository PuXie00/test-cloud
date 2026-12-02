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
  it("puts the matching three-axis target on the next line", () => {
    expect(formatDimensionAxisLabel(
      "multiPointSwing", "mm", { v1: 1200, v2: 0, v3: 0 }, { v1: 2800, v2: 0, v3: 0 },
    )).toBe("1200.0mm/0°/0°\n→ 2800.0mm/0°/0°");
  });

  it("keeps missing axes in their slots and respects the session length units", () => {
    expect(formatDimensionAxisLabel(
      "dualTiltFourPointSwing", "cm", { v1: 100, v2: -2, v3: 0 }, { v1: 0, v3: 5 },
    )).toBe("10.00cm/-2.0°/0°\n→ 0.00cm/—/5.0°");
  });

  it("shows a zero target even without telemetry and removes the arrow after clearing", () => {
    expect(formatDimensionAxisLabel("singlePointRotation", "mm", {}, { v1: 0 }))
      .toBe("—\n→ 0°");
    expect(formatDimensionAxisLabel("singlePointRotation", "mm", { v1: 12 }, undefined))
      .toBe("12.0°");
  });

  it("keeps a lift label to one axis per line, even when telemetry contains extra fields", () => {
    expect(formatDimensionAxisLabel(
      "singlePointMove", "mm", { v1: 1200, v2: 0, v3: 0 }, { v1: 2800 },
    )).toBe("1200.0mm\n→ 2800.0mm");
  });

  it("shows just the current row when the target is cleared and hides a label with no readings", () => {
    expect(formatDimensionAxisLabel("multiPointSwing", "mm", { v1: 1200, v2: -0.01, v3: 0 }, {}))
      .toBe("1200.0mm/0°/0°");
    expect(formatDimensionAxisLabel("multiPointSwing", "mm", {}, {})).toBe("");
  });
});
