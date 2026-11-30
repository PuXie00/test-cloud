import { collectAxisExtrema, compareMotionValues, type AxisExtrema, type MetricExtremum, type MotionMetric, type MotionOccurrence } from "@/app/project/action-sequence/sequence-motion-extrema";
import type { ResolvedActionSequence, ResolvedMotionSegment } from "@/app/project/action-sequence/resolve-sequence";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import type { VirtualAxisId } from "@/app/project/project-document-types";
import { maxAccelerationOf } from "../motion-profile/motion-profile-status";
import { curveRowObjectIds } from "../timeline/curve-data";
import { VIRTUAL_AXIS_IDS, type ControlledObject } from "../timeline/timeline-data";
import { getVirtualAxisMeta } from "../virtual-axis-display";

export type ReportRow = MetricExtremum & {
  key: MotionMetric; label: string; unit: string; limit: number | null; exceeded: boolean;
};
export type ReportAxis = {
  axis: VirtualAxisId; label: string; status: AxisExtrema["status"]; rows: ReportRow[]; faults: MotionOccurrence[];
};
type ReportModel = { id: number; name: string; message?: string; axes: ReportAxis[] };
type SpeedLeader = {
  label: string; objectId: number; model: string; row: ReportRow; incomplete: boolean;
};
export type SequenceMotionReport = { models: ReportModel[]; leaders: SpeedLeader[]; totalMs: number };
export type ReportLocation = { objectId: number; atMs: number; sourceId: string | null; metricLabel: string };

function metricRows(extrema: AxisExtrema, object: ControlledObject, axis: VirtualAxisId, unit: string): ReportRow[] {
  const range = object.rangeByAxis?.[axis];
  const maxSpeed = object.maxSpeedByAxis?.[axis];
  const accelLimit = maxAccelerationOf(axis, object);
  const positionLabel = unit === "°" ? "角度" : "位置";
  function row(key: MotionMetric, label: string, valueUnit: string, configured: number | undefined): ReportRow {
    const metric = extrema.metrics[key];
    const limit = configured != null && Number.isFinite(configured) ? configured : null;
    const value = metric.value;
    const slack = key === "accel" || key === "decel" ? 1 + 1e-9 : 1;
    return {
      key, label, unit: valueUnit, value, times: value === null ? [] : metric.times, limit,
      exceeded: value !== null && limit !== null && (key === "min" ? value < limit : value > limit * slack),
    };
  }
  return [
    row("max", "最大" + positionLabel, unit, range?.max),
    row("min", "最小" + positionLabel, unit, range?.min),
    row("speed", "最大速度", unit + "/s", maxSpeed != null && maxSpeed > 0 ? maxSpeed : undefined),
    row("accel", "最大加速度", unit + "/s²", accelLimit),
    row("decel", "最大减速度", unit + "/s²", accelLimit),
  ];
}

export function buildSequenceMotionReport(
  sequence: ActionSequenceConfig, resolved: ResolvedActionSequence, objects: readonly ControlledObject[],
  selectedIds: readonly number[] | null,
): SequenceMotionReport {
  const selected = selectedIds === null ? null : new Set(selectedIds);
  const byId = new Map(objects.map(object => [object.id, object]));
  const segmentsByObject = new Map<number, ResolvedMotionSegment[]>();
  for (const segment of resolved.segments) {
    const list = segmentsByObject.get(segment.objectId);
    if (list) list.push(segment);
    else segmentsByObject.set(segment.objectId, [segment]);
  }
  const leaders = new Map<string, SpeedLeader>();
  const incompleteKinds = new Set<string>();
  const models: ReportModel[] = [];
  let unknownModel = false;
  for (const id of curveRowObjectIds(sequence)) {
    if (selected && !selected.has(id)) continue;
    const object = byId.get(id);
    const model: ReportModel = { id, name: object?.name ?? ("模型 " + id), axes: [] };
    models.push(model);
    if (!object) {
      model.message = "缺少模型配置";
      unknownModel = true;
      continue;
    }
    if (!resolved.posesByObject.get(id)?.length) {
      model.message = "无运动数据";
      continue;
    }
    for (const axis of object.enabledAxes ?? VIRTUAL_AXIS_IDS) {
      const meta = getVirtualAxisMeta(axis, object.controlType);
      const extrema = collectAxisExtrema(resolved, id, axis, segmentsByObject.get(id) ?? []);
      const rows = metricRows(extrema, object, axis, meta.unit);
      model.axes.push({ axis, label: meta.label, rows, status: extrema.status, faults: extrema.faults });
      const speed = rows.find(item => item.key === "speed")!;
      if (extrema.status === "incomplete") incompleteKinds.add(meta.label);
      if (speed.value === null && extrema.status !== "incomplete") continue;
      const best = leaders.get(meta.label);
      const bestValue = best?.row.value;
      const order = speed.value !== null && bestValue != null ? compareMotionValues(speed.value, bestValue) : 0;
      if (!best || (speed.value !== null && (bestValue == null || order > 0 ||
        (order === 0 && speed.times[0]!.startMs < best.row.times[0]!.startMs)))) {
        leaders.set(meta.label, { label: meta.label, objectId: id, model: model.name, row: speed, incomplete: false });
      }
    }
    if (!model.axes.length) model.message = "无运动数据";
  }
  return { models, totalMs: resolved.totalMs, leaders: [...leaders.values()].map(leader => ({
    ...leader, incomplete: unknownModel || incompleteKinds.has(leader.label),
  })) };
}
