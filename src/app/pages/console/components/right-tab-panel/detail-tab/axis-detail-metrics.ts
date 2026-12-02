import { formatLengthFamilyValue, getDisplayLengthFamilyUnit, type DisplayLengthUnit } from "@/app/project/display-length-units";
import { axisDetailFreshnessMs, type AxisDetailSample } from "./axis-detail-series";

type Source = AxisDetailSample["source"];
type Metric = { label: string; short: string; source: Source; unit: string; precision: number };

export const METRICS = {
  motorPhaseCurrent: { label: "相电流", short: "电流", source: "diagnostic", unit: "A", precision: 1 },
  dcBusVoltage: { label: "主回路直流母线电压", short: "主回路", source: "diagnostic", unit: "V", precision: 1 },
  controlBusVoltage: { label: "控制回路电源电压", short: "控制回路", source: "diagnostic", unit: "V", precision: 1 },
  actualPosition: { label: "实际位置", short: "位置", source: "base", unit: "mm", precision: 2 },
  positionFollowingError: { label: "位置跟随误差", short: "跟随误差", source: "diagnostic", unit: "mm", precision: 2 },
  actualSpeed: { label: "实际速度", short: "实速", source: "base", unit: "mm/s", precision: 1 },
  commandSpeed: { label: "指令速度", short: "指令速度", source: "diagnostic", unit: "mm/s", precision: 1 },
  actualLoadRate: { label: "负载率", short: "负载率", source: "base", unit: "%", precision: 1 },
  actualWeight: { label: "称重", short: "称重", source: "base", unit: "", precision: 0 },
  actualTorque: { label: "力矩", short: "力矩", source: "base", unit: "", precision: 0 },
  actualTemperature: { label: "温度", short: "温度", source: "base", unit: "°C", precision: 0 },
} satisfies Record<string, Metric>;

export type MetricKey = keyof typeof METRICS;
export const TABS = [
  { id: "motion", label: "运动" }, { id: "load", label: "负载" },
  { id: "electrical", label: "电气" }, { id: "io", label: "I/O" },
] as const;
export type Group = typeof TABS[number]["id"];
export const GROUP_METRICS: Record<Exclude<Group, "io">, MetricKey[]> = {
  motion: ["actualPosition", "actualSpeed", "commandSpeed", "positionFollowingError"],
  load: ["actualLoadRate", "actualWeight", "actualTorque", "actualTemperature"],
  electrical: ["motorPhaseCurrent", "dcBusVoltage", "controlBusVoltage"],
};

export type DetailAxis = { id: number; name: string };
export type DetailViewData = {
  axes: readonly DetailAxis[];
  samples: ReadonlyMap<number, readonly AxisDetailSample[]>;
  now: number;
  diagnosticIds?: ReadonlySet<number>;
};

export const metricUnit = (key: MetricKey, display: DisplayLengthUnit) =>
  getDisplayLengthFamilyUnit(METRICS[key].unit, display);

export const formatReading = (key: MetricKey, value: number, display: DisplayLengthUnit) =>
  formatLengthFamilyValue(value, METRICS[key].unit, display, {
    canonicalPrecision: METRICS[key].precision, trimTrailingZeros: false,
  });

export function sampleAt(
  samples: readonly AxisDetailSample[] | undefined, key: string, source: Source, at: number, axisCount: number,
): AxisDetailSample | undefined {
  if (!samples) return;
  const cutoff = at - axisDetailFreshnessMs(source, axisCount);
  for (let i = samples.length - 1; i >= 0; i--) {
    const sample = samples[i];
    if (sample.at < cutoff) break;
    if (sample.source !== source || sample.at > at) continue;
    if (sample.reset) break;
    if (Number.isFinite(sample.values[key])) return sample;
  }
}

export const readingAt = (
  samples: readonly AxisDetailSample[] | undefined, key: string, source: Source, at: number, axisCount: number,
) => sampleAt(samples, key, source, at, axisCount)?.values[key];
