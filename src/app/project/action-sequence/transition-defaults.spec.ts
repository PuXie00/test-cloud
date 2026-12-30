import { describe, expect, it } from "vitest";
import { toActionPrepareDevices } from "@shared/csocket/action-sync-prepare";
import { toSyncMoveStartPlan } from "@shared/csocket/sync-move-start-plan";
import { buildAlgorithmModels } from "./algorithm-models";
import { evaluateStartGate } from "./initial-pose-gate";
import { fourPointFixture, singlePointFixture } from "./nearest-start.fixture";
import { planNearestStart } from "./nearest-start";
import { resolveActionSequence } from "./resolve-sequence";
import { canSetTransitionDefaults, transitionDefaultsFor, withTransitionDefaults } from "./transition-defaults";
import type { ActionSequenceConfig } from "./types";

const rates = { speed: 40, acceleration: 20 };
const sequenceFor = (trajectoryMode: boolean): ActionSequenceConfig => ({
  id: 9,
  name: "接入",
  trajectoryMode,
  blocks: [
    { kind: "pose", id: "start", objectId: 1, atMs: 0, pose: { v1: 1000 } },
    { kind: "pose", id: "end", objectId: 1, atMs: 4000, pose: { v1: 1500 } },
  ],
  segments: [],
});

const source = () => ({
  objects: [singlePointFixture()],
  motors: [],
  telemetryByObjectId: new Map([[1, { h: 800, p: 0, y: 0 }]]),
});

