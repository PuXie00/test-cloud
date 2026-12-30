import { toSyncMoveStartPlan, type SyncMoveVirtualAxis } from "@shared/csocket/sync-move-start-plan";
import { describe, expect, it } from "vitest";
import { MOTION_DEFAULTS } from "../configuration-rules";
import { sequenceValidationContextFromSetup } from "../project-motion-readiness";
import { shortestTurn, turnCommandTravel, wrapTurn, type RotaryApproach } from "../rotary-travel";
import { compilePlcAction } from "./compile-plc-action";
import { evaluateResolvedSequence } from "./evaluate-sequence";
import { evaluateStartGate } from "./initial-pose-gate";
import { nearestStartPosesAt, type NearestStartPlan } from "./nearest-start";
import { multiPointFixture, singlePointFixture } from "./nearest-start.fixture";
import { toActionDataSaveItems } from "./plc-action-payload";
import { reconcileSegmentConfigs, resolveActionSequence } from "./resolve-sequence";
import { rotaryAxesOfSetup, withRotaryApproaches } from "./rotary-approach";
import { evaluateSequenceSpeedRange } from "./sequence-speed-range";
import { planSingleFrame } from "./single-frame";
import type { ActionSequenceConfig, PoseBlock } from "./types";

/** 按约定模拟 C++ 取帧、PLC 算转角，看实际转的和曲线是不是一样 */

const TABLE = 5;
const SWING = 4;
const swing = multiPointFixture();
const objects = [
  { ...swing, motionParams: { ...swing.motionParams, y: { ...MOTION_DEFAULTS.yawY } } },
  {
    ...singlePointFixture(), id: TABLE, name: "转台", controlType: 4 as const,
    motionParams: { h: { ...MOTION_DEFAULTS.rotation, speed: 30 } },
  },
];
const validation = sequenceValidationContextFromSetup({ setup: { controlledObjects: objects, motors: [] } } as never);

const turn = (id: string, atMs: number, v1: number, approach?: RotaryApproach, extra: Partial<PoseBlock> = {}): PoseBlock =>
  ({ id, kind: "pose", objectId: TABLE, atMs, pose: { v1 }, ...(approach ? { approach: { v1: approach } } : {}), ...extra });
const sequenceOf = (blocks: PoseBlock[], trajectoryMode = false): ActionSequenceConfig => {
  const authored = withRotaryApproaches(
    { id: 1, name: "转", trajectoryMode, blocks, segments: [] }, rotaryAxesOfSetup({ controlledObjects: objects }),
  );
  return { ...authored, segments: reconcileSegmentConfigs(resolveActionSequence(authored).segments, []) };
};

const telemetry = (angle: number) =>
  new Map([[TABLE, { h: angle, p: 0, y: 0 }], [SWING, { h: 1000, p: 0, y: angle }]]);

type Start = { from: number; reverse?: boolean; atMs?: number; nearest?: boolean };

const gateOf = (sequence: ActionSequenceConfig, { from, reverse = false, atMs, nearest = false }: Start) => evaluateStartGate({
  sequence, objects, motors: [], nearest, reverse, telemetryByObjectId: telemetry(from),
  ...(atMs === undefined ? {} : { specifiedFrameMs: atMs }),
});
const planOf = (sequence: ActionSequenceConfig, start: Start): NearestStartPlan => {
  const gate = gateOf(sequence, start);
  if (gate.status === "error") throw new Error(gate.message);
  return gate.plan;
};

