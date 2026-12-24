import { OBJECT_COLORS } from "../components/right-sidebar/config-wizard/config-wizard-constants";

/** WCAG 相对亮度，color 是 #rrggbb */
const luminanceOf = (color: string): number => {
  const channel = (offset: number): number => {
    const value = parseInt(color.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
};

/** 在配置颜色上写字用黑还是白：哪个对比度高用哪个，两者一样时亮度约 0.179 */
export const objectColorInk = (color: string): "text-black" | "text-white" =>
  luminanceOf(color) > 0.179 ? "text-black" : "text-white";

/** 深色底上的细线至少这么亮才看得清（对比度约 3） */
const MIN_LINE_LUMINANCE = 0.13;

/** 深色底上画曲线用的颜色：太暗的提亮到看得清；没配颜色的灰画成细线像参考线，仍用主色 */
export const objectLineColor = (color: string | undefined): string => {
  if (!color || color.toLowerCase() === OBJECT_COLORS[0]) return "var(--primary)";
  const luminance = luminanceOf(color);
  const white = (MIN_LINE_LUMINANCE - luminance) / (1 - luminance);
  return white > 0 ? `color-mix(in srgb-linear, white ${(white * 100).toFixed(1)}%, ${color})` : color;
};
