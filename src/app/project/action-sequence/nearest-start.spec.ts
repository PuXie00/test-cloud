import { describe, expect, it } from "vitest";
import { toSyncMoveStartPlan } from "@shared/csocket/sync-move-start-plan";
import { evaluateResolvedSequence } from "./evaluate-sequence";
import { nearestStartPosesAt, planNearestStart, type NearestStartPlan } from "./nearest-start";
import { resolveActionSequence } from "./resolve-sequence";
import { MOTION_DEFAULTS } from "@/app/project/configuration-rules";
import type { ActionSequenceConfig } from "./types";
import {
  fixtureCurrent,
  fixtureNonforcedSequence,
  fixtureObjects,
  fixtureSequence,
  multiPointFixture,
  singlePointFixture,
} from "./nearest-start.fixture";
import type { HpyPose } from "./nearest-start-motion";

const telemetry = new Map(
  Object.entries(fixtureCurrent).map(([id, pose]) => [Number(id), { h: pose.v1, p: pose.v2, y: pose.v3 }]),
);

/**
 * 未设置序列过渡时按搭建默认速度准备。强制各轴独立到位，等全部停稳后开始运行。
 */
const plan = (options: { forced: boolean; nearest: boolean; reverse: boolean; loop?: boolean }) =>
  planNearestStart({
    resolved: resolveActionSequence(fixtureSequence(options.forced, options.loop ?? false)),
    objects: fixtureObjects(),
    motors: [],
    telemetryByObjectId: telemetry,
    forced: options.forced,
    nearest: options.nearest,
    reverse: options.reverse,
    loopCount: options.loop ? 0 : 1,
  });

const memberOf = (result: NearestStartPlan, objectId: number) =>
  result.members.find((member) => member.objectId === objectId)!;

const moveOf = (result: NearestStartPlan, objectId: number, axis: "v1" | "v2" | "v3") =>
  memberOf(result, objectId).axes.find((move) => move.axis === axis);

describe("planNearestStart", () => {
  it("waits for the last member after each forced move finishes at its own rate", () => {
    const forced = true;
    const result = plan({ forced, nearest: false, reverse: false });
    expect(result).toMatchObject({ forced, nearest: false, direction: 1, startMode: "boundary", targetFrameMs: 0 });
    expect(result.transitionSec).toBeCloseTo(4.4, 12);
    expect(result.prepareTimeMs).toBe(4400);
    expect(result.loopCount).toBe(1);
    expect(result.motorLimitScale).toBe(1);
    expect(moveOf(result, 1, "v1")).toMatchObject({ from: 120, to: 0 });
    expect(moveOf(result, 1, "v1")!.velocity).toBeCloseTo(50, 9);
    expect(moveOf(result, 1, "v1")!.acceleration).toBeCloseTo(25, 9);
    expect(moveOf(result, 3, "v2")!.velocity).toBeCloseTo(2, 12);
    expect(moveOf(result, 4, "v3")!.acceleration).toBeCloseTo(0.7, 12);
    expect(memberOf(result, 1).waitSec).toBe(0);
    expect(memberOf(result, 3).arrivalSec).toBeCloseTo(2 * Math.sqrt(50 / 25), 12);
    expect(memberOf(result, 4).arrivalSec).toBeCloseTo(2 * Math.sqrt(80 / 25), 12);
    for (const member of result.members) {
      expect(member.arrivalSec + member.waitSec).toBeCloseTo(result.transitionSec, 12);
      for (const move of member.axes) expect(move.deceleration).toBe(move.acceleration);
    }
  });

  it("joins the last frame at the default speed cap", () => {
    const result = plan({ forced: true, nearest: false, reverse: true });
    expect(result.targetFrameMs).toBe(16000);
    expect(result.direction).toBe(-1);
    expect(result.transitionSec).toBeCloseTo(26.4, 11);
    expect(result.prepareTimeMs).toBe(26400);
    expect(result.motorLimitScale).toBe(1);
    expect(memberOf(result, 4).target.v1).toBeCloseTo(2300, 9);
    expect(memberOf(result, 4).target.v3).toBeCloseTo(15, 9);
    expect(moveOf(result, 4, "v1")!.velocity).toBeCloseTo(50, 9);
  });

  it("searches the nearest forced frame at 100ms then 10ms", () => {
    const result = plan({ forced: true, nearest: true, reverse: false });
    expect(result.startMode).toBe("nearest");
    expect(result.targetFrameMs).toBe(1040);
    expect(result.transitionSec).toBeCloseTo(2.0044395171163867, 12);
    expect(result.prepareTimeMs).toBe(2005);
    expect(memberOf(result, 1).target.v1).toBeCloseTo(100, 9);
    expect(memberOf(result, 4).target.v3).toBeCloseTo(-0.689795918367347, 9);
    expect(moveOf(result, 3, "v1")!.acceleration).toBeCloseTo(25, 9);
  });

  it("runs once when a looping curve does not close", () => {
    expect(plan({ forced: true, nearest: false, reverse: false, loop: true }).loopCount).toBe(1);
  });

  it("reports a member whose motors cannot move", () => {
    const [single] = fixtureObjects();
    expect(() =>
      planNearestStart({
        resolved: resolveActionSequence(fixtureSequence(false)),
        objects: [{ ...single!, maxAxisVelocity: 0 }, ...fixtureObjects().slice(1)],
        motors: [],
        telemetryByObjectId: telemetry,
        forced: false,
        nearest: false,
        reverse: false,
        loopCount: 1,
      }),
    ).toThrow("模型1的最大电机速度必须大于0");
  });
});

