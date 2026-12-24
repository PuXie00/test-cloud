import { ObjectColorTag } from "../object-color-marks";
import type { ObjectHeight } from "./object-height";

/** 横线本身占的高度，最高处不出头 */
const MARK_PX = 2;

const markBottom = (level: number): string => `calc(${level * 100}% - ${level * MARK_PX}px)`;

/**
 * 卡片左缘的高低尺，用物体颜色，宽度固定：
 * 已耦合填到当前高度；未耦合不填，每台电机在自己的高度画一道线，高度一致就重合成一道，多少台都放得下。
 */
export const ObjectHeightGauge = ({ color, height }: { color: string; height: ObjectHeight }) => height.kind === "none" ? (
  <ObjectColorTag color={color} uncoupled={height.uncoupled} className="h-auto w-2.5" />
) : (
  <span
    aria-hidden
    data-coupling={height.kind}
    className="relative w-2.5 shrink-0"
    style={{ backgroundColor: `color-mix(in srgb, ${color} 26%, var(--card))` }}
  >
    {height.kind === "whole" && height.level !== null && (
      <span
        className="absolute inset-x-0 bottom-0 border-t-2 border-foreground"
        style={{ height: `max(${MARK_PX}px, ${height.level * 100}%)`, backgroundColor: color }}
      />
    )}
    {height.kind === "split" && height.levels.map((level, index) => (
      <span key={index} className="absolute inset-x-0 h-0.5 bg-foreground" style={{ bottom: markBottom(level) }} />
    ))}
  </span>
);
