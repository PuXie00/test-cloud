import { describe, expect, it } from "vitest";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import type { ControlledObject } from "../timeline/timeline-data";
import { buildSequenceMotionReport } from "./sequence-motion-report";

const ids = [1, 2, 3];
const draft: ActionSequenceConfig = {
  id: 7, name: "测试", trajectoryMode: false,
  blocks: ids.flatMap(objectId => [0, 1200].map(atMs => ({
    kind: "pose" as const, id: objectId + "-" + atMs, atMs, objectId, pose: { v1: atMs ? objectId * 100 : 0 },
  }))),
  segments: [],
};
const objects: ControlledObject[] = ids.map(id => ({
  id, name: String(id), currentPosition: 0, unit: "mm", axisLabel: "升降", enabled: true,
  enabledAxes: ["v1"], maxSpeedByAxis: { v1: 1 }, minAccelTimeByAxis: { v1: 0.1 },
}));
const resolved = resolveActionSequence(draft);

describe("buildSequenceMotionReport", () => {
  it("summarizes each metric from participating selected models in track order", () => {
    const report = buildSequenceMotionReport(draft, resolved, objects, [3, 1]);
    expect(report.models.map(model => model.id)).toEqual([1, 3]);
    expect(report.overview).toHaveLength(1);
    expect(report.overview[0]!.rows).toMatchObject([
      { key: "max", objectId: 3, value: 300 },
      { key: "min", objectId: 1, value: 0 },
      { key: "speed", objectId: 3 }, { key: "accel", objectId: 3 }, { key: "decel", objectId: 3 },
    ]);
    expect(report.models[0]!.axes[0]!.rows.find(row => row.key === "speed")).toMatchObject({ exceeded: true, limit: 1 });
  });
  it("distinguishes all participants from a selection outside the sequence", () => {
    expect(buildSequenceMotionReport(draft, resolved, objects, [5]).models).toHaveLength(0);
    expect(buildSequenceMotionReport(draft, resolved, objects, null).models).toHaveLength(3);
  });
  it("groups rotation separately and preserves results without limits", () => {
    const mixed = objects.map(o => o.id === 3 ? { ...o, controlType: "singlePointRotation" as const, maxSpeedByAxis: {} } : o);
    const report = buildSequenceMotionReport(draft, resolved, mixed, null);
    expect(report.overview).toMatchObject([{ axis: "v1", label: "升降", unit: "mm" }, { axis: "v1", label: "旋转", unit: "°" }]);
    expect(report.models[2]!.axes[0]!.rows.find(row => row.key === "speed")).toMatchObject({ limit: null, exceeded: false });
  });
  it("retains a known out-of-range position even when the segment's speed cannot be calculated", () => {
    const bad: ActionSequenceConfig = { ...draft, blocks: [
      { id: "a", kind: "pose", objectId: 1, atMs: 0, pose: { v1: 0 } },
      { id: "b", kind: "pose", objectId: 1, atMs: 300, pose: { v1: 120 } },
    ], segments: [{ fromRef: "a", toRef: "b", settings: { profiles: {
      v1: { kind: "trapezoid", params: { accelMs: 200, decelMs: 200 } }, v2: { kind: "idle" }, v3: { kind: "idle" },
    } } }] };
    const [model] = objects;
    const report = buildSequenceMotionReport(bad, resolveActionSequence(bad),
      [{ ...model!, rangeByAxis: { v1: { min: 0, max: 100 } } }], null);
    const axis = report.models[0]!.axes[0]!;
    expect(axis.rows.find(row => row.key === "max")).toMatchObject({
      value: 120, exceeded: true, location: { atMs: 300, sourceId: "a->b" },
    });
    expect(axis.rows.find(row => row.key === "speed")?.value).toBeNull();
    expect(report.models[0]!.incomplete).toBe(true);
    expect(report.incomplete).toBe(true);
    expect(report.overview[0]).toMatchObject({ status: "incomplete", fault: { objectId: 1, atMs: 0, sourceId: "a->b" } });
    expect(report.overview[0]!.rows.find(row => row.key === "speed")?.location).toBeNull();
  });
  it("uses the earliest model for mathematically equal speeds from different durations", () => {
    const equal: ActionSequenceConfig = { ...draft, blocks: [], segments: [] };
    for (const [id, start, duration, travel] of [[1, 1000, 1200, 110], [2, 0, 400, 30]]) {
      const a = id + "a", b = id + "b";
      equal.blocks.push({ id: a, kind: "pose", objectId: id, atMs: start, pose: { v1: 0 } },
        { id: b, kind: "pose", objectId: id, atMs: start + duration, pose: { v1: travel } });
      equal.segments.push({ fromRef: a, toRef: b, settings: { profiles: {
        v1: { kind: "trapezoid", params: { accelMs: 100, decelMs: 100 } }, v2: { kind: "idle" }, v3: { kind: "idle" },
      } } });
    }
    const report = buildSequenceMotionReport(equal, resolveActionSequence(equal), objects, null);
    expect(report.overview[0]!.rows.find(row => row.key === "speed")).toMatchObject({
      objectId: 2, location: { atMs: 100, sourceId: "2a->2b" },
    });
  });
  it("shows an exceeded model before a greater value that is within its own limit", () => {
    const limits = objects.map(o => ({ ...o, maxSpeedByAxis: {}, rangeByAxis: { v1: { min: 0, max: o.id === 1 ? 50 : 500 } } }));
    const report = buildSequenceMotionReport(draft, resolved, limits, null);
    expect(report.overview[0]!.rows.find(row => row.key === "max")).toMatchObject({
      objectId: 1, modelName: "1", value: 100, limit: 50, exceeded: true,
      location: { objectId: 1, atMs: 1200, sourceId: "1-0->1-1200", metricLabel: "升降最大位置" },
    });
    expect(report.models.map(model => model.exceededCount)).toEqual([1, 0, 0]);
    expect(report.exceededCount).toBe(1);
    expect(report.incomplete).toBe(false);
  });
  it("picks the greatest value among exceeded models, and does not let a model without motors hide them", () => {
    // 模型 3 没绑电机，速度最大但没有限值
    const models = objects.map(({ maxSpeedByAxis, ...o }) => (o.id === 3 ? { ...o, motorless: true } : { ...o, maxSpeedByAxis }));
    const report = buildSequenceMotionReport(draft, resolved, models, null);
    const overview = report.overview[0]!.rows;
    for (const key of ["speed", "accel", "decel"] as const) {
      expect(overview.find(row => row.key === key)).toMatchObject({ objectId: 2, exceeded: true });
      expect(report.models[2]!.axes[0]!.rows.find(row => row.key === key)).toMatchObject({ limit: null, exceeded: false });
    }
    expect(report.models[2]!.exceededCount).toBe(0);
  });
  it("uses the first instant of the first plateau for repeated peaks", () => {
    const repeated: ActionSequenceConfig = {
      ...draft,
      blocks: [0, 1200, 2400].map((atMs, i) => ({ id: String(i), kind: "pose", objectId: 1, atMs, pose: { v1: i === 1 ? 100 : 0 } })),
      segments: [0, 1].map(i => ({
        fromRef: String(i), toRef: String(i + 1), settings: { profiles: {
          v1: { kind: "trapezoid", params: { accelMs: 200, decelMs: 200 } }, v2: { kind: "idle" }, v3: { kind: "idle" },
        } },
      })),
    };
    const report = buildSequenceMotionReport(repeated, resolveActionSequence(repeated), objects, null);
    const speed = report.models[0]!.axes[0]!.rows.find(row => row.key === "speed")!;
    expect(speed.location).toEqual({ atMs: 200, objectId: 1, sourceId: "0->1", metricLabel: "升降最大速度" });
    expect(report.overview[0]!.rows.find(row => row.key === "speed")?.location).toEqual(speed.location);
  });
  it("reports an absent configuration without discarding known overview values", () => {
    const report = buildSequenceMotionReport(draft, resolved, objects.slice(0, 1), null);
    expect(report.incomplete).toBe(true);
    expect(report.models[0]!.incomplete).toBe(false);
    expect(report.models[1]).toMatchObject({ name: "模型 2", message: "缺少模型配置", incomplete: true });
    expect(report.overview[0]!.rows.find(row => row.key === "max")?.value).toBe(100);
  });
  it("chooses the lower minimum and uses track order when equal peaks first occur together", () => {
    const equal: ActionSequenceConfig = { ...draft, blocks: [2, 1].flatMap(objectId => [
      { id: objectId + "a", kind: "pose" as const, objectId, atMs: 0, pose: { v1: -10 * objectId } },
      { id: objectId + "b", kind: "pose" as const, objectId, atMs: 1200, pose: { v1: 100 } },
    ]) };
    const report = buildSequenceMotionReport(equal, resolveActionSequence(equal), [...objects].reverse(), [2, 1]);
    const rows = report.overview[0]!.rows;
    expect(rows.find(row => row.key === "max")).toMatchObject({ value: 100, objectId: 1, location: { atMs: 1200 } });
    expect(rows.find(row => row.key === "min")).toMatchObject({ value: -20, objectId: 2, location: { atMs: 0 } });
  });
  it("retains single-pose and uncontrolled groups without fabricating a motion time", () => {
    const poses: ActionSequenceConfig = { ...draft, blocks: [
      { id: "p", kind: "pose", objectId: 1, atMs: 500, pose: { v1: 7 } },
    ] };
    const report = buildSequenceMotionReport(poses, resolveActionSequence(poses), [{ ...objects[0]!, enabledAxes: ["v1", "v2"] }], null);
    expect(report.overview).toMatchObject([{ axis: "v1", status: "single-pose" }, { axis: "v2", status: "uncontrolled" }]);
    expect(report.overview[0]!.rows.find(row => row.key === "max")).toMatchObject({ value: 7, location: { atMs: 0, sourceId: "p" } });
    expect(report.overview[0]!.rows.find(row => row.key === "speed")).toMatchObject({ value: null, location: null });
    expect(report.incomplete).toBe(false);
  });
  it("recognizes an instruction-only model as having no motion without marking its report incomplete", () => {
    const instructions: ActionSequenceConfig = { ...draft, blocks: [{
      id: "enable", kind: "instruction", presetId: "set-enabled", objectId: 1, atMs: 100, instr: { enabled: true },
    }] };
    const report = buildSequenceMotionReport(instructions, resolveActionSequence(instructions), objects, null);
    expect(report.models).toMatchObject([{ id: 1, message: "无运动数据", axes: [], incomplete: false }]);
    expect(report.overview).toEqual([]);
    expect(report.incomplete).toBe(false);
  });
});
