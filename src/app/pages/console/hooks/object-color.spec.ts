import { describe, expect, it } from "vitest";
import { objectColorInk, objectLineColor } from "./object-color";
import { OBJECT_COLORS } from "../components/right-sidebar/config-wizard/config-wizard-constants";

const luminance = (color: string): number => {
  const [r, g, b] = [1, 3, 5].map((offset) => {
    const value = parseInt(color.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

describe("深色底上的曲线", () => {
  it("用物体颜色；没配颜色的仍用主色", () => {
    expect(objectLineColor("#2286ee")).toBe("#2286ee");
    expect([undefined, "", "#869398", "#869398".toUpperCase()].map(objectLineColor)).toEqual(Array(4).fill("var(--primary)"));
  });

  it("太暗的提亮，预设色都不用提", () => {
    expect(objectLineColor("#000000")).toBe("color-mix(in srgb-linear, white 13.0%, #000000)");
    expect(objectLineColor("#3d494d")).toMatch(/^color-mix\(in srgb-linear, white [5-9]\.\d%, #3d494d\)$/);
    for (const color of OBJECT_COLORS.slice(1)) expect(objectLineColor(color)).toBe(color);
  });
});

describe("颜色上的字", () => {
  it("深色底用白字，浅色底用黑字", () => {
    expect(["#000000", "#3d494d", "#FFFFFF", "#d0bd03"].map(objectColorInk))
      .toEqual(["text-white", "text-white", "text-black", "text-black"]);
  });

  it("预设色和灰阶上都看得清（对比度不低于 4.5）", () => {
    const greys = Array.from({ length: 16 }, (_, index) => `#${(index * 17).toString(16).padStart(2, "0").repeat(3)}`);
    for (const color of [...OBJECT_COLORS, ...greys]) {
      const base = luminance(color) + 0.05;
      const contrast = objectColorInk(color) === "text-black" ? base / 0.05 : 1.05 / base;
      expect(contrast, color).toBeGreaterThanOrEqual(4.5);
    }
  });
});
