import { describe, expect, it } from "vitest";
import { MOTION_DEFAULTS } from "./configuration-rules";
import { setupObjectToTimelineObject } from "./motion-adapters";
import { getSequenceContentRepairIssue, sequenceValidationContextFromSetup, validateAuthoredSequence } from "./project-motion-readiness";
import type { ActionSequenceConfig } from "./action-sequence/types";
import type { ControlledObjectConfig, MotorConfig, ProjectDocument } from "./project-document-types";
import { createEmptyDocument } from "./project-document-empty";

const swingObject = (): ControlledObjectConfig => ({
  id: 8,
  name: "swing",
  controlType: 9,
  enabledVirtualAxes: ["v1", "v2", "v3"],
  shapePreset: "cube",
  shapeDimensions: { width: 1, height: 1, depth: 1 },
  dimensions: { w: 1, h: 1, d: 1 },
  position: { x: 0, y: 0, z: 0 },
  centerOffset: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0 },
  color: "#869398",
  pulleyDistance: 0,
  modelRunDirection: 1,
  safetyRadius: 1000,
  driveAxes: [
    { key: "0", mount: { x: 0, z: 0 } },
    { key: "1", mount: { x: 0, z: 0 } },
  ],
  maxAxisVelocity: 200,
  motionParams: {
    h: { ...MOTION_DEFAULTS.move },
    p: { ...MOTION_DEFAULTS.swingX, defaultMaxVelocity: 4 },
    y: { ...MOTION_DEFAULTS.swingY },
  },
  params: {},
});

const boundMotors = (): MotorConfig[] => [
  {
    id: 1,
    productModel: "YZ_AXIS_HOIST_500KG",
    plcId: 1,
    busNo: 0,
    axisType: 0,
    nodeAddress: null,
    controlledObjectId: 8,
    axisKey: "0",
    params: { maxAxisVelocity: 400 },
  },
  {
    id: 2,
    productModel: "YZ_AXIS_HOIST_500KG",
    plcId: 1,
    busNo: 0,
    axisType: 0,
    nodeAddress: null,
    controlledObjectId: 8,
    axisKey: "1",
    params: { maxAxisVelocity: 180 },
  },
];

describe("sequenceValidationContextFromSetup", () => {
  it("uses bound motor min for v1 and object fields for v2/v3", () => {
    const document = createEmptyDocument({ id: "p", name: "P", author: "t" });
    document.setup.controlledObjects = [swingObject()];
    document.setup.motors = boundMotors();
    document.setup.plcs = [{ id: 1, masterTypeId: "AC810_1", ip: "127.0.0.1" }];
    const ctx = sequenceValidationContextFromSetup(document as ProjectDocument);
    expect(ctx.objects[0]?.limits.v1?.maxVelocity).toBe(180);
    expect(ctx.objects[0]?.limits.v2?.maxVelocity).toBe(4);
    expect(ctx.objects[0]?.limits.v1?.minAccelTime).toBe(MOTION_DEFAULTS.move.minAccelTime);
    expect(ctx.objects[0]?.limits.v1).not.toHaveProperty("maxAcceleration");
    expect(ctx.objects[0]?.limits.v1).not.toHaveProperty("maxDeceleration");
    expect(ctx.objects[0]?.limits.v2).not.toHaveProperty("maxAcceleration");
    expect(ctx.objects[0]?.limits.v2).not.toHaveProperty("maxDeceleration");

    const timeline = setupObjectToTimelineObject(swingObject(), boundMotors());
    expect(timeline.rangeByAxis?.v1).toEqual({
      min: MOTION_DEFAULTS.move.minAngle,
      max: MOTION_DEFAULTS.move.maxAngle,
    });
    expect(timeline.rangeByAxis?.v2).toEqual({
      min: MOTION_DEFAULTS.swingX.minAngle,
      max: MOTION_DEFAULTS.swingX.maxAngle,
    });
    expect(timeline.maxSpeedByAxis?.v1).toBe(180);
    expect(timeline.maxAccelerationByAxis).toBeUndefined();
    expect(timeline.maxDecelerationByAxis).toBeUndefined();
  });

  it("copies safetyRadius for dual tilt and multi-point swing", () => {
    const twoPoint = swingObject();
    const multiPoint: ControlledObjectConfig = {
      ...twoPoint,
      id: 9,
      controlType: 7,
      enabledVirtualAxes: ["v1", "v2", "v3"],
      safetyRadius: 1850,
      motionParams: {
        ...twoPoint.motionParams,
        y: { ...MOTION_DEFAULTS.yawY },
      },
    };
    const document = createEmptyDocument({ id: "p", name: "P", author: "t" });
    document.setup.controlledObjects = [twoPoint, multiPoint];
    document.setup.motors = boundMotors();
    document.setup.plcs = [{ id: 1, masterTypeId: "AC810_1", ip: "127.0.0.1" }];
    const ctx = sequenceValidationContextFromSetup(document as ProjectDocument);
    expect(ctx.objects[0]?.safetyRadius).toBe(1000);
    expect(ctx.objects[1]?.safetyRadius).toBe(1850);
    expect(ctx.objects[0]?.xyTilt).toBe(true);
    expect(ctx.objects[1]?.xyTilt).toBeUndefined();
    expect(ctx.hoistObjects?.find((hoist) => hoist.objectId === 8)?.xyTilt).toBe(true);
  });
});

