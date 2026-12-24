import type { DisplayAttribute } from "@shared/config";
import type { DisplayLengthUnit } from "@/app/project/display-length-units";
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

/** Format motor table numeric cells; null renders as em dash, zero as plain "0". */
export const formatMonitorNullableNumber = (value: number | null): string => {
  if (value === null) return "—";
  return String(value);
};

/** 负载率固定一位小数带 %，没有读数显示「—」 */
export const formatMotorLoadRate = (value: number | null): string =>
  value === null ? "—" : `${value.toFixed(1)}%`;

/** Format an extended state attribute value; enum maps to its label, missing renders as dash. */
export const formatExtendedValue = (
  attr: DisplayAttribute,
  value: number | null | undefined,
): string => {
  if (value === null || value === undefined) return "—";
  if (attr.dataType === "enum" && attr.values?.length) {
    return attr.values.find(([enumValue]) => enumValue === value)?.[1] ?? String(value);
  }
  return String(value);
};
