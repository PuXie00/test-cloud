/** 动作里有几台不参加（离线、报错）时，其余的起点、时刻、总时长都和全员时一样，下发和核对只有参加的 */
import { describe, expect, it } from "vitest";
import { sequenceValidationContextFromSetup } from "../project-motion-readiness";
import { compilePlcAction } from "./compile-plc-action";
import { evaluateStartGate, type HpyPose } from "./initial-pose-gate";
import { singlePointFixture } from "./nearest-start.fixture";
import { resolveActionSequence, resolveParticipants } from "./resolve-sequence";
import { withParticipants } from "./sequence-object-ids";
import { buildSequenceRefBlock } from "./sequence-ref";
import { planSingleFrame } from "./single-frame";
import { expandStaggeredRefs } from "./single-frame-references";
import type { ActionSequenceConfig, KeyframePose, TimelineBlock } from "./types";

const objects = [1, 2, 3].map((id) => ({ ...singlePointFixture(), id, name: `景片-0${id}` }));
const validation = sequenceValidationContextFromSetup({ setup: { controlledObjects: objects, motors: [] } } as never);
const pose = (objectId: number, atMs: number, v1: number): TimelineBlock =>
  ({ id: `${objectId}-${atMs}`, kind: "pose", objectId, atMs, pose: { v1 } });
const sequence = (blocks: TimelineBlock[], forced = false, id = 1): ActionSequenceConfig =>
  ({ id, name: "开幕", trajectoryMode: forced, blocks, segments: [] });
const profile = { kind: "trapezoid", params: { accelMs: 200, decelMs: 200 } };
const wave = (orderedObjectIds: number[]): TimelineBlock => ({
  id: "wave", kind: "dynamic-preset", presetId: "dynamic-wave", startMs: 1000, endMs: 7000, orderedObjectIds,
  params: { baseV1: 1000, amplitude: 500, cycles: 1, direction: 1, staggerMs: 500, v2: 0, v3: 0 },
  profiles: { v1: profile, v2: profile, v3: profile },
}) as TimelineBlock;

describe("预设里少一台", () => {
  it("先按全员排好队形再去掉它，其余的位置、时刻和总时长不变", () => {
    const full = resolveActionSequence(sequence([wave([1, 2, 3])]));
    const rest = resolveParticipants(withParticipants(sequence([wave([1, 2, 3])]), [1, 3]));
    expect([...rest.posesByObject.keys()].sort()).toEqual([1, 3]);
    for (const id of [1, 3]) expect(rest.posesByObject.get(id)).toEqual(full.posesByObject.get(id));
    expect(rest.totalMs).toBe(full.totalMs);
    expect([...rest.poses, ...rest.segments, ...rest.commands].some((row) => row.objectId === 2)).toBe(false);
    // 直接从预设里删掉，剩下两台会重新排队形
    const removed = resolveActionSequence(sequence([wave([1, 3])]));
    expect(removed.posesByObject.get(3)).not.toEqual(full.posesByObject.get(3));
  });
});

describe("多帧", () => {
  // 3 号走得最晚，去掉它总时长也不缩短
  const authored = (forced: boolean) => sequence([
    pose(1, 0, 100), pose(1, 10_000, 900), pose(2, 0, 100), pose(2, 10_000, 900), pose(3, 0, 100), pose(3, 20_000, 900),
  ], forced);
  const at = (h: number): HpyPose => ({ h, p: 0, y: 0 });

  it.each([false, true])("没有读数的那台不参与起点计算和下发（强制 %s）", (forced) => {
    const partial = withParticipants(authored(forced), [1, 2]);
    const gate = (source: ActionSequenceConfig, live: Map<number, HpyPose>) => evaluateStartGate({
      sequence: source, objects, motors: [], telemetryByObjectId: live, nearest: false, reverse: false,
    });
    const online = new Map([[1, at(100)], [2, at(100)]]);
    expect(gate(authored(forced), online).status).not.toBe("at-start");
    const ready = gate(partial, online);
    expect(ready).toMatchObject({ status: "at-start", plan: { prepareTimeMs: 0 } });
    expect(ready.status === "at-start" && ready.plan!.members.map((member) => member.objectId)).toEqual([1, 2]);
    const compiled = compilePlcAction(partial, validation);
    expect(compiled.timelines.map((row) => row.modelId)).toEqual([1, 2]);
    expect(compiled.models.map((row) => row.deviceId)).toEqual([1, 2]);
    expect(compiled.totalDuration).toBe(20_000);
  });
});

describe("单帧", () => {
  const live = new Map<number, KeyframePose>([[1, { v1: 0 }], [2, { v1: 0 }]]);
  const shape = sequence([pose(1, 0, 3000), pose(2, 5000, 2000), pose(3, 8000, 1000)]);
  const plan = (source: ActionSequenceConfig) => planSingleFrame({ sequence: source, objects, motors: [], livePoses: live, validation });

  it("不参加的没有读数也不挡，其余按原来的时刻出发；全都不参加时不能准备", () => {
    expect(plan(shape)).toMatchObject({ status: "error", message: expect.stringContaining("景片-03") });
    const partial = plan(withParticipants(shape, [1, 2]));
    expect(partial.status === "ready" && partial.run.departures.map((row) => [row.objectId, row.departMs])).toEqual([[1, 0], [2, 5000]]);
    expect(plan(withParticipants(shape, []))).toMatchObject({ status: "error", message: "没有可以参加的模型，无法准备" });
  });

  it("多帧里引用错峰单帧：不参加的不下发，其余的时刻和全员时一样", () => {
    const parent = sequence([buildSequenceRefBlock({ ...shape, id: 9 }, { id: "ref", atMs: 30_000 })], false, 2);
    const expand = (source: ActionSequenceConfig, livePoses: ReadonlyMap<number, KeyframePose>) => {
      const result = expandStaggeredRefs({ sequence: source, objects, motors: [], livePoses });
      if (result.status === "error") throw new Error(result.message);
      return compilePlcAction(result.sequence, validation);
    };
    const full = expand(parent, new Map([...live, [3, { v1: 0 }]]));
    const partial = expand(withParticipants(parent, [1, 2]), live);
    expect(partial.models.map((row) => row.deviceId)).toEqual([1, 2]);
    expect(partial.models).toEqual(full.models.filter((row) => row.deviceId !== 3));
  });
});
