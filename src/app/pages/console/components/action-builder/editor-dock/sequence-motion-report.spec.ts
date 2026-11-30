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
});
