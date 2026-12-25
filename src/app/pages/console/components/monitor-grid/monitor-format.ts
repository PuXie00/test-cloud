import type { DisplayAttribute } from "@shared/config";
import type { MotionAxisId } from "@/app/project/configuration-types";
import {
  formatLengthFamily,
  isLengthFamilyUnit,
  type DisplayLengthUnit,
} from "@/app/project/display-length-units";
import { MOTION_AXIS_IDS } from "@/app/project/virtual-axis-mapping";
import type { ControlledObjectSnapshot } from "./monitor-data";
import { formatMonitorDimension } from "./monitor-display";

type AxisSnapshot = {
  descriptor: Pick<ControlledObjectSnapshot["descriptor"], "dimensions">;
  positions: ControlledObjectSnapshot["positions"];
};

/** 虚轴 1 的单位：升降是长度，旋转是角度 */
export const hUnitOf = ({ descriptor }: Pick<AxisSnapshot, "descriptor">): string =>
  descriptor.dimensions[0]?.unit ?? "mm";

/**
 * 某根虚轴的读数，有这根轴但没有读数时为 null。
 * 物体没有这根轴时为 undefined：主控对没有的轴也报 0，不能当成读数。
 */
export const axisReading = ({ descriptor, positions }: AxisSnapshot, axis: MotionAxisId): number | null | undefined =>
  MOTION_AXIS_IDS.indexOf(axis) < descriptor.dimensions.length ? (positions?.[axis] ?? null) : undefined;

/** 有轴但没有读数写「—」；物体没有这根轴返回空串 */
export const formatAxisReading = (
  snapshot: AxisSnapshot,
  axis: MotionAxisId,
  display: DisplayLengthUnit,
): string => {
  const value = axisReading(snapshot, axis);
  if (value === undefined) return "";
  return value === null ? "—" : formatMonitorDimension(value, axis === "h" ? hUnitOf(snapshot) : "°", display);
};

/** 监控卡片的虚轴读数：H 单独一行，P / Y 一行；没有读数或没有这根轴都写「—」，各张卡片行数一样 */
export const formatHpyLines = (
  snapshot: AxisSnapshot,
  display: DisplayLengthUnit,
): { h: string; angles: string } => {
  const read = (axis: MotionAxisId): string => formatAxisReading(snapshot, axis, display) || "—";
  return {
    h: read("h"),
    angles: `${read("p")} / ${read("y")}`.replaceAll(" °", "°"),
  };
};

/** 负载率固定一位小数带 %，没有读数显示「—」 */
export const formatMotorLoadRate = (value: number | null): string =>
  value === null ? "—" : `${value.toFixed(1)}%`;

/** 型号特有的读数：枚举写成名称，长度类按会话单位换算，小数最多一位；没有读数显示「—」 */
export const formatExtendedValue = (
  attr: DisplayAttribute,
  value: number | null | undefined,
  display: DisplayLengthUnit,
): string => {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  if (attr.dataType === "enum" && attr.values?.length) {
    return attr.values.find(([enumValue]) => enumValue === value)?.[1] ?? String(value);
  }
  if (attr.unit && isLengthFamilyUnit(attr.unit)) {
    return formatLengthFamily(value, attr.unit, display, { canonicalPrecision: 1 });
  }
  const text = Number.isInteger(value) ? String(value) : value.toFixed(1);
  return attr.unit === "degC" ? `${text}°` : attr.unit === "%" ? `${text}%` : text;
};
