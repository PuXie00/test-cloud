import { describe, expect, it } from "vitest";
import type { DisplayAttribute } from "@shared/config";
import type { MonitorPositions } from "./monitor-data";
import { formatExtendedValue, formatHpyLines } from "./monitor-format";

describe("formatHpyLines", () => {
  const of = (units: string[], positions: MonitorPositions | null) => ({
    descriptor: { dimensions: units.map((unit, index) => ({ key: `d${index}`, label: "", unit })) },
    positions,
  });
  const swing = ["mm", "°", "°"];

  it("H 单独一行，P / Y 一行；有轴但没有读数写「—」", () => {
    expect(formatHpyLines(of(swing, { h: 10, p: 20, y: -0.5 }), "mm")).toEqual({ h: "10.0 mm", angles: "20.0° / -0.5°" });
    expect(formatHpyLines(of(swing, { h: 1500 }), "m")).toEqual({ h: "1.5000 m", angles: "— / —" });
    expect(formatHpyLines(of(swing, null), "mm")).toEqual({ h: "—", angles: "— / —" });
  });

  it("物体没有的虚轴写「—」，主控报 0 也不算读数", () => {
    const zeros = { h: 0, p: 0, y: 0 };
    expect(formatHpyLines(of(["mm"], zeros), "mm")).toEqual({ h: "0.0 mm", angles: "— / —" });
    expect(formatHpyLines(of(["°"], { ...zeros, h: 90 }), "m")).toEqual({ h: "90.0 °", angles: "— / —" });
    expect(formatHpyLines(of([], zeros), "mm")).toEqual({ h: "—", angles: "— / —" });
    expect(formatHpyLines(of(swing, zeros), "mm")).toEqual({ h: "0.0 mm", angles: "0.0° / 0.0°" });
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