describe("nearestStartPosesAt", () => {
  it("moves every member from the current pose to the target in the shared time", () => {
    const result = plan({ forced: true, nearest: false, reverse: false });
    expect(nearestStartPosesAt(result, 0).get(1)).toEqual({ v1: 120, v2: 0, v3: 0 });
    const end = result.transitionSec * 1000;
    expect(nearestStartPosesAt(result, end).get(1)!.v1).toBeCloseTo(0, 6);
    expect(nearestStartPosesAt(result, end).get(3)!.v1).toBeCloseTo(1000, 6);
    const mid = nearestStartPosesAt(result, end / 2).get(1)!.v1;
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(120);
  });
});

describe("planNearestStart（非强制）", () => {
  const nonforced = (options: {
    nearest: boolean;
    reverse: boolean;
    referenceFrameMs?: number;
    telemetry?: ReadonlyMap<number, HpyPose>;
  }) =>
    planNearestStart({
      resolved: resolveActionSequence(fixtureNonforcedSequence()),
      objects: fixtureObjects(),
      motors: [],
      telemetryByObjectId: options.telemetry ?? telemetry,
      forced: false,
      nearest: options.nearest,
      reverse: options.reverse,
      loopCount: 1,
      ...(options.referenceFrameMs !== undefined ? { referenceFrameMs: options.referenceFrameMs } : {}),
    });

  /** 过渡结束时（按实际准备 Move 回放）各轴离接入点不超过算法的核对容差 */
  const expectJoined = (result: NearestStartPlan) => {
    const end = nearestStartPosesAt(result, result.transitionSec * 1000);
    for (const member of result.members) {
      for (const axis of ["v1", "v2", "v3"] as const) {
        expect(Math.abs(end.get(member.objectId)![axis] - member.target[axis])).toBeLessThanOrEqual(0.05);
      }
    }
  };

  it("sends one move per axis for every member at GO and reaches the start together", () => {
    const result = nonforced({ nearest: false, reverse: false });
    expect(result).toMatchObject({
      forced: false,
      startMode: "boundary",
      direction: 1,
      targetFrameMs: 0,
      motorLimitScale: null,
      loopCount: 1,
    });
    expect(result.prepareTimeMs).toBe(Math.ceil(result.transitionSec * 1000));
    for (const member of result.members) {
      expect(member.axes.map((move) => move.axis)).toEqual(["v1", "v2", "v3"]);
      const object = fixtureObjects().find((item) => item.id === member.objectId)!;
      for (const move of member.axes) {
        expect(move.joinVelocity).toBe(0);
        if (object.enabledVirtualAxes.includes(move.axis)) {
          expect(move.entryMove!.vel).toBeGreaterThan(0);
        } else {
          // 设备没有的轴（单点物体的 P/Y）：pos 为实时值、速度 0，不下发
          expect(move.entryMove).toEqual({ pos: move.from, vel: 0, accVel: 0, decVel: 0 });
        }
      }
    }
    expect(memberOf(result, 1).axes.filter((move) => move.entryMove!.vel === 0).map((move) => move.axis)).toEqual([
      "v2",
      "v3",
    ]);
    expect(memberOf(result, 1).target.v1).toBe(0);
    expect(memberOf(result, 3).target.v1).toBe(1000);
    expectJoined(result);
  });

  it("falls back to the action boundary when the stopped group cannot join at speed", () => {
    const resolved = resolveActionSequence(fixtureNonforcedSequence());
    const stopped = new Map(
      [...evaluateResolvedSequence(resolved, 10000)].map(([id, pose]) => [id, { h: pose.v1, p: pose.v2, y: pose.v3 }]),
    );
    const result = nonforced({ nearest: true, reverse: false, referenceFrameMs: 10000, telemetry: stopped });
    expect(result.startMode).toBe("nearest");
    expect(result.targetFrameMs).toBe(0);
    expect(result.prepareTimeMs).toBe(24273);
    expect(result.members.every((member) => member.axes.every((move) => move.joinVelocity === 0))).toBe(true);
    expectJoined(result);
  });

  it("names the original move that is beyond the device capability", () => {
    // 原夹具物体 4 的 Y 速度 3.9°/s 超出最大 3°/s
    expect(() =>
      planNearestStart({
        resolved: resolveActionSequence(fixtureSequence(false)),
        objects: fixtureObjects(),
        motors: [],
        telemetryByObjectId: telemetry,
        forced: false,
        nearest: false,
        reverse: false,
        loopCount: 1,
      }),
    ).toThrow(/^起点无法接入：模型4 Y原帧表.*vel=3\.9超过最大能力3/);
  });

  it.each([
    { reverse: false, from: 200, stopped: 1400, frame: 1500, join: 210, speed: 100, goal: 420 },
    { reverse: true, from: 320, stopped: 2600, frame: 2500, join: 310, speed: -100, goal: 100 },
  ])("带速接入预览停在交接位置，主控收到后续停车目标（反向 $reverse）", ({ reverse, from, stopped, frame, join, speed, goal }) => {
    const resolved = resolveActionSequence({
      id: 1, name: "带速接入", trajectoryMode: false, segments: [],
      blocks: [
        { id: "a", kind: "pose", objectId: 1, atMs: 0, pose: { v1: 100 } },
        { id: "b", kind: "pose", objectId: 1, atMs: 4000, pose: { v1: 420 } },
      ],
    });
    const result = planNearestStart({
      resolved, objects: [singlePointFixture()], motors: [], reverse,
      telemetryByObjectId: new Map([[1, { h: from, p: 0, y: 0 }]]),
      forced: false, nearest: true, referenceFrameMs: stopped, loopCount: 1,
    });
    expect(result).toMatchObject({ targetFrameMs: frame, prepareTimeMs: 200 });
    expect(moveOf(result, 1, "v1")).toMatchObject({ from, to: join, joinVelocity: speed });
    expect(nearestStartPosesAt(result, 200).get(1)!.v1).toBeCloseTo(join, 9);
    const wire = toSyncMoveStartPlan(result);
    expect(wire).toMatchObject({ direction: !reverse, targetFrameMs: frame, transitionSec: 200 });
    expect(wire.modelList[0]!.virtualAxis[0]).toEqual({ pos: goal, dir: 0, vel: 100, accVel: 500, decVel: 125 });
  });

  it("多级升降在有效分段点按比例减速，准备和预览使用相同的过点时间", () => {
    const resolved = resolveActionSequence({
      id: 1, name: "多级升降", trajectoryMode: false, segments: [],
      blocks: [
        { id: "a", kind: "pose", objectId: 1, atMs: 0, pose: { v1: 1000 } },
        { id: "b", kind: "pose", objectId: 1, atMs: 4000, pose: { v1: 1500 } },
      ],
    });
    const result = planNearestStart({
      resolved, motors: [], reverse: false, forced: false, nearest: false, loopCount: 1,
      objects: [{
        ...singlePointFixture(), controlType: 3,
        multiLevel: { adjustDistances: [0, 500, 9000], decelerationRatio: 50 },
      }],
      telemetryByObjectId: new Map([[1, { h: 0, p: 0, y: 0 }]]),
    });
    expect(result.prepareTimeMs).toBe(22500);
    expect(moveOf(result, 1, "v1")!.stages).toEqual({ points: [500], ratio: 50 });
    expect(nearestStartPosesAt(result, 11250).get(1)!.v1).toBeCloseTo(500, 9);
    expect(nearestStartPosesAt(result, 22500).get(1)!.v1).toBeCloseTo(1000, 9);
    expect(toSyncMoveStartPlan(result).modelList[0]!.virtualAxis[0]).toEqual({
      pos: 1000, dir: 0, vel: 50, accVel: 25, decVel: 25,
    });
  });

  it("does not widen a model's stroke to include an out-of-range reading", () => {
    const below = new Map(telemetry);
    below.set(1, { h: -0.5, p: 0, y: 0 });
    expect(() => nonforced({ nearest: false, reverse: false, telemetry: below })).toThrow(/起点无法接入/);
  });
});

