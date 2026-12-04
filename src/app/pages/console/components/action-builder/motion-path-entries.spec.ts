import { describe, expect, it } from "vitest";
import type { ResolvedActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import type { ModelPose } from "@/app/project/action-sequence/types";
import { motionPathSampleStepMs, posesAtSafe, sampleMotionPaths } from "./motion-path-entries";

const pose = (v1: number): ModelPose => ({ v1, v2: 0, v3: 0 });

describe("motionPathSampleStepMs", () => {
  it("keeps 100 ms for short sequences and widens long ones", () => {
    expect(motionPathSampleStepMs(8500)).toBe(100);
    expect(motionPathSampleStepMs(600_000)).toBe(2500);
  });
});

describe("sampleMotionPaths", () => {
  // 1 s 里要加速 5 s、减速 5 s：曲线算不出来（和校验报的问题一样）
  const impossible = {
    posesByObject: new Map([[1, [{ atMs: 0, pose: pose(0) }, { atMs: 1000, pose: pose(1000) }]]]),
    segments: [
      {
        key: "s",
        objectId: 1,
        fromRef: "a",
        toRef: "b",
        startMs: 0,
        endMs: 1000,
        durationMs: 1000,
        fromPose: pose(0),
        toPose: pose(1000),
        configurable: true,
        settings: {
          profiles: {
            v1: { kind: "trapezoid", params: { accelMs: 5000, decelMs: 5000 } },
            v2: { kind: "idle" },
            v3: { kind: "idle" },
          },
        },
      },
    ],
    totalMs: 1000,
  } as unknown as Pick<ResolvedActionSequence, "posesByObject" | "segments" | "totalMs">;

  it("interpolates a segment that can't be evaluated", () => {
    const samples = sampleMotionPaths(impossible, [1], 250).get(1)!;
    expect(samples.map((sample) => [sample.atMs, sample.pose.v1])).toEqual([
      [0, 0],
      [250, 250],
      [500, 500],
      [750, 750],
      [1000, 1000],
    ]);
    expect(posesAtSafe(impossible, 400).get(1)?.v1).toBeCloseTo(400, 6);
  });
});
