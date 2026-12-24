import { describe, expect, it } from "vitest";
import { formatHpyLines, formatMonitorNullableNumber } from "./monitor-format";

describe("formatHpyLines", () => {
  it("returns dashes when positions is null", () => {
    expect(formatHpyLines(null, "mm")).toEqual({ h: "—", angles: "— / —" });
  });

  it("puts H on its own line and P / Y on the other", () => {
    expect(formatHpyLines({ h: 10, p: 20, y: -0.5 }, "mm")).toEqual({ h: "10.0 mm", angles: "20.0° / -0.5°" });
    expect(formatHpyLines({ h: 1500 }, "m")).toEqual({ h: "1.5000 m", angles: "— / —" });
    expect(formatHpyLines({ h: 90 }, "m", "°")).toEqual({ h: "90.0 °", angles: "— / —" });
  });
});

describe("formatMonitorNullableNumber", () => {
  it('returns "—" for null', () => {
    expect(formatMonitorNullableNumber(null)).toBe("—");
  });

  it('returns "0" for zero', () => {
    expect(formatMonitorNullableNumber(0)).toBe("0");
  });
});