describe("无极旋转（模型 4）", () => {
  // 转台：周期 360°（没绑电机时按一圈），软行程 0~360°；停在 355°，动作从 5° 转到 90°
  const turntable = {
    ...singlePointFixture(),
    id: 7,
    name: "转台",
    controlType: 4 as const,
    maxAxisVelocity: 60,
    motionParams: { h: { ...MOTION_DEFAULTS.rotation } },
  };
  const sequenceOf = (trajectoryMode: boolean): ActionSequenceConfig => ({
    id: 70,
    name: "转台",
    trajectoryMode,
    blocks: [
      { id: "r0", kind: "pose", objectId: 7, atMs: 0, pose: { v1: 5 }, passSpeeds: { v1: 0, v2: 0, v3: 0 } },
      { id: "r1", kind: "pose", objectId: 7, atMs: 4000, pose: { v1: 90 }, passSpeeds: { v1: 0, v2: 0, v3: 0 } },
    ],
    segments: [],
  });
  const start = (forced: boolean, h = 355, maxAngle = 360) =>
    planNearestStart({
      resolved: resolveActionSequence(sequenceOf(forced)),
      objects: [{ ...turntable, motionParams: { h: { ...MOTION_DEFAULTS.rotation, maxAngle } } }],
      motors: [],
      telemetryByObjectId: new Map([[7, { h, p: 0, y: 0 }]]),
      forced,
      nearest: false,
      reverse: false,
      loopCount: 1,
    });

  it.each([true, false])("turns the short way across zero to the first frame (forced %s)", (forced) => {
    const result = start(forced);
    expect(result.targetFrameMs).toBe(0);
    // 355° → 5° 正转 10°，不是反转 350°
    expect(memberOf(result, 7).target.v1).toBeCloseTo(365, 6);
    expect(moveOf(result, 7, "v1")).toMatchObject({ from: 355 });
    expect(moveOf(result, 7, "v1")!.to).toBeCloseTo(365, 6);
    if (!forced) expect(moveOf(result, 7, "v1")!.entryMove!.pos).toBe(5);
    const end = result.transitionSec * 1000;
    const mid = nearestStartPosesAt(result, end / 2).get(7)!.v1;
    expect(mid).toBeGreaterThan(355);
    expect(mid).toBeLessThan(365);
    expect(nearestStartPosesAt(result, end).get(7)!.v1).toBeCloseTo(365, 1);
  });

  it("非强制原表允许转台连续跨零，反向从 370° 的等效姿态接入", () => {
    const sequence = sequenceOf(false);
    sequence.blocks = [
      { id: "r0", kind: "pose", objectId: 7, atMs: 0, pose: { v1: 350 } },
      { id: "r1", kind: "pose", objectId: 7, atMs: 4000, pose: { v1: 370 } },
    ];
    const input = {
      resolved: resolveActionSequence(sequence), objects: [turntable], motors: [],
      telemetryByObjectId: new Map([[7, { h: 355, p: 0, y: 0 }]]),
      forced: false, nearest: false, loopCount: 1,
    };
    expect(planNearestStart({ ...input, reverse: false }).targetFrameMs).toBe(0);
    const reverse = planNearestStart({ ...input, reverse: true });
    expect(moveOf(reverse, 7, "v1")).toMatchObject({ from: 355, to: 370, entryMove: { pos: 10 } });
  });

  it.each([true, false])("720° 行程从 355° 到 5° 按 720° 周期选最短路径（强制 %s）", (forced) => {
    const result = start(forced, 355, 720);
    expect(moveOf(result, 7, "v1")).toMatchObject({ from: 355, to: 5, period: 720 });
    expect(nearestStartPosesAt(result, result.prepareTimeMs).get(7)!.v1).toBeCloseTo(5, 6);
  });

  // 715° 在两个行程周期下都正转 10° 到达 5° 的等效位置。
  it.each([
    [true, 360],
    [false, 360],
    [true, 720],
    [false, 720],
  ])("starts from a raw reading past one turn (forced %s, stroke 0~%s)", (forced, maxAngle) => {
    const result = start(forced, 715, maxAngle);
    // 预览从实时读数 715° 出发，正转 10° 到 725°（≡5°）
    expect(moveOf(result, 7, "v1")).toMatchObject({ from: 715 });
    expect(moveOf(result, 7, "v1")!.to).toBeCloseTo(725, 6);
    expect(memberOf(result, 7).from.v1).toBe(715);
    if (!forced) expect(moveOf(result, 7, "v1")!.entryMove!.pos).toBe(5);
    expect(nearestStartPosesAt(result, 0).get(7)!.v1).toBeCloseTo(715, 6);
    expect(nearestStartPosesAt(result, result.transitionSec * 1000).get(7)!.v1).toBeCloseTo(725, 1);
  });
});