describe("没绑电机的模型", () => {
  /** 1 s 起步、1 s 收尾，3 s 走 1600：匀速 800 mm/s、加减速度 800 mm/s² */
  const fast = (v2 = 0): ActionSequenceConfig => {
    const ramp = { kind: "trapezoid" as const, params: { accelMs: 1000, decelMs: 1000 } };
    return {
      id: 1, name: "快", trajectoryMode: false,
      blocks: [
        { id: "a", kind: "pose", objectId: 8, atMs: 0, pose: { v1: 0, v2: 0, v3: 0 } },
        { id: "b", kind: "pose", objectId: 8, atMs: 3000, pose: { v1: 1600, v2, v3: 0 } },
      ],
      segments: [{ fromRef: "a", toRef: "b", settings: { profiles: { v1: ramp, v2: v2 ? ramp : { kind: "idle" }, v3: { kind: "idle" } } } }],
    };
  };
  const documentWith = (motors: MotorConfig[], maxAngle = 2000): ProjectDocument => {
    const document = createEmptyDocument({ id: "p", name: "P", author: "t" });
    const object = swingObject();
    object.motionParams.h = { ...MOTION_DEFAULTS.move, maxAngle };
    // 只看虚轴速度，不让角度保护掺进来
    delete object.safetyRadius;
    document.setup.controlledObjects = [object];
    document.setup.motors = motors;
    return document;
  };
  const withSpeed = (speed: number | undefined) =>
    boundMotors().map((motor) => ({ ...motor, params: speed === undefined ? {} : { maxAxisVelocity: speed } }));
  const v1Codes = (motors: MotorConfig[]) =>
    validateAuthoredSequence(fast(), documentWith(motors)).filter((issue) => issue.message.startsWith("axis v1")).map((issue) => issue.code);

  it("虚轴 1 超过 500 也不报，能保存", () => {
    const document = documentWith([]);
    expect(validateAuthoredSequence(fast(), document)).toEqual([]);
    expect(getSequenceContentRepairIssue(document, fast())).toBeNull();
    // 绑在别的模型上的电机不算
    expect(v1Codes(boundMotors().map((motor) => ({ ...motor, controlledObjectId: 99 })))).toEqual([]);
  });

  it("绑上电机后按已绑电机里最小的最大速度重查，只绑一台也查", () => {
    expect(v1Codes(withSpeed(1000))).toEqual([]);
    expect(v1Codes(withSpeed(500))).toEqual(["limit-exceeded", "acceleration-exceeded"]);
    expect(v1Codes(withSpeed(500).slice(0, 1))).toEqual(["limit-exceeded", "acceleration-exceeded"]);
    expect(getSequenceContentRepairIssue(documentWith(withSpeed(500)), fast())).not.toBeNull();
  });

  it("绑了但电机没有有效的最大速度时仍按 500 查", () => {
    expect(v1Codes(withSpeed(0))).toEqual(["limit-exceeded", "acceleration-exceeded"]);
    expect(v1Codes(withSpeed(undefined))).toEqual(["limit-exceeded", "acceleration-exceeded"]);
  });

  it("行程、变速放不放得下、摆动速度照查", () => {
    const codes = (document: ProjectDocument, sequence: ActionSequenceConfig) =>
      validateAuthoredSequence(sequence, document).map((issue) => issue.code);
    expect(codes(documentWith([], 1000), fast())).toEqual(["limit-exceeded"]);
    expect(codes(documentWith([]), fast(16))).toContain("limit-exceeded");
    const cramped = fast();
    cramped.segments[0]!.settings.profiles.v1 = { kind: "trapezoid", params: { accelMs: 1500, decelMs: 1500 } };
    expect(codes(documentWith([]), cramped)).toEqual(["insufficient-cruise"]);
  });

  it("时间轴物体标出没绑电机，不带虚轴 1 的上限", () => {
    const free = setupObjectToTimelineObject(swingObject(), []);
    expect(free.motorless).toBe(true);
    expect(free.maxSpeedByAxis).toEqual({ v2: 4, v3: 3 });
    expect(setupObjectToTimelineObject(swingObject(), boundMotors().slice(0, 1))).not.toHaveProperty("motorless");
  });
});
