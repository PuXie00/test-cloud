import { collectAxisExtrema, compareMotionValues, type AxisExtrema, type MotionMetric, type MotionOccurrence } from "@/app/project/action-sequence/sequence-motion-extrema";
import type { ResolvedActionSequence, ResolvedMotionSegment } from "@/app/project/action-sequence/resolve-sequence";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import type { VirtualAxisId } from "@/app/project/project-document-types";
import { maxAccelerationOf } from "../motion-profile/motion-profile-status";
import { curveRowObjectIds } from "../timeline/curve-data";
import { VIRTUAL_AXIS_IDS, type ControlledObject } from "../timeline/timeline-data";
import { getVirtualAxisMeta } from "../virtual-axis-display";

export type ReportLocation = { objectId: number; atMs: number; sourceId: string | null; metricLabel: string };
export type ReportRow = {
  key: MotionMetric;
  label: string;
  unit: string;
  value: number | null;
  limit: number | null;
  exceeded: boolean;
  objectId: number;
  modelName: string;
  location: ReportLocation | null;
};
export type ReportAxis = {
  axis: VirtualAxisId;
  label: string;
  unit: string;
  status: AxisExtrema["status"];
  rows: ReportRow[];
  fault: ReportLocation | null;
};
export type ReportModel = {
  id: number;
  name: string;
  message?: string;
  axes: ReportAxis[];
  exceededCount: number;
  incomplete: boolean;
};
export type SequenceMotionReport = {
  models: ReportModel[];
  overview: ReportAxis[];
  exceededCount: number;
  incomplete: boolean;
};

function firstLocation(times: readonly MotionOccurrence[], objectId: number, metricLabel: string): ReportLocation | null {
  // collectAxisExtrema 按序列时间记录区间，包括平台和并列极值。
  const first = times[0];
  return first ? { objectId, atMs: first.startMs, sourceId: first.sourceId, metricLabel } : null;
}

function reportAxis(extrema: AxisExtrema, object: ControlledObject, axis: VirtualAxisId): ReportAxis {
  const meta = getVirtualAxisMeta(axis, object.controlType);
  const range = object.rangeByAxis?.[axis];
  const maxSpeed = object.maxSpeedByAxis?.[axis];
  const accelLimit = maxAccelerationOf(axis, object);
  const positionLabel = meta.unit === "°" ? "角度" : "位置";
  function row(key: MotionMetric, label: string, unit: string, configured: number | undefined): ReportRow {
    const { value, times } = extrema.metrics[key];
    const limit = configured != null && Number.isFinite(configured) ? configured : null;
    const slack = key === "accel" || key === "decel" ? 1 + 1e-9 : 1;
    return {
      key, label, unit, value, limit,
      objectId: object.id,
      modelName: object.name,
      location: firstLocation(times, object.id, meta.label + label),
      exceeded: value !== null && limit !== null && (key === "min" ? value < limit : value > limit * slack),
    };
  }
  return {
    axis, ...meta, status: extrema.status,
    fault: firstLocation(extrema.faults, object.id, meta.label + "未完整校验"),
    rows: [
      row("max", "最大" + positionLabel, meta.unit, range?.max),
      row("min", "最小" + positionLabel, meta.unit, range?.min),
      row("speed", "最大速度", meta.unit + "/s", maxSpeed != null && maxSpeed > 0 ? maxSpeed : undefined),
      row("accel", "最大加速度", meta.unit + "/s²", accelLimit),
      row("decel", "最大减速度", meta.unit + "/s²", accelLimit),
    ],
  };
}

function overviewRow(best: ReportRow, candidate: ReportRow): ReportRow {
  if (candidate.value === null) return best;
  if (best.value === null) return candidate;
  // 没绑电机的数值再大也没有限值可比，不能盖住别的模型超限
  if (candidate.exceeded !== best.exceeded) return candidate.exceeded ? candidate : best;
  const order = compareMotionValues(candidate.value, best.value);
  if (order === 0) {
    return (candidate.location?.atMs ?? Infinity) < (best.location?.atMs ?? Infinity) ? candidate : best;
  }
  return (best.key === "min" ? order < 0 : order > 0) ? candidate : best;
}

// 优先保留校验不完整的提示；仅当整组都没有运动区间时才显示单个位姿或未控制。
const groupStatusOrder: Record<ReportAxis["status"], number> = {
  "no-data": 0, uncontrolled: 1, "single-pose": 2, ok: 3, incomplete: 4,
};

function buildOverview(models: readonly ReportModel[]): ReportAxis[] {
  const groups = new Map<string, ReportAxis>();
  for (const model of models) {
    for (const axis of model.axes) {
      const key = [axis.axis, axis.label, axis.unit].join(":");
      const group = groups.get(key);
      if (!group) {
        groups.set(key, { ...axis, rows: [...axis.rows] });
        continue;
      }
      if (groupStatusOrder[axis.status] > groupStatusOrder[group.status]) group.status = axis.status;
      if (axis.fault && (!group.fault || axis.fault.atMs < group.fault.atMs)) group.fault = axis.fault;
      // 所有控制类型按同一顺序产生各指标行。整行选取使限值、来源和时间始终对应同一个物体。
      group.rows = group.rows.map((best, index) => overviewRow(best, axis.rows[index]!));
    }
  }
  return [...groups.values()].sort((a, b) => VIRTUAL_AXIS_IDS.indexOf(a.axis) - VIRTUAL_AXIS_IDS.indexOf(b.axis));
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
  const models: ReportModel[] = [];
  for (const id of curveRowObjectIds(sequence)) {
    if (selected && !selected.has(id)) continue;
    const object = byId.get(id);
    const model: ReportModel = {
      id, name: object?.name ?? ("模型 " + id), axes: [], exceededCount: 0, incomplete: false,
    };
    models.push(model);
    if (!object) {
      model.message = "缺少模型配置";
      model.incomplete = true;
      continue;
    }
    if (!resolved.posesByObject.get(id)?.length) {
      model.message = "无运动数据";
      continue;
    }
    for (const axis of object.enabledAxes ?? VIRTUAL_AXIS_IDS) {
      const extrema = collectAxisExtrema(resolved, id, axis, segmentsByObject.get(id) ?? []);
      const result = reportAxis(extrema, object, axis);
      model.axes.push(result);
      model.exceededCount += result.rows.filter(row => row.exceeded).length;
      if (result.status === "incomplete") model.incomplete = true;
    }
    if (!model.axes.length) model.message = "无运动数据";
  }
  const overview = buildOverview(models);
  return {
    models, overview,
    exceededCount: models.reduce((sum, model) => sum + model.exceededCount, 0),
    incomplete: models.some(model => model.incomplete),
  };
}
