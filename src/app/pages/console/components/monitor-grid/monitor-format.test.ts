import { describe, expect, it } from "vitest";
import type { DisplayAttribute } from "@shared/config";
import { formatExtendedValue, formatHpyLines } from "./monitor-format";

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

describe("formatExtendedValue", () => {
  const attr = (fields: Partial<DisplayAttribute>) =>
    ({ id: "x", label: "x", display: true, dataType: "float", ...fields }) as DisplayAttribute;

  it("没有读数写「—」，0 照写，小数最多一位", () => {
    expect([null, undefined, NaN, 0, 88, 88.46].map((value) => formatExtendedValue(attr({}), value, "mm")))
      .toEqual(["—", "—", "—", "0", "88", "88.5"]);
  });

  it("枚举写成名称，长度类跟着会话单位换算，温度和百分比带单位", () => {
    const mode = attr({ dataType: "enum", values: [[1, "Zulu"]] });
    expect([1, 2].map((value) => formatExtendedValue(mode, value, "mm"))).toEqual(["Zulu", "2"]);
    expect(formatExtendedValue(attr({ unit: "mm" }), 1500, "m")).toBe("1.5 m");
    expect(formatExtendedValue(attr({ unit: "degC" }), 36, "m")).toBe("36°");
    expect(formatExtendedValue(attr({ unit: "%" }), 12, "m")).toBe("12%");
  });
});