describe("多点摆 Y 轴", () => {
  it.each([true, false])("整圈行程从 352° 跨零到 2°，按连续读数预览（强制 %s）", (forced) => {
    const object = multiPointFixture();
    const resolved = resolveActionSequence({
      id: 1, name: "转向", trajectoryMode: forced, segments: [],
      blocks: [
        { id: "a", kind: "pose", objectId: 4, atMs: 0, pose: { v1: 1000, v2: 0, v3: 2 } },
        { id: "b", kind: "pose", objectId: 4, atMs: 4000, pose: { v1: 1000, v2: 0, v3: 8 } },
      ],
    });
    object.motionParams.y = { ...object.motionParams.y!, minAngle: 0, maxAngle: 360 };
    const result = planNearestStart({
      resolved, objects: [object], motors: [], forced, reverse: false, nearest: false, loopCount: 1,
      telemetryByObjectId: new Map([[4, { h: 1000, p: 0, y: 352 }]]),
    });
    expect(result.prepareTimeMs).toBe(7858);
    expect(moveOf(result, 4, "v3")).toMatchObject({ from: 352, to: 362, period: 360 });
    if (!forced) expect(toSyncMoveStartPlan(result).modelList[0]!.virtualAxis[2]!.pos).toBe(2);
    expect(nearestStartPosesAt(result, result.prepareTimeMs).get(4)!.v3).toBeCloseTo(362, 6);
  });
});