/** 按约定跑一遍：准备 Move → 接入帧补发 → 逐帧。返回实际累计转角，以及和曲线差最多的角度 */
const play = (sequence: ActionSequenceConfig, start: Start, objectId = TABLE, axis: "v1" | "v3" = "v1") => {
  const { from, reverse = false } = start;
  const index = axis === "v1" ? 0 : 2;
  const plan = planOf(sequence, start);
  const wire = toSyncMoveStartPlan({ ...plan, members: plan.members });
  const resolved = resolveActionSequence(sequence);
  const compiled = compilePlcAction(sequence, validation, reverse).models.find((model) => model.deviceId === objectId)!;
  const step = reverse ? -1 : 1;
  // C++ 在每一帧取下一帧（反向为上一帧）的 move
  const frames = reverse ? [...compiled.timeBlockList].reverse() : compiled.timeBlockList;
  const issues = frames.slice(1).flatMap((frame, i) => {
    const move = frame.virtualAxis[index]!;
    return move.vel > 0 ? [{ atMs: frames[i]!.time, move }] : [];
  });

  let position = from;
  let speed = 0;
  let end = from;
  let sign = 1;
  let rates = { vel: 0, accVel: 1, decVel: 1 };
  const begin = (move: SyncMoveVirtualAxis) => {
    const travel = turnCommandTravel(position, { direction: move.dir, position: move.pos });
    end = position + travel;
    sign = travel < 0 ? -1 : 1;
    rates = move;
  };
  const tick = () => {
    const left = sign * (end - position);
    const limit = Math.sqrt(Math.max(0, 2 * rates.decVel * left));
    const next = Math.min(limit, speed > rates.vel
      ? Math.max(rates.vel, speed - rates.decVel / 1000) : Math.min(rates.vel, speed + rates.accVel / 1000));
    position += sign * Math.min(left, (speed + next) / 2000);
    speed = next;
  };

  const prepare = wire.modelList.find((model) => model.deviceId === objectId)!.virtualAxis[index]!;
  if (prepare.vel > 0) begin(prepare);
  for (let ms = 0; ms < wire.transitionSec; ms += 1) tick();

  const entry = wire.targetFrameMs;
  const past = issues.filter(({ atMs }) => step * (atMs - entry) <= 0);
  const resume = past[past.length - 1];
  if (resume) {
    if (step * (resume.atMs - entry) === 0 && resume.move.passVel === 0) begin(resume.move);
    else rates = resume.move;
  }
  const last = reverse ? 0 : resolved.totalMs;
  let worst = 0;
  for (let ms = entry; step * (last - ms) > 0; ms += step) {
    const due = ms === entry ? undefined : issues.find(({ atMs }) => Math.round(atMs) === ms);
    if (due) {
      if (due.move.passVel === 0) begin(due.move);
      else rates = due.move;
    }
    tick();
    const expected = evaluateResolvedSequence(resolved, ms + step).get(objectId)![axis];
    worst = Math.max(worst, Math.abs(shortestTurn(expected, position)));
  }
  return { travel: position - from, worst, wire, prepare, issues, plan };
};

/** 0 → 810°，22.5°/s，前后各变速 9 s */
const TWO_TURNS = () => sequenceOf([turn("a", 0, 0), turn("b", 45_000, 90, { direction: 1, turns: 2 })]);
/** TWO_TURNS 匀速段里转到 total 度的时刻 */
const cruiseMs = (total: number) => 9000 + ((total - 101.25) / 22.5) * 1000;

