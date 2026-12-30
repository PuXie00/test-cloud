import type { ControlType } from "@/app/project/configuration-types";
import type { VirtualAxisId } from "@/app/project/project-document-types";
import { isRotaryAxis } from "@/app/project/rotary-travel";
import { VIRTUAL_AXIS_IDS } from "./timeline/timeline-data";
import { getVirtualAxisMeta } from "./virtual-axis-display";

/**
 * 虚轴编辑的共用规则：动作页「多选位姿」和手动控制页「维度控制」用同一套标签、
 * 步进和范围规则，两边的批量编辑保持一致。
 */

export type AxisEditMode = "abs" | "rel";

export const AXIS_MODE_TABS = [
  { id: "abs", label: "绝对" },
  { id: "rel", label: "相对" },
] as const;

/** 虚轴 1 步进 1，虚轴 2、3 步进 0.1 */
export const virtualAxisStep = (axis: VirtualAxisId): number => (axis === "v1" ? 1 : 0.1);

const COARSE_ADJUSTMENTS = [-100, -50, -1, 1, 50, 100] as const;
const FINE_ADJUSTMENTS = [-5, -1, -0.1, 0.1, 1, 5] as const;
/** 转动轴的相对微调，正数是俯视顺时针 */
export const ROTARY_ADJUSTMENTS = [-90, -15, -1, 1, 15, 90] as const;

/** 相对微调的六个按钮，按显示单位：虚轴 1 用大步，虚轴 2、3 用小步 */
export const virtualAxisAdjustments = (axis: VirtualAxisId): readonly number[] =>
  axis === "v1" ? COARSE_ADJUSTMENTS : FINE_ADJUSTMENTS;

export const virtualAxisLabel = (axis: VirtualAxisId): string =>
  `虚轴${VIRTUAL_AXIS_IDS.indexOf(axis) + 1}`;

/** 面板上的一行：同一根虚轴、同一种动作。升降和旋转都在虚轴 1，各占一行，互不影响 */
export type AxisRow = {
  key: string;
  axis: VirtualAxisId;
  /** 升降、旋转、摆动 X… */
  label: string;
  unit: string;
  objectIds: number[];
  /** 每台都知道往哪边是升高：相对值往上为正 */
  lifts: boolean;
  /** 每台都是没有行程尽头的转动轴：相对值俯视顺时针为正 */
  turns: boolean;
};

/** 行首写虚轴几；升降和旋转都在虚轴 1、分成两行时，写动作名才分得清 */
export const axisRowLabel = (row: AxisRow, rows: readonly AxisRow[]): string =>
  rows.some((other) => other !== row && other.axis === row.axis) ? row.label : virtualAxisLabel(row.axis);

type AxisRowParticipant = {
  objectId: number;
  enabledAxes: readonly VirtualAxisId[];
  controlType?: ControlType;
  liftSign?: 1 | -1;
};

export const axisRowsOf = (participants: readonly AxisRowParticipant[]): AxisRow[] =>
  VIRTUAL_AXIS_IDS.flatMap((axis) => {
    const rows = new Map<string, AxisRow>();
    for (const { objectId, enabledAxes, controlType, liftSign } of participants) {
      if (!enabledAxes.includes(axis)) continue;
      const { label, unit } = getVirtualAxisMeta(axis, controlType);
      const lifts = axis === "v1" && liftSign !== undefined;
      const turns = controlType !== undefined && isRotaryAxis(controlType, axis);
      const row = rows.get(label);
      if (!row) {
        rows.set(label, { key: `${axis}:${label}`, axis, label, unit, objectIds: [objectId], lifts, turns });
        continue;
      }
      if (!row.objectIds.includes(objectId)) row.objectIds.push(objectId);
      row.lifts &&= lifts;
      row.turns &&= turns;
    }
    return [...rows.values()];
  });

/** 多个物体的行程交集；没有交集或没有行程时不设上下限（写入时仍按各物体自己的行程截断） */
export const intersectAxisRange = (
  ranges: readonly { min: number; max: number }[],
): { min?: number; max?: number } => {
  if (ranges.length === 0) return {};
  const min = Math.max(...ranges.map((range) => range.min));
  const max = Math.min(...ranges.map((range) => range.max));
  if (min > max) return {};
  return { min, max };
};
