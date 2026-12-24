import type { DisplayAttribute } from "@shared/config";
import {
  formatLengthFamily,
  isLengthFamilyUnit,
  type DisplayLengthUnit,
} from "@/app/project/display-length-units";
import type { MonitorPositions } from "./monitor-data";
import { formatMonitorDimension } from "./monitor-display";

/** 监控卡片的虚轴读数：H 单独一行，P / Y 一行；没有读数显示「—」 */
export const formatHpyLines = (
  positions: MonitorPositions | null,
  display: DisplayLengthUnit,
  hUnit: string = "mm",
): { h: string; angles: string } => {
  const angle = (value: number | undefined): string =>
    value === undefined ? "—" : formatMonitorDimension(value, "°", display).replace(" ", "");
  return {
    h: positions?.h === undefined ? "—" : formatMonitorDimension(positions.h, hUnit, display),
    angles: `${angle(positions?.p)} / ${angle(positions?.y)}`,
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
