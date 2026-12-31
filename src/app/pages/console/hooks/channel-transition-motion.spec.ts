import { describe, expect, it } from "vitest";
import { fourPointFixture, singlePointFixture } from "@/app/project/action-sequence/nearest-start.fixture";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import type { ActionSequenceConfig, AxisMotionProfiles, KeyframePose } from "@/app/project/action-sequence/types";
import { setupObjectToTimelineObject } from "@/app/project/motion-adapters";
import { createEmptyDocument } from "@/app/project/project-document-empty";
import { MOTION_DEFAULTS } from "@/app/project/configuration-rules";
import { planChannelTransition } from "../components/action-builder/channel-transition-plan";
import type { ControlledObjectSnapshot } from "../components/monitor-grid/monitor-data";
import { buildChannelMove, channelMoveArrived } from "./channel-transition-motion";

const setup = () => {
  const document = createEmptyDocument({ id: "p", name: "节目", author: "" });
  const object = singlePointFixture();
  document.setup.controlledObjects = [object];
  const sequence = (id: number, start: KeyframePose, end: KeyframePose): ActionSequenceConfig => ({
    id, name: "动作" + id, trajectoryMode: true, segments: [],
    blocks: [
      { kind: "pose", id: "a", atMs: 0, objectId: 1, pose: start },
      { kind: "pose", id: "b", atMs: 10000, objectId: 1, pose: end },
    ],
  });
  const from = sequence(1, { v1: 300 }, { v1: 100 });
  const to = sequence(2, { v1: 500 }, { v1: 900 });
  const objectOf = (id: number) =>
    setupObjectToTimelineObject(document.setup.controlledObjects.find((o) => o.id === id)!, document.setup.motors);
  return { document, objectOf, from, to, fromReverse: false, toReverse: false, snapshots: [at(100)] };
};

const rotationSetup = (from: number, to: number, maxAngle = 360) => {
  const input = setup();
  input.document.setup.controlledObjects = [{
    ...singlePointFixture(), controlType: 4, motionParams: { h: { ...MOTION_DEFAULTS.rotation, maxAngle } },
  }];
  input.document.setup.motors = [{
    id: 3, productModel: "M", plcId: 1, busNo: 0, axisType: 1, nodeAddress: null,
    controlledObjectId: 1, axisKey: "0", params: { workingStroke: 253, maxAxisVelocity: 100 },
  }];
  input.from.blocks = [{ kind: "pose", id: "a", objectId: 1, atMs: 0, pose: { v1: from } }];
  input.to.blocks = [{ kind: "pose", id: "b", objectId: 1, atMs: 0, pose: { v1: to } }];
  input.snapshots = [at(from)];
  return input;
};

const at = (h: number, id = 1, p?: number, y?: number) => ({
  positions: { h, p, y }, live: true, descriptor: { id, status: "ready" }, modelStatus: 16,
}) as ControlledObjectSnapshot;

const profiles: AxisMotionProfiles = {
  v1: { kind: "trapezoid", params: { accelMs: 1000, decelMs: 1000 } }, v2: { kind: "idle" }, v3: { kind: "idle" },
};
const config = {
  channelIndex: 0, fromEntryId: "a", toEntryId: "b", durationMs: 5000, profilesByObject: { 1: profiles },
};