describe("起始位姿默认过渡", () => {
  it("同一序列按物体、按全部位姿判断，后续设为常数的轴也算受控", () => {
    const a = { ...fourPointFixture(), id: 1 };
    const b = fourPointFixture();
    const sequence = sequenceFor(true);
    sequence.blocks.push(
      { kind: "pose", id: "b1", objectId: b.id, atMs: 500, pose: { v1: 1000 } },
      { kind: "pose", id: "b2", objectId: b.id, atMs: 4000, pose: { v1: 1500, v2: 0 } },
    );
    const resolved = resolveActionSequence(sequence);
    expect(canSetTransitionDefaults(resolved, a)).toBe(true);
    expect(canSetTransitionDefaults(resolved, b)).toBe(false);
    expect(canSetTransitionDefaults(resolved, { id: b.id, enabledVirtualAxes: ["v2"] })).toBe(false);
    expect(canSetTransitionDefaults(resolved, { id: 99, enabledVirtualAxes: ["v1"] })).toBe(false);
  });

  it("显示搭建默认值，单独重置不影响其它物体和原序列", () => {
    const sequence = sequenceFor(true);
    const object = singlePointFixture();
    expect(transitionDefaultsFor(object, [])).toEqual({
      defaults: { speed: 50, acceleration: 25 },
      limits: { speed: 500, acceleration: 500 },
    });
    const first = withTransitionDefaults(sequence, 1, rates);
    const both = withTransitionDefaults(first, 3, { speed: 100, acceleration: 150 });
    expect(withTransitionDefaults(both, 3, undefined)).toEqual(first);
    expect(withTransitionDefaults(first, 1, undefined)).toEqual(sequence);
    expect(sequence.transitionDefaultsByObject).toBeUndefined();
    expect(first.transitionDefaultsByObject).toEqual({ 1: rates });
  });

  it.each([true, false])("仅准备段使用配置，原动作可快于过渡，指令沿用规划结果（强制 %s）", (forced) => {
    const sequence = withTransitionDefaults(sequenceFor(forced), 1, rates);
    const input = { ...source(), sequence, reverse: false, nearest: true };
    const gate = evaluateStartGate(input);
    if (gate.status !== "transition") throw new Error(JSON.stringify(gate));
    const { plan } = gate;
    expect(plan.targetFrameMs).toBe(0);
    expect(plan.transitionSec).toBeCloseTo(7);
    const move = plan.members[0]!.axes[0]!;
    expect(move).toMatchObject({ velocity: 40, acceleration: 20, deceleration: 20 });
    if (forced) {
      expect(toActionPrepareDevices(plan, [1])[0]).toMatchObject({ velocityH: 40, accelerationH: 20 });
    } else {
      expect(toSyncMoveStartPlan(plan).modelList[0]!.virtualAxis[0]).toEqual({
        pos: 1000, dir: 0, vel: 40, accVel: 20, decVel: 20,
      });
    }
    const { models } = buildAlgorithmModels({ ...input, resolved: resolveActionSequence(sequence) });
    expect(models[0]).toMatchObject({
      max_velocity_HPY: [500, 0, 0],
      max_acceleration_HPY: [500, 0, 0],
      default_velocity_HPY: [50, 0, 0],
      default_acceleration_HPY: [25, 0, 0],
    });
    expect(evaluateStartGate({ ...input, nearest: false })).toEqual(
      evaluateStartGate({ ...input, sequence: sequenceFor(forced), nearest: false }),
    );
  });

  it.each([true, false])("之前保存的配置在启用其它轴后不再生效（强制 %s）", (forced) => {
    const sequence = sequenceFor(forced);
    const object = { ...fourPointFixture(), id: 1 };
    for (const block of sequence.blocks) {
      if (block.kind === "pose") block.pose.v2 = 0;
    }
    const input = {
      ...source(), objects: [object], resolved: resolveActionSequence(sequence),
      forced, nearest: false, reverse: false, loopCount: 1,
    };
    expect(planNearestStart({ ...input, transitionDefaultsByObject: { 1: rates } })).toEqual(planNearestStart(input));
  });

  it("强制就近按本次序列过渡速度选帧，重置后恢复搭建速度", () => {
    const sequence = sequenceFor(true);
    sequence.blocks.push(
      { kind: "pose", id: "b1", objectId: 2, atMs: 0, pose: { v1: 1000 } },
      { kind: "pose", id: "b2", objectId: 2, atMs: 4000, pose: { v1: 1500 } },
    );
    const input = {
      objects: [singlePointFixture(), { ...singlePointFixture(), id: 2 }],
      motors: [], nearest: true, reverse: false,
      telemetryByObjectId: new Map([[1, { h: 1000, p: 0, y: 0 }], [2, { h: 1500, p: 0, y: 0 }]]),
    };
    const configured = withTransitionDefaults(sequence, 1, { speed: 30, acceleration: 20 });
    // 两台同速时选中点。第一台用 30，第二台用 50 时，在 187.5 / 30 = 312.5 / 50 处相交。
    expect(evaluateStartGate({ ...input, sequence })).toMatchObject({ plan: { targetFrameMs: 2000 } });
    const gate = evaluateStartGate({ ...input, sequence: configured });
    if (gate.status !== "transition") throw new Error(JSON.stringify(gate));
    expect(gate.plan.targetFrameMs).toBe(1600);
    expect(toActionPrepareDevices(gate.plan, [1, 2]).map((row) => row.velocityH)).toEqual([30, 50]);
    expect(evaluateStartGate({ ...input, sequence: withTransitionDefaults(configured, 1, undefined) }))
      .toEqual(evaluateStartGate({ ...input, sequence }));
  });

  it("非强制同时准备时，未配置的物体仍可按原能力接入", () => {
    const sequence = sequenceFor(false);
    sequence.blocks.push(
      { kind: "pose", id: "b1", objectId: 2, atMs: 0, pose: { v1: 1000 } },
      { kind: "pose", id: "b2", objectId: 2, atMs: 4000, pose: { v1: 1500 } },
    );
    const input = source();
    input.objects.push({ ...singlePointFixture(), id: 2 });
    input.telemetryByObjectId.set(2, { h: 0, p: 0, y: 0 });
    const gate = evaluateStartGate({
      ...input, sequence: withTransitionDefaults(sequence, 1, rates),
      nearestEnabled: true, nearest: false, reverse: false,
    });
    if (gate.status !== "transition") throw new Error(JSON.stringify(gate));
    const [a, b] = gate.plan.members;
    expect(a!.axes[0]!.velocity).toBeLessThanOrEqual(rates.speed);
    expect(b!.axes[0]!.velocity).toBeGreaterThan(50);
  });

  it("非强制原动作超过设备上限时仍拒绝从起点接入", () => {
    const sequence = sequenceFor(false);
    const end = sequence.blocks[1]!;
    if (end.kind === "pose") end.atMs = 500;
    expect(() => planNearestStart({
      ...source(), resolved: resolveActionSequence(sequence),
      forced: false, nearest: false, reverse: false, loopCount: 1,
      transitionDefaultsByObject: { 1: rates },
    })).toThrow(/原帧表.*超过最大能力/);
  });

  it.each([true, false])("搭建上限调低后按当前上限准备，保留原设置（强制 %s）", (forced) => {
    const sequence = sequenceFor(forced);
    const input = {
      ...source(), resolved: resolveActionSequence(sequence),
      forced, nearest: false, reverse: false, loopCount: 1,
    };
    const saved = { 1: { speed: 700, acceleration: 800 } };
    const limited = { 1: { speed: 500, acceleration: 500 } };
    expect(planNearestStart({ ...input, transitionDefaultsByObject: saved })).toEqual(
      planNearestStart({ ...input, transitionDefaultsByObject: limited }),
    );
    expect(saved[1]).toEqual({ speed: 700, acceleration: 800 });
  });

  it.each([true, false])("多轴模型仅使用虚轴 1 时，指定中间帧也能使用默认过渡（强制 %s）", (forced) => {
    const sequence = sequenceFor(forced);
    sequence.blocks.push({ kind: "pose", id: "last", objectId: 1, atMs: 8000, pose: { v1: 1000 } });
    const gate = evaluateStartGate({
      ...source(), objects: [{ ...fourPointFixture(), id: 1 }],
      sequence: withTransitionDefaults(sequence, 1, rates),
      nearest: true, reverse: false, specifiedFrameMs: 4000,
    });
    if (gate.status !== "transition") throw new Error(JSON.stringify(gate));
    expect(gate.plan.targetFrameMs).toBe(4000);
    expect(gate.plan.members[0]!.axes[0]).toMatchObject({
      axis: "v1", to: 1500, velocity: 40, acceleration: 20, deceleration: 20,
    });
  });
});
