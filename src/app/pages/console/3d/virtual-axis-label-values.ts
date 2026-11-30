import type { VirtualAxisValues } from "@/app/project/project-document-types";
import type { ControlType } from "@/app/project/configuration-types";
import { ENABLED_VIRTUAL_AXES_BY_CONTROL_TYPE } from "@/app/project/configuration-rules";
import type { DisplayLengthUnit } from "@/app/project/display-length-units";
import { formatVirtualAxesCompact, formatVirtualAxisCompact } from "../components/action-builder/virtual-axis-display";
import type { MonitorPositions } from "../components/monitor-grid/monitor-data";

export type VirtualAxisLabelMode = "current" | "target";

export const resolveVirtualAxisLabelValues = (params: {
  mode: VirtualAxisLabelMode;
  positions: MonitorPositions | null;
  targetValues?: VirtualAxisValues;
}): VirtualAxisValues => {
  if (params.mode === "target") return params.targetValues ?? {};
  if (!params.positions) return {};
  const values: VirtualAxisValues = {};
  if (params.positions.h !== undefined) values.v1 = params.positions.h;
  if (params.positions.p !== undefined) values.v2 = params.positions.p;
  if (params.positions.y !== undefined) values.v3 = params.positions.y;
  return values;
};

export const formatDimensionAxisLabel = (
  controlType: ControlType,
  display: DisplayLengthUnit,
  current: VirtualAxisValues,
  target?: VirtualAxisValues,
): string => {
  const axes = ENABLED_VIRTUAL_AXES_BY_CONTROL_TYPE[controlType];
  if (!target || !axes.some((axis) => Number.isFinite(target[axis]))) {
    return formatVirtualAxesCompact(axes, current, display, undefined, controlType);
  }
  const formatRow = (values: VirtualAxisValues) => axes.map((axis) => {
    const value = values[axis];
    return value !== undefined && Number.isFinite(value)
      ? formatVirtualAxisCompact(axis, value, display, undefined, controlType)
      : "—";
  }).join("/");
  return `当前 ${formatRow(current)}\n目标 ${formatRow(target)}`;
};