describe("通道相邻动作过渡", () => {
  it("默认取搭建速度和加减速度，编辑器端点及运动指令使用相同区间", () => {
    const input = setup();
    const plan = planChannelTransition(input);
    expect(plan.issues).toEqual([]);
    expect(plan.durationMs).toBe(10000);
    expect(resolveActionSequence(plan.sequence).segments[0]).toMatchObject({
      fromPose: { v1: 100 }, toPose: { v1: 500 }, durationMs: 10000,
    });
    expect(buildChannelMove(input).items[0]).toMatchObject({
      hTargetPosition: 500, hVelocity: 50, hAcceleration: 25, hDeceleration: 25,
    });
  });

  it("手调区间优先于后一动作的默认过渡，两个条目按各自运行方向取端点", () => {
    const input = setup();
    input.to.transitionDefaultsByObject = { 1: { speed: 20, acceleration: 10 } };
    expect(planChannelTransition(input).durationMs).toBe(22000);
    expect(buildChannelMove(input).items[0]).toMatchObject({ hVelocity: 20, hAcceleration: 10 });
    const reverse = { ...input, config, fromReverse: true, toReverse: true, snapshots: [at(300)] };
    expect(planChannelTransition(reverse).objects[0]).toMatchObject({ from: { v1: 300 }, to: { v1: 900 } });
    expect(buildChannelMove(reverse).items[0]).toMatchObject({ hTargetPosition: 900, hVelocity: 150, hAcceleration: 150 });
  });

  it("同位过渡为零，无重复帧和运动指令；实位偏离后按默认参数重算", () => {
    const input = { ...setup(), config };
    input.to.blocks = [{ kind: "pose", objectId: 1, id: "next", atMs: 1200, pose: { v1: 100 } }];
    const plan = planChannelTransition(input);
    expect(plan.durationMs).toBe(0);
    expect(plan.sequence.blocks).toHaveLength(1);
    expect(buildChannelMove(input)).toMatchObject({ items: [], durationMs: 0, deviated: false });
    const changed = buildChannelMove({ ...input, snapshots: [at(500)] });
    expect(changed).toMatchObject({ deviated: true, items: [{ hVelocity: 50, hTargetPosition: 100 }] });
  });

  it("后一条新增的模型仅运行时按实位接入，未参与的轴保持实位", () => {
    const input = setup();
    input.document.setup.controlledObjects.push(fourPointFixture());
    input.to.blocks.push({ kind: "pose", objectId: 3, id: "lift", atMs: 0, pose: { v1: 600 } });
    expect(planChannelTransition(input).onlyTo).toEqual([3]);
    expect(() => buildChannelMove(input)).toThrow(/没有实时位置/);
    expect(() => buildChannelMove({ ...input, snapshots: [at(100), at(200, 3)] })).toThrow(/缺少轴位置/);
    const move = buildChannelMove({ ...input, snapshots: [at(100), at(200, 3, 1, 2)] });
    expect(move.items[1]).toMatchObject({
      deviceId: 3, hTargetPosition: 600, hVelocity: 50, pTargetPosition: 1, yTargetPosition: 2,
    });
    expect(channelMoveArrived(move.destinations, [at(500), at(600, 3, 1, 2)])).toBe(true);
    expect(channelMoveArrived(move.destinations, [at(500), at(500, 3, 1, 2)])).toBe(false);
  });

  it("多轴参与时忽略单轴默认值，共用过渡时长，手调可分别指定曲线", () => {
    const input = setup();
    input.document.setup.controlledObjects = [{ ...fourPointFixture(), id: 1 }];
    input.snapshots = [at(100, 1, 0, 2)];
    input.from.blocks = [{ kind: "pose", id: "a", objectId: 1, atMs: 0, pose: { v1: 100, v2: 0 } }];
    input.to.blocks = [{ kind: "pose", id: "b", objectId: 1, atMs: 0, pose: { v1: 500, v2: 2 } }];
    input.to.transitionDefaultsByObject = { 1: { speed: 1, acceleration: 1 } };
    const move = buildChannelMove(input);
    expect(move.durationMs).toBe(10000);
    expect(move.items[0]!.hVelocity).toBe(50);
    expect(move.items[0]!.pVelocity).toBeGreaterThan(0);
    const edited = { ...config, profilesByObject: { 1: { ...profiles, v2: profiles.v1 } } };
    expect(buildChannelMove({ ...input, config: edited }).items[0]).toMatchObject({ hVelocity: 100, pVelocity: 0.5 });
    expect(() => buildChannelMove({ ...input, config })).toThrow(/端点已变化/);
  });

  it("来源位姿变化后拒绝超限区间，不能自动降级成另一组参数", () => {
    const input = { ...setup(), config };
    // 绑了电机才有速度上限可超
    input.document.setup.motors = [{
      id: 3, productModel: "M", plcId: 1, busNo: 0, axisType: 0, nodeAddress: null,
      controlledObjectId: 1, axisKey: "0", params: { maxAxisVelocity: 500 },
    }];
    input.to.blocks = [{ kind: "pose", objectId: 1, id: "next", atMs: 0, pose: { v1: 5000 } }];
    expect(planChannelTransition(input).issues[0]).toMatch(/超出/);
    expect(() => buildChannelMove(input)).toThrow(/超出/);
  });

  it("新增模型要走更久时，已编排的模型仍按手动区间运动", () => {
    const input = { ...setup(), config };
    input.document.setup.controlledObjects.push({ ...singlePointFixture(), id: 2 });
    input.to.blocks.push({ kind: "pose", objectId: 2, id: "lift", atMs: 0, pose: { v1: 1100 } });
    input.snapshots.push(at(200, 2));
    const move = buildChannelMove(input);
    expect(move.durationMs).toBe(20000);
    expect(move.items).toMatchObject([
      { deviceId: 1, hVelocity: 100, hAcceleration: 100 },
      { deviceId: 2, hVelocity: 50, hAcceleration: 25 },
    ]);
  });

  it("前一条独有的设备尚未停稳时也不能过渡", () => {
    const input = setup();
    input.document.setup.controlledObjects.push({ ...singlePointFixture(), id: 2 });
    input.from.blocks.push({ kind: "pose", objectId: 2, id: "old", atMs: 0, pose: { v1: 100 } });
    input.snapshots.push({ ...at(100, 2), modelStatus: 17 });
    expect(() => buildChannelMove(input)).toThrow(/停稳/);
  });

  it("转台跨零提前到位，新增模型仍按实位接入并完成较长行程", () => {
    const input = setup();
    input.document.setup.controlledObjects = [
      { ...singlePointFixture(), controlType: 4, motionParams: { h: { ...MOTION_DEFAULTS.rotation } } },
      { ...singlePointFixture(), id: 2 },
    ];
    input.from.blocks = [{ kind: "pose", id: "a", objectId: 1, atMs: 0, pose: { v1: 350 } }];
    input.to.blocks = [
      { kind: "pose", id: "b", objectId: 1, atMs: 0, pose: { v1: 10 } },
      { kind: "pose", id: "c", objectId: 2, atMs: 0, pose: { v1: 1100 } },
    ];
    const move = buildChannelMove({ ...input, config, snapshots: [at(350), at(200, 2)] });
    expect(move.durationMs).toBe(20000);
    expect(move.items).toMatchObject([
      { deviceId: 1, hTargetPosition: 10, hVelocity: 5, hAcceleration: 5 },
      { deviceId: 2, hTargetPosition: 1100, hVelocity: 50, hAcceleration: 25 },
    ]);
  });

  it.each([[0, 178], [178, 253], [178, 0]])("电机工作行程为 253 时，通道按 %i° → %i° 计算角度和速度", (from, to) => {
    const input = rotationSetup(from, to);
    expect(planChannelTransition(input).objects[0]).toMatchObject({ from: { v1: from }, to: { v1: to } });
    const move = buildChannelMove({ ...input, config });
    expect(move.items[0]).toMatchObject({ hTargetPosition: to, hVelocity: Math.abs(to - from) / 4 });
    expect(channelMoveArrived(move.destinations, [at(to - 253)])).toBe(false);
    expect(channelMoveArrived(move.destinations, [at(to + 360)])).toBe(true);
  });

  it("转台不看搭建里的行程，按 360° 判断偏离和同位", () => {
    expect(planChannelTransition(rotationSetup(0, 370)).issues).toEqual([]);
    const input = rotationSetup(0, 370, 720);
    expect(planChannelTransition(input).objects[0]!.to.v1).toBe(10);
    expect(buildChannelMove({ ...input, snapshots: [at(360)] }).deviated).toBe(false);
    expect(buildChannelMove({ ...input, snapshots: [at(253)] }).deviated).toBe(true);
    expect(buildChannelMove({ ...input, snapshots: [at(10)] }).items).toEqual([]);
  });

  it("无极旋转预览、速度和下发目标共用短弧，整圈等价角度原地保持", () => {
    const input = rotationSetup(350, 10);
    const plan = planChannelTransition({ ...input, config });
    expect(plan.objects[0]).toMatchObject({ from: { v1: 350 }, to: { v1: 370 } });
    const move = buildChannelMove({ ...input, config });
    expect(move.items[0]).toMatchObject({ hTargetPosition: 10, hVelocity: 5, hAcceleration: 5 });
    expect(channelMoveArrived(move.destinations, [at(370)])).toBe(true);
    const fullTurn = rotationSetup(360, 0);
    expect(planChannelTransition(fullTurn).durationMs).toBe(0);
    expect(buildChannelMove(fullTurn).items).toEqual([]);
  });
});