describe("非强制", () => {
  it("帧表写方向和带圈数的目标，静止的帧方向为 0", () => {
    const [first, second] = compilePlcAction(TWO_TURNS(), validation).models[0]!.timeBlockList;
    expect(first!.virtualAxis[0]).toEqual({ pos: 0, dir: 0, vel: 0, accVel: 0, decVel: 0, passVel: 0 });
    expect(second!.virtualAxis[0]).toMatchObject({ pos: 810, dir: 1, passVel: 0 });
    const back = compilePlcAction(TWO_TURNS(), validation, true).models[0]!.timeBlockList;
    expect(back[0]!.virtualAxis[0]).toMatchObject({ pos: 720, dir: 2 });
  });

  it("从头走：长弧、多圈、倒转，读数差 0.05° 也不会多转或少转", () => {
    const travel = (approach: RotaryApproach, from: number, start = 0) =>
      play(sequenceOf([turn("a", 0, start), turn("b", 60_000, 90, approach)]), { from });
    for (const jitter of [-0.05, 0, 0.05]) {
      const from = wrapTurn(jitter);
      expect(travel({ direction: 1, turns: 2 }, from).travel).toBeCloseTo(810 - jitter, 1);
      expect(travel({ direction: -1 }, from).travel).toBeCloseTo(-270 - jitter, 1);
      expect(travel({ direction: 1, turns: 1 }, 90 + jitter, 90).travel).toBeCloseTo(360 - jitter, 1);
      expect(travel({ direction: -1, turns: 1 }, 90 + jitter, 90).travel).toBeCloseTo(-360 - jitter, 1);
    }
    expect(travel({ direction: 1, turns: 2 }, 0).worst).toBeLessThan(0.2);
  });

  it("从 500° 处带速接入：设备在 130°，一条准备 Move 走完剩下的 320°", () => {
    const sequence = TWO_TURNS();
    const resolved = resolveActionSequence(sequence);
    const atMs = Math.round(cruiseMs(500));
    const { prepare, travel, worst, plan } = play(sequence, { from: 130, atMs });
    expect(prepare).toMatchObject({ pos: 90, dir: 1 });
    expect(travel).toBeCloseTo(320, 0);
    expect(worst).toBeLessThan(0.3);
    // 预览按同一条 Move 回放，到接入帧时在曲线上
    const joined = nearestStartPosesAt(plan, plan.prepareTimeMs).get(TABLE)!.v1;
    expect(Math.abs(shortestTurn(joined, evaluateResolvedSequence(resolved, atMs).get(TABLE)!.v1))).toBeLessThan(0.1);
  });

  it("剩下不止一圈时准备 Move 带圈数；反向接入往回转", () => {
    const early = play(TWO_TURNS(), { from: 100, atMs: 10_000 });
    expect(early.prepare.dir).toBe(1);
    expect(early.prepare.pos).toBe(450);
    expect(early.travel).toBeCloseTo(710, 0);
    expect(early.worst).toBeLessThan(0.3);
    const back = play(TWO_TURNS(), { from: 160, reverse: true, atMs: Math.round(cruiseMs(500)) });
    expect(back.prepare).toMatchObject({ pos: 360, dir: 2 });
    expect(back.travel).toBeCloseTo(-520, 0);
    expect(back.worst).toBeLessThan(0.3);
  });

  it("中间不停的几段只算一次转角，途中变速不改终点", () => {
    const sequence = sequenceOf([
      turn("a", 0, 0), turn("b", 10_000, 90), turn("c", 50_000, 90, { direction: 1, turns: 2 }),
    ]);
    const { issues, travel, worst } = play(sequence, { from: 0 });
    expect(issues.length).toBeGreaterThan(1);
    expect(issues.map(({ move }) => [move.pos, move.dir])).toEqual(issues.map(() => [810, 1]));
    expect(issues.filter(({ move }) => move.passVel === 0)).toHaveLength(1);
    expect(travel).toBeCloseTo(810, 0);
    expect(worst).toBeLessThan(0.3);
  });

  it("就近接入和偏转也走得了多圈", () => {
    const nearest = play(TWO_TURNS(), { from: 200, nearest: true });
    expect(nearest.worst).toBeLessThan(0.3);
    expect(wrapTurn(200 + nearest.travel)).toBeCloseTo(90, 0);
    const yaw = (id: string, atMs: number, v3: number, approach?: RotaryApproach): PoseBlock =>
      ({ id, kind: "pose", objectId: SWING, atMs, pose: { v1: 1000, v2: 0, v3 }, ...(approach ? { approach: { v3: approach } } : {}) });
    const swinging = play(sequenceOf([yaw("a", 0, 350), yaw("b", 300_000, 10, { direction: -1, turns: 1 })]), { from: 355 }, SWING, "v3");
    expect(swinging.travel).toBeCloseTo(-5 - 700, 0);
    expect(swinging.wire.modelList[0]!.virtualAxis.map((move) => move.dir)).toEqual([0, 0, 2]);
  });

  it("差 1° 转满整圈的拦住，其它长弧、多圈都放行", () => {
    const status = (target: number, approach: RotaryApproach) =>
      gateOf(sequenceOf([turn("a", 0, 0), turn("b", 60_000, target, approach)]), { from: 0 });
    expect(status(359, { direction: 1 })).toEqual({
      status: "error", message: "「转台」有一段差 1° 转满整圈，可能多转或少转一圈，请把目标改开 1°",
    });
    expect(status(270, { direction: 1 }).status).toBe("at-start");
    expect(status(0, { direction: 1, turns: 2 }).status).toBe("at-start");
  });

  it("单帧从实机位置按方向和圈数走", () => {
    const single: ActionSequenceConfig = sequenceOf([turn("a", 0, 90, { direction: -1, turns: 1 })]);
    const planned = planSingleFrame({ sequence: single, objects, motors: [], livePoses: new Map([[TABLE, { v1: 359.97 }]]) });
    if (planned.status !== "ready") throw new Error("应能准备");
    const move = compilePlcAction(planned.run.sequence, validation).models[0]!.timeBlockList[1]!.virtualAxis[0]!;
    expect(move).toMatchObject({ pos: 450, dir: 2 });
    expect(turnCommandTravel(359.97, { direction: move.dir, position: move.pos })).toBeCloseTo(-629.97, 1);
    expect(toSyncMoveStartPlan(planned.run.startPlan).modelList[0]!.virtualAxis[0]).toMatchObject({ pos: 0, dir: 0 });
  });
});

