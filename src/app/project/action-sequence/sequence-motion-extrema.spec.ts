import { describe, expect, it } from "vitest";
import { resolveActionSequence } from "./resolve-sequence";
import { buildSequenceRefBlock } from "./sequence-ref";
import type { ActionSequenceConfig, MotionProfile, PoseBlock } from "./types";
import { collectAxisExtrema } from "./sequence-motion-extrema";

const ramp: MotionProfile = { kind: "trapezoid", params: { accelMs: 200, decelMs: 200 } };
const pose = (id: string, atMs: number, value: number): PoseBlock =>
  ({ kind: "pose", id, atMs, objectId: 1, pose: { v1: value } });

function sequence(poses: PoseBlock[]): ActionSequenceConfig {
  return {
    id: 1, name: "升降", trajectoryMode: false, blocks: poses,
    segments: poses.slice(1).map((point, index) => ({
      fromRef: poses[index]!.id, toRef: point.id,
      settings: { profiles: { v1: ramp, v2: { kind: "idle" }, v3: { kind: "idle" } } },
    })),
  };
}

describe("collectAxisExtrema", () => {
  it.each([[0, 100], [100, 0]])("keeps the cruise interval and each ramp's own times from %i to %i", (from, to) => {
    const resolved = resolveActionSequence(sequence([pose("a", 0, from), pose("b", 1200, to)]));
    const { metrics } = collectAxisExtrema(resolved, 1, "v1");
    expect(metrics.speed.value).toBeCloseTo(100, 10);
    expect(metrics.accel.value).toBeCloseTo(500, 10);
    expect(metrics.decel.value).toBeCloseTo(500, 10);
    expect(metrics.speed.times).toMatchObject([{ startMs: 200, endMs: 1000 }]);
    expect(metrics.accel.times).toMatchObject([{ startMs: 0, endMs: 200 }]);
    expect(metrics.decel.times).toMatchObject([{ startMs: 1000, endMs: 1200 }]);
    expect(metrics.max.value).toBe(100);
    expect(metrics.min.value).toBe(0);
  });

  it("retains separate occurrences of a repeated peak", () => {
    const resolved = resolveActionSequence(sequence([pose("a", 0, 0), pose("b", 1200, 100), pose("c", 2400, 0)]));
    expect(collectAxisExtrema(resolved, 1, "v1").metrics.speed.times).toMatchObject([
      { startMs: 200, endMs: 1000 }, { startMs: 1400, endMs: 2200 },
    ]);
  });

  it("distinguishes one known pose, an uncontrolled axis and an explicit hold", () => {
    const one = resolveActionSequence(sequence([pose("a", 500, 4)]));
    expect(collectAxisExtrema(one, 1, "v1").metrics.max).toMatchObject({ value: 4, times: [{ startMs: 0, endMs: 500 }] });
    expect(collectAxisExtrema(one, 1, "v1").metrics.speed.value).toBeNull();
    expect(collectAxisExtrema(one, 1, "v3").status).toBe("uncontrolled");
    const hold = resolveActionSequence(sequence([pose("a", 0, 4), pose("b", 1200, 4)]));
    expect(collectAxisExtrema(hold, 1, "v1").metrics.speed).toMatchObject({ value: 0, times: [{ startMs: 0, endMs: 1200 }] });
  });
  it("counts known poses per axis when the other keyframes set different axes", () => {
    const resolved = resolveActionSequence(sequence([pose("a", 0, 20),
      { ...pose("b", 1200, 0), pose: { v2: 15 } }]));
    for (const [axis, value, sourceId] of [["v1", 20, "a"], ["v2", 15, "b"]] as const) {
      const result = collectAxisExtrema(resolved, 1, axis);
      expect(result.status).toBe("single-pose");
      expect(result.metrics.speed.value).toBeNull();
      expect(result.metrics.max).toMatchObject({ value, times: [{ startMs: 0, endMs: 1200, sourceId }] });
    }
  });

  it("uses the actual junction when a boundary speed exceeds the cruise speed", () => {
    const b = { ...pose("b", 1200, 100), passSpeeds: { v1: 150 } };
    const resolved = resolveActionSequence(sequence([pose("a", 0, 0), b, pose("c", 2400, 200)]));
    expect(collectAxisExtrema(resolved, 1, "v1").metrics.speed).toMatchObject({
      value: 150, times: [{ startMs: 1200, endMs: 1200 }],
    });
  });
  it("extends a flat exit to its endpoint when equivalent speeds differ by round-off", () => {
    const b: PoseBlock = { ...pose("b", 600, 100), passSpeedModes: { v1: "prev" } };
    const draft = sequence([pose("a", 0, 0), b, pose("c", 1800, 140)]);
    draft.segments[0]!.settings.profiles.v1 = { kind: "trapezoid", params: { accelMs: 100, decelMs: 200 } };
    const result = collectAxisExtrema(resolveActionSequence(draft), 1, "v1");
    expect(result.metrics.speed.times).toMatchObject([{ startMs: 100, endMs: 600 }]);
  });
  it("returns a locatable fault when the ramps cannot fit in the available time", () => {
    const resolved = resolveActionSequence(sequence([pose("a", 0, 0), pose("b", 300, 40)]));
    expect(collectAxisExtrema(resolved, 1, "v1")).toMatchObject({
      status: "incomplete", faults: [{ startMs: 0, endMs: 300, sourceId: "a->b" }],
    });
  });
  it("locates a referenced curve on the parent's clock and identifies the outer block", () => {
    const child = sequence([pose("a", 0, 0), pose("b", 1200, 100)]);
    const ref = buildSequenceRefBlock(child, { id: "lift-ref", atMs: 6525 });
    const resolved = resolveActionSequence({ ...sequence([]), id: 2, blocks: [ref] });
    expect(collectAxisExtrema(resolved, 1, "v1").metrics.speed.times).toMatchObject([
      { startMs: 6725, endMs: 7525, sourceId: "lift-ref" },
    ]);
  });
});
