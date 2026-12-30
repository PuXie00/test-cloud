import type { VirtualAxisValues } from "@/app/project/project-document-types";
import type { ControlType } from "@/app/project/configuration-types";
import { ENABLED_VIRTUAL_AXES_BY_CONTROL_TYPE } from "@/app/project/configuration-rules";
import type { DisplayLengthUnit } from "@/app/project/display-length-units";
import { isRotaryAxis, wrapTurn } from "@/app/project/rotary-travel";
import { formatVirtualAxisCompact } from "../components/action-builder/virtual-axis-display";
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
  const hasValue = (values: VirtualAxisValues) => axes.some(axis => Number.isFinite(values[axis]));
  const formatRow = (values: VirtualAxisValues) => axes.map((axis) => {
    const raw = values[axis];
    if (raw === undefined || !Number.isFinite(raw)) return "—";
    // 拖着转的时候是连续角度，标出来的始终是 0–360°
    const value = isRotaryAxis(controlType, axis) ? wrapTurn(raw) : raw;
    const text = formatVirtualAxisCompact(axis, value, display, undefined, controlType);
    return text === "0.0°" ? "0°" : text;
  }).join("/");
  if (!target || !hasValue(target)) return hasValue(current) ? formatRow(current) : "";
  return `${formatRow(current)}\n→ ${formatRow(target)}`;
};
