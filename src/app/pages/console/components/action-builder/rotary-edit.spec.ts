import { describe, expect, it } from "vitest";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import type { ActionSequenceConfig, PoseBlock } from "@/app/project/action-sequence/types";
import type { RotaryApproach } from "@/app/project/rotary-travel";
import { mirrorPoses, setTurnWay, turnBlocks, type BatchContext } from "./batch-ops";
import { turnOriginOf } from "./rotary-edit";
import { applyPoseAxisWrite, insertSpeedPoint, upsertPoseBlock, writePoseValues } from "./sequence-ops";

const pose = (id: string, atMs: number, v1: number, approach: RotaryApproach = { direction: 0 }, objectId = 1): PoseBlock =>
  ({ id, kind: "pose", objectId, atMs, pose: { v1 }, approach: { v1: approach } });
const sequenceOf = (blocks: PoseBlock[]): ActionSequenceConfig =>
  ({ id: 1, name: "转", trajectoryMode: false, blocks, segments: [] });
const angles = (sequence: ActionSequenceConfig, objectId = 1) =>
  resolveActionSequence(sequence).posesByObject.get(objectId)!.map((point) => point.pose.v1);
const blockOf = (sequence: ActionSequenceConfig, id: string) => sequence.blocks.find((block) => block.id === id) as PoseBlock;
const must = <T extends { ok: boolean }>(result: T) => {
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result as Extract<T, { ok: true }>;
};
const context: BatchContext = {
  range: () => undefined, liftSign: () => undefined, baseHeight: () => 0,
  turnSign: (objectId, axis) => (axis === "v1" ? (objectId === 2 ? -1 : 1) : undefined),
};
const twoTurns = sequenceOf([pose("a", 0, 0), pose("b", 60_000, 90, { direction: 1, turns: 2 }), pose("c", 70_000, 100)]);

describe("加减角度改的是总转角", () => {
  it("90° 再顺时针加 360° 是多转一圈，加到半圈以上不跳回短弧", () => {
    const base = sequenceOf([pose("a", 0, 0), pose("b", 9000, 90)]);
    expect(angles(must(turnBlocks(base, ["b"], "v1", 360, context)).sequence)).toEqual([0, 450]);
    const long = must(turnBlocks(base, ["b"], "v1", 180, context)).sequence;
    expect(blockOf(long, "b")).toMatchObject({ pose: { v1: 270 }, approach: { v1: { direction: 1 } } });
    expect(angles(long)).toEqual([0, 270]);
    expect(angles(must(turnBlocks(long, ["b"], "v1", -180, context)).sequence)).toEqual([0, 90]);
  });

  it("前后两个一起转，中间转多少不变；数值往反方向增大的那台，顺时针是减", () => {
    expect(angles(must(turnBlocks(twoTurns, ["a", "b"], "v1", 30, context)).sequence).slice(0, 2)).toEqual([30, 840]);
    const reversed = sequenceOf([pose("a", 0, 100, undefined, 2), pose("b", 9000, 100, undefined, 2)]);
    expect(blockOf(must(turnBlocks(reversed, ["b"], "v1", 90, context)).sequence, "b").pose.v1).toBe(10);
  });

  it("3D 里拖着转、曲线上拖值也一样连续", () => {
    const base = sequenceOf([pose("a", 0, 350), pose("b", 9000, 350)]);
    const dragged = must(writePoseValues(base, [{ blockId: "b", values: { v1: 350 + 400 } }])).sequence;
    expect(blockOf(dragged, "b")).toMatchObject({ pose: { v1: 30 }, approach: { v1: { direction: 1, turns: 1 } } });
    expect(angles(must(applyPoseAxisWrite(base, ["b"], { mode: "rel", axis: "v1", value: -20 })).sequence)).toEqual([350, 330]);
  });
});

describe("方向和圈数", () => {
  it("只改转法，目标角度不动；顺时针按每台自己的方向换", () => {
    const base = sequenceOf([pose("a", 0, 0), pose("b", 9000, 90), pose("d", 0, 0, undefined, 2), pose("e", 9000, 90, undefined, 2)]);
    const turned = must(setTurnWay(base, ["b", "e"], "v1", { way: 1 }, context)).sequence;
    expect(blockOf(turned, "b").approach).toEqual({ v1: { direction: 1 } });
    expect(blockOf(turned, "e").approach).toEqual({ v1: { direction: -1 } });
    const more = must(setTurnWay(turned, ["b"], "v1", { moreTurns: 1 }, context)).sequence;
    expect(angles(more)).toEqual([0, 450]);
    // 圈数不一样的几台各多一圈，不会被改成一样
    const each = must(setTurnWay(more, ["b", "e"], "v1", { moreTurns: 1 }, context)).sequence;
    expect([blockOf(each, "b").approach?.v1?.turns, blockOf(each, "e").approach?.v1?.turns]).toEqual([2, 1]);
  });

  it("从哪转来：上一个设了角度的位姿；第一个没有", () => {
    const resolved = resolveActionSequence(twoTurns);
    expect(turnOriginOf(resolved, blockOf(twoTurns, "a"))).toBeNull();
    expect(turnOriginOf(resolved, blockOf(twoTurns, "b"))).toEqual({ axis: "v1", from: 0, travel: 810, durationMs: 60_000 });
    expect(turnOriginOf(resolved, blockOf(twoTurns, "c"))).toMatchObject({ from: 90, travel: 10 });
  });

  it("照镜子：偏转的方向反过来，圈数不变", () => {
    const yaw = (id: string, objectId: number, v3: number, approach: RotaryApproach): PoseBlock =>
      ({ id, kind: "pose", objectId, atMs: 9000, pose: { v3 }, approach: { v3: approach } });
    const base = sequenceOf([yaw("a", 1, 30, { direction: 1, turns: 2 }), yaw("b", 2, 0, { direction: 0 })]);
    const result = must(mirrorPoses(
      base, [["a", "b"]], new Map([[1, 2], [2, 1]]), (id) => id === 2, (value) => ({ ...value, v3: 330 }), context,
    ));
    expect(blockOf(result.sequence, "b")).toMatchObject({ pose: { v3: 330 }, approach: { v3: { direction: -1, turns: 2 } } });
  });
});

describe("在多圈的中间加位姿", () => {
  it("原来的路线不变，圈数拆到前后两段", () => {
    // 60 s 从停到停转 810°，正中间是 405°，也就是 45°
    const base = sequenceOf([pose("a", 0, 0), pose("b", 60_000, 90, { direction: 1, turns: 2 })]);
    const added = must(upsertPoseBlock(base, { id: "m", kind: "pose", objectId: 1, atMs: 30_000, pose: { v1: 45 } }));
    expect(angles(added.sequence)).toEqual([0, 405, 810]);
    expect(blockOf(added.sequence, "m").approach).toEqual({ v1: { direction: 1, turns: 1 } });
    expect(angles(must(insertSpeedPoint(base, "a->b", 30_000)).sequence)).toEqual([0, 405, 810]);
  });

  it("加的位姿不在原来的曲线上，就按短弧过去", () => {
    const added = must(upsertPoseBlock(twoTurns, { id: "m", kind: "pose", objectId: 1, atMs: 30_000, pose: { v1: 200 } }));
    expect(blockOf(added.sequence, "b").approach).toEqual({ v1: { direction: 1, turns: 2 } });
    expect(angles(added.sequence)[1]! % 360).toBe(200);
  });
});
