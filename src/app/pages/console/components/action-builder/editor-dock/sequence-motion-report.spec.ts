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
  it("preserves track order and scopes speed leaders to participating selected models", () => {
    const report = buildSequenceMotionReport(draft, resolved, objects, [3, 1]);
    expect(report.models.map(model => model.id)).toEqual([1, 3]);
    expect(report.leaders).toMatchObject([{ objectId: 3, incomplete: false }]);
    expect(report.models[0]!.axes[0]!.rows.find(row => row.key === "speed")).toMatchObject({ exceeded: true, limit: 1 });
  });
  it("distinguishes all participants from a selection outside the sequence", () => {
    expect(buildSequenceMotionReport(draft, resolved, objects, [5]).models).toHaveLength(0);
    expect(buildSequenceMotionReport(draft, resolved, objects, null).models).toHaveLength(3);
  });
  it("groups rotation separately and preserves results without limits", () => {
    const mixed = objects.map(o => o.id === 3 ? { ...o, controlType: "singlePointRotation" as const, maxSpeedByAxis: {} } : o);
    const report = buildSequenceMotionReport(draft, resolved, mixed, null);
    expect(report.leaders).toHaveLength(2);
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
      value: 120, exceeded: true, times: [{ startMs: 300, endMs: 300 }],
    });
    expect(axis.rows.find(row => row.key === "speed")?.value).toBeNull();
    expect(report.leaders[0]?.incomplete).toBe(true);
  });
  it("uses the earliest model for mathematically equal speeds from different durations", () => {
    const equal: ActionSequenceConfig = { ...draft, blocks: [], segments: [] };
    for (const [id, start, duration, travel] of [[1, 0, 400, 30], [2, 1000, 1200, 110]]) {
      const a = id + "a", b = id + "b";
      equal.blocks.push({ id: a, kind: "pose", objectId: id, atMs: start, pose: { v1: 0 } },
        { id: b, kind: "pose", objectId: id, atMs: start + duration, pose: { v1: travel } });
      equal.segments.push({ fromRef: a, toRef: b, settings: { profiles: {
        v1: { kind: "trapezoid", params: { accelMs: 100, decelMs: 100 } }, v2: { kind: "idle" }, v3: { kind: "idle" },
      } } });
    }
    expect(buildSequenceMotionReport(equal, resolveActionSequence(equal), objects, null).leaders[0]?.objectId).toBe(1);
  });
});
