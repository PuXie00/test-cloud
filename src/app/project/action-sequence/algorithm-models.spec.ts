import { describe, expect, it } from "vitest";
import { ALGORITHM_SETTINGS, buildAlgorithmModels, withAlgorithmModelType } from "./algorithm-models";
import { evaluatePiece, type AlgorithmModel } from "./algorithm-params";
import { calculateNearestEntry } from "./nearest-entry";
import type { HpyPose } from "./nearest-start-motion";
import { MOTION_DEFAULTS } from "@/app/project/configuration-rules";
import type { MotorConfig } from "@/app/project/project-document-types";
import { fixtureObjects, fixtureSequence, singlePointFixture } from "./nearest-start.fixture";
import { resolveActionSequence } from "./resolve-sequence";
import type { ActionSequenceConfig, KeyframePose } from "./types";

const STOP = { v1: 0, v2: 0, v3: 0 };

const pose = (objectId: number, atMs: number, value: KeyframePose, stop = false) => ({
  id: `p${objectId}-${atMs}`,
  kind: "pose" as const,
  objectId,
  atMs,
  pose: value,
  ...(stop ? { passSpeeds: STOP } : {}),
});

const sequenceOf = (blocks: ActionSequenceConfig["blocks"]): ActionSequenceConfig => ({
  id: 9,
  name: "s",
  trajectoryMode: true,
  blocks,
  segments: [],
});

const build = (sequence: ActionSequenceConfig, telemetry: Record<number, HpyPose> = {}) =>
  buildAlgorithmModels({
    resolved: resolveActionSequence(sequence),
    objects: fixtureObjects(),
    motors: [],
    telemetryByObjectId: new Map(Object.entries(telemetry).map(([id, value]) => [Number(id), value])),
  });

/** 在模型曲线上取某一帧的位置与每秒速度 */
const stateAt = (model: AlgorithmModel, frameMs: number) => {
  const pieces = model.segments.flatMap((segment) => segment.coefficient_segments ?? []);
  const piece =
    pieces.find((item) => item.start_frame <= frameMs && frameMs < item.end_frame) ??
    pieces[pieces.length - 1]!;
  return evaluatePiece(piece, frameMs);
};