describe("强制", () => {
  it("超过 360° 的曲线照发，在曲线上任何一处都能接入", () => {
    const sequence = sequenceOf([turn("a", 0, 0), turn("b", 60_000, 90, { direction: 1, turns: 2 })], true);
    const curve = compilePlcAction(sequence, validation).timelines[0]!.segments;
    expect(curve.at(-1)!.position).toBe(810);
    const plan = planOf(sequence, { from: 130, atMs: 40_000 });
    const target = evaluateResolvedSequence(resolveActionSequence(sequence), 40_000).get(TABLE)!.v1;
    const [axis] = plan.members[0]!.axes;
    expect(Math.abs(axis!.to - axis!.from)).toBeCloseTo(Math.abs(shortestTurn(130, target)), 3);
    const nearest = planOf(sequence, { from: 200, nearest: true });
    expect(nearest.members[0]!.axes.every((move) => Math.abs(move.to - move.from) < 1)).toBe(true);
  });

  it("跨 0° 的能准备；转满整圈的按能循环算", () => {
    expect(gateOf(sequenceOf([turn("a", 0, 350), turn("b", 4000, 10)], true), { from: 350 }).status).toBe("at-start");
    const looping = { ...sequenceOf([turn("a", 0, 0), turn("b", 60_000, 0, { direction: 1, turns: 2 })], true), loop: true };
    expect(planOf(looping, { from: 0 }).loopCount).toBe(0);
  });

  it("调速范围算得出来，强制、非强制都一样", () => {
    for (const forced of [true, false]) {
      const range = evaluateSequenceSpeedRange({
        resolved: resolveActionSequence(sequenceOf([turn("a", 0, 0), turn("b", 60_000, 90, { direction: 1, turns: 2 })], forced)),
        objects, motors: [], telemetryByObjectId: telemetry(0), forced,
      });
      expect(range.maxFactor).toBeGreaterThan(1);
    }
  });
});

it("下载的帧表原样带着方向", () => {
  const compiled = compilePlcAction(TWO_TURNS(), validation);
  const [item] = toActionDataSaveItems(compiled, 1, false);
  expect(item!.modelList[0]!.timeBlockList[1]!.virtualAxis[0]).toMatchObject({ pos: 810, dir: 1 });
});