describe("buildAlgorithmModels", () => {
  it("maps each object to the business model type with its geometry", () => {
    const { models } = build(fixtureSequence(true));
    expect(models.map((model) => [model.model_id, model.device_id, model.model_type, model.motor_num])).toEqual([
      [1, 1, 2, 1],
      [3, 3, 7, 4],
      [4, 4, 8, 8],
    ]);
    expect(models[1]).toMatchObject({
      BaseHight1: 100,
      BaseHight2: 0,
      lLenth_inside: 2000,
      wLenth_inside: 1800,
      maxheight: 8000,
      moveWhat: 1,
    });
    expect(models[2]).toMatchObject({ Baseheight1: 100, Baseheight2: 0, maxheight: 8000, betainit: 0 });
    expect(models[2]!.point_init_pos).toHaveLength(8);
    expect(models[1]).toMatchObject({
      max_velocity_HPY: [500, 3, 3],
      max_acceleration_HPY: [500, 3, 3],
      max_motor_velocity: 475,
    });
  });

  it("passes the virtual stroke, PLC id and live disabled axes independently of the motor stroke", () => {
    const turntable = {
      ...singlePointFixture(),
      id: 7,
      controlType: 4 as const,
      motionParams: { h: { ...MOTION_DEFAULTS.rotation, minAngle: 0, maxAngle: 720 } },
    };
    const motor = (id: number, workingStroke: number): MotorConfig => ({
      id,
      productModel: "M",
      plcId: 3,
      busNo: 0,
      axisType: 1,
      nodeAddress: null,
      controlledObjectId: 7,
      axisKey: String(id),
      params: { maxAxisVelocity: 100, workingStroke },
    });
    const sequence = sequenceOf([pose(7, 0, { v1: 350 }), pose(7, 2000, { v1: 10 })]);
    const modelsWith = (motors: MotorConfig[]) =>
      buildAlgorithmModels({
        resolved: resolveActionSequence(sequence),
        objects: [turntable],
        motors,
        telemetryByObjectId: new Map([[7, { h: 10, p: 2, y: 4 }]]),
      }).models;
    expect(modelsWith([motor(1, 253)])[0]).toMatchObject({
      model_type: 4,
      motor_num: 1,
      workingStroke: 360,
      plc_id: "3",
      min_position_HPY: [0, 2, 4],
      max_position_HPY: [720, 2, 4],
    });
    expect(modelsWith([])[0]!.workingStroke).toBe(360);
    expect(modelsWith([motor(1, 253), motor(2, 720)])[0]!.workingStroke).toBe(360);
  });

  it("takes max velocity/acceleration from the virtual axis max velocity, never the running speed", () => {
    const objects = fixtureObjects().map((object) =>
      object.id === 3
        ? {
            ...object,
            motionParams: {
              ...object.motionParams,
              h: { ...object.motionParams.h!, speed: 40, minAccelTime: 2 },
              // 没配 v2 最大速度：退回默认值，不用 speed
              p: { ...object.motionParams.p!, speed: 1.5, defaultMaxVelocity: undefined },
            },
          }
        : object,
    );
    const motor = (id: number, maxAxisVelocity: number) => ({
      id,
      productModel: "M",
      plcId: 1,
      busNo: 0 as const,
      axisType: 0 as const,
      nodeAddress: null,
      controlledObjectId: 3,
      axisKey: String(id),
      params: { maxAxisVelocity },
    });
    const { models } = buildAlgorithmModels({
      resolved: resolveActionSequence(fixtureSequence(true)),
      objects,
      motors: [motor(1, 320), motor(2, 280)],
      telemetryByObjectId: new Map(),
    });
    expect(models[1]).toMatchObject({
      max_velocity_HPY: [280, 3, 3],
      max_acceleration_HPY: [140, 3, 3],
    });
  });

  it("keeps each model's own period and holds the last pose once it has finished", () => {
    const { models, runtime } = build(fixtureSequence(true));
    // 多点摆的最后一个位姿在 15 s，序列到 16 s 才结束
    const multi = models[2]!;
    expect(multi.segments.map((segment) => [segment.start_frame, segment.end_frame])).toEqual([
      [0, 7000],
      [7000, 15000],
    ]);
    expect(stateAt(multi, 7000).positions[0]).toBeCloseTo(1800, 9);
    expect(stateAt(multi, 7000).positions[1]).toBeCloseTo(6, 9);
    const result = calculateNearestEntry({
      command: { trajectory_run: true, use_specified_time: true, specified_time_ms: 15500 },
      settings: ALGORITHM_SETTINGS,
      models: models.map((model) => withAlgorithmModelType(model, fixtureObjects())),
      runtime: { models: runtime },
    });
    expect(result.devices[0]!.models[2]!.target_HPY).toEqual([2300, -8, 15].map((value) => expect.closeTo(value, 9)));
  });

  it("holds an object that finishes before the others instead of extending its last curve row", () => {
    const { models, runtime } = build(
      sequenceOf([
        pose(1, 0, { v1: 0 }, true),
        pose(1, 4000, { v1: 400 }, true),
        pose(3, 0, { v1: 1000, v2: 0 }),
        pose(3, 8000, { v1: 1400, v2: 0 }),
      ]),
    );
    const single = models[0]!;
    expect(single.segments.map((segment) => segment.end_frame)).toEqual([4000]);
    expect(stateAt(single, 4000).positions[0]).toBeCloseTo(400, 9);
    const result = calculateNearestEntry({
      command: { trajectory_run: true, use_specified_time: true, specified_time_ms: 7999 },
      settings: ALGORITHM_SETTINGS, models, runtime: { models: runtime },
    });
    expect(result.devices[0]!.models[0]!.target_HPY[0]).toBeCloseTo(400, 9);
  });

  it("keeps an axis the sequence never sets at the live position", () => {
    const { models, runtime } = build(
      sequenceOf([pose(3, 0, { v1: 1000 }), pose(3, 5000, { v1: 1500 })]),
      { 3: { h: 1100, p: 3.5, y: 0 } },
    );
    const [four] = models;
    expect(four).toMatchObject({ follow_axes: ["H"], prepare_axes: ["H"], active_axes: ["H"] });
    for (const segment of four!.segments) {
      for (const piece of segment.coefficient_segments ?? []) expect(piece.a[1]).toBe(3.5);
    }
    expect(runtime).toEqual([
      {
        model_id: 3,
        plc_id: "1",
        device_id: 3,
        position_HPY: [1100, 3.5, 0],
        velocity_HPY: [0, 0, 0],
        standstill: true,
      },
    ]);
  });

  it("prepares a fixed axis that is away from its programmed value", () => {
    const sequence = sequenceOf([pose(3, 0, { v1: 1000, v2: 5 }), pose(3, 5000, { v1: 1500, v2: 5 })]);
    expect(build(sequence, { 3: { h: 1000, p: 0, y: 0 } }).models[0]).toMatchObject({
      follow_axes: ["H"],
      prepare_axes: ["H", "P"],
    });
    expect(build(sequence, { 3: { h: 1000, p: 5, y: 0 } }).models[0]).toMatchObject({
      follow_axes: ["H"],
      prepare_axes: ["H"],
    });
  });

  it("cuts original segments on whole milliseconds when preset poses land between them", () => {
    const third = 10000 / 6;
    const sequence = sequenceOf([
      pose(1, 0, { v1: 0 }),
      pose(1, third, { v1: 300 }),
      pose(1, third * 2, { v1: 0 }),
      pose(1, 5000, { v1: 200 }),
    ]);
    const { models, runtime } = build(sequence, { 1: { h: 150, p: 0, y: 0 } });
    const [single] = models;
    expect(single!.segments.map((segment) => [segment.start_frame, segment.end_frame])).toEqual([
      [0, 1667],
      [1667, 3333],
      [3333, 5000],
    ]);
    // 曲线仍在精确的位姿时间到达
    expect(stateAt(single!, third).positions[0]).toBeCloseTo(300, 6);
    const result = calculateNearestEntry({
      command: { trajectory_run: true, nearest_start: true, reverse: false, loop_count: 1 },
      settings: ALGORITHM_SETTINGS,
      models,
      runtime: { models: runtime },
    });
    expect(Number.isInteger(result.selected_curve_time_ms)).toBe(true);
  });

  it("holds a single pose placed at the very end from the first frame of the sequence", () => {
    const { models } = build(
      sequenceOf([pose(1, 0, { v1: 0 }), pose(1, 6000, { v1: 500 }), pose(3, 6000, { v1: 1300, v2: 2 })]),
    );
    const four = models[1]!;
    expect(four.segments.map((segment) => [segment.start_frame, segment.end_frame])).toEqual([[0, 6000]]);
    expect(stateAt(four, 0).positions).toEqual([1300, 2, 0]);
  });
});
