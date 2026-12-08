import type {
  ControlType,
  MotionAxisKind,
  MotionAxisParams,
  MotionParamsByAxis,
  ShapeDimensionValuesByPreset,
  ShapePresetId,
} from "./configuration-types";
import type { ProjectSetup, VirtualAxisId } from "./project-document-types";
import { decodeControlType } from "./control-type-code";
import { normalizeMotionAxisParams } from "./motion-acceleration";
import { SWING_STROKE_MAX_DEG } from "./stroke-limits";
import { motionAxisIdForKind } from "./virtual-axis-mapping";
import {
  DEFAULT_SWING_AXIS_MAX_VELOCITY,
  UNBOUND_V1_MAX_VELOCITY,
} from "./virtual-axis-max-velocity";
import {
  normalizeInitialTiltDirection,
  normalizeSafetyRadius,
  type AxisMount,
} from "./hoist-point-defaults";

export type { VirtualAxisId };

export type ControlTypeRule = {
  minimumDriveAxes: number;
  /** 存在时表示驱动轴数量上限；等于 minimumDriveAxes 即固定数量 */
  maxDriveAxes?: number;
  motionAxes: readonly MotionAxisKind[];
};

export const CONTROL_TYPE_RULES = {
  singlePointMove: { minimumDriveAxes: 1, motionAxes: ["move"] },
  singlePointRotation: { minimumDriveAxes: 1, motionAxes: ["rotation"] },
  continuousRotation: { minimumDriveAxes: 1, motionAxes: ["rotation"] },
  multiLevelHoist: { minimumDriveAxes: 1, motionAxes: ["move"] },
  railCar: { minimumDriveAxes: 0, maxDriveAxes: 0, motionAxes: [] },
  /** 3D 占位/美化：无吊点、无运动参数 */
  staticProp: { minimumDriveAxes: 0, maxDriveAxes: 0, motionAxes: [] },
  dualTiltFourPointSwing: {
    minimumDriveAxes: 2,
    motionAxes: ["move", "swingX", "swingY"],
  },
  multiPointSwing: { minimumDriveAxes: 4, motionAxes: ["move", "swingX", "yawY"] },
} as const satisfies Record<ControlType, ControlTypeRule>;

export const ENABLED_VIRTUAL_AXES_BY_CONTROL_TYPE = {
  singlePointMove: ["v1"],
  singlePointRotation: ["v1"],
  continuousRotation: ["v1"],
  multiLevelHoist: ["v1"],
  railCar: [],
  staticProp: [],
  dualTiltFourPointSwing: ["v1", "v2", "v3"],
  multiPointSwing: ["v1", "v2", "v3"],
} as const satisfies Record<ControlType, readonly VirtualAxisId[]>;

/** 驱动轴数量上限；undefined 表示无上限 */
export const maxDriveAxesForControlType = (controlType: ControlType): number | undefined =>
  (CONTROL_TYPE_RULES[controlType] as ControlTypeRule).maxDriveAxes;

/** 无驱动轴：轨道车、静态占位等 */
export const controlTypeHasNoDriveAxes = (controlType: ControlType): boolean =>
  maxDriveAxesForControlType(controlType) === 0;

/** 清理新组装或刚读取的工程配置中，零吊点物体遗留的吊点和电机绑定。 */
export const clearUnsupportedDriveAxes = (setup: ProjectSetup): void => {
  const objectIds = new Set<number>();
  for (const object of setup.controlledObjects) {
    if (controlTypeHasNoDriveAxes(decodeControlType(object.controlType))) {
      objectIds.add(object.id);
      if (object.driveAxes.length) object.driveAxes = [];
    }
  }
  for (const motor of setup.motors) {
    if (motor.controlledObjectId !== null && objectIds.has(motor.controlledObjectId)) {
      motor.controlledObjectId = null;
      motor.axisKey = null;
    }
  }
};

/** 安全范围半径、初始倾斜角度：多点摆和多点倾斜 */
export const controlTypeHasMultiPointSwingParams = (controlType: ControlType): boolean =>
  controlType === "multiPointSwing" || controlType === "dualTiltFourPointSwing";

/** 初始倾斜角度只有多点摆能设；多点倾斜（XY）固定 0 */
export const controlTypeHasInitialTiltDirection = (controlType: ControlType): boolean =>
  controlType === "multiPointSwing";

/** 按控制类型补齐/剥离摆动物体的安全半径和初始倾斜角度 */
export const resolveSwingYawModelParams = (
  controlType: ControlType,
  current?: {
    safetyRadius?: number;
    initialTiltDirection?: number;
  },
): {
  safetyRadius?: number;
  initialTiltDirection?: number;
} =>
  controlTypeHasMultiPointSwingParams(controlType)
    ? {
        safetyRadius: normalizeSafetyRadius(current?.safetyRadius),
        initialTiltDirection: controlTypeHasInitialTiltDirection(controlType)
          ? normalizeInitialTiltDirection(current?.initialTiltDirection)
          : 0,
      }
    : {};

export type DriveAxisConfig = {
  /** 物体内唯一索引字符串，如 "0" / "1"（升降吊点，非语义名） */
  key: string;
  custom?: boolean;
  mount?: AxisMount;
};

/** 分配下一个空闲的物体内驱动轴索引 key（"0","1",…） */
export const nextDriveAxisKey = (axes: readonly { key: string }[]): string => {
  const usedKeys = new Set(axes.map((axis) => axis.key));
  let nextIndex = 0;
  while (usedKeys.has(String(nextIndex))) nextIndex += 1;
  return String(nextIndex);
};

export const ensureMinimumDriveAxes = <T extends DriveAxisConfig>(
  controlType: ControlType,
  axes: readonly T[],
): DriveAxisConfig[] => {
  if (controlTypeHasNoDriveAxes(controlType)) return [];
  const usedKeys = new Set<string>();
  for (const axis of axes) {
    if (usedKeys.has(axis.key)) throw new Error(`Duplicate axis key "${axis.key}"`);
    usedKeys.add(axis.key);
  }

  const result: DriveAxisConfig[] = [...axes];
  const minimum = CONTROL_TYPE_RULES[controlType].minimumDriveAxes;
  while (result.length < minimum) {
    const key = nextDriveAxisKey(result);
    usedKeys.add(key);
    result.push({ key, custom: true, mount: { x: 0, z: 0 } });
  }
  return result;
};

/** 新物体还没绑定驱动单元：最大加减速度、异常减速度按未绑定时的虚轴最大速度推导 */
export const MOTION_DEFAULTS = {
  move: normalizeMotionAxisParams({
    minAngle: 0,
    maxAngle: 1000,
    speed: 50,
    accelTime: 2,
    minAccelTime: 1,
    emergencyDecelTime: 0.1,
    acceleration: 0,
    deceleration: 0,
    maxAcceleration: 0,
    maxDeceleration: 0,
    abnormalDeceleration: 0,
  }, UNBOUND_V1_MAX_VELOCITY),
  rotation: normalizeMotionAxisParams({
    minAngle: 0,
    maxAngle: 360,
    speed: 30,
    accelTime: 2,
    minAccelTime: 1,
    emergencyDecelTime: 0.1,
    acceleration: 0,
    deceleration: 0,
    maxAcceleration: 0,
    maxDeceleration: 0,
    abnormalDeceleration: 0,
  }, UNBOUND_V1_MAX_VELOCITY),
  swingX: normalizeMotionAxisParams({
    minAngle: -SWING_STROKE_MAX_DEG,
    maxAngle: SWING_STROKE_MAX_DEG,
    speed: 2,
    accelTime: 3,
    minAccelTime: 1,
    emergencyDecelTime: 0.2,
    acceleration: 0,
    deceleration: 0,
    maxAcceleration: 0,
    maxDeceleration: 0,
    abnormalDeceleration: 0,
    defaultMaxVelocity: DEFAULT_SWING_AXIS_MAX_VELOCITY,
  }, DEFAULT_SWING_AXIS_MAX_VELOCITY),
  swingY: normalizeMotionAxisParams({
    minAngle: -SWING_STROKE_MAX_DEG,
    maxAngle: SWING_STROKE_MAX_DEG,
    speed: 2,
    accelTime: 3,
    minAccelTime: 1,
    emergencyDecelTime: 0.2,
    acceleration: 0,
    deceleration: 0,
    maxAcceleration: 0,
    maxDeceleration: 0,
    abnormalDeceleration: 0,
    defaultMaxVelocity: DEFAULT_SWING_AXIS_MAX_VELOCITY,
  }, DEFAULT_SWING_AXIS_MAX_VELOCITY),
  /** PLC 里多点摆虚轴3 是无极轴，范围必须是 360 的整数倍才能下发 */
  yawY: normalizeMotionAxisParams({
    minAngle: 0,
    maxAngle: 360,
    speed: 2,
    accelTime: 3,
    minAccelTime: 1,
    emergencyDecelTime: 0.2,
    acceleration: 0,
    deceleration: 0,
    maxAcceleration: 0,
    maxDeceleration: 0,
    abnormalDeceleration: 0,
    defaultMaxVelocity: DEFAULT_SWING_AXIS_MAX_VELOCITY,
  }, DEFAULT_SWING_AXIS_MAX_VELOCITY),
} satisfies Record<MotionAxisKind, MotionAxisParams>;

export const defaultMotionParamsForControlType = (controlType: ControlType): MotionParamsByAxis => {
  const result: MotionParamsByAxis = {};
  for (const kind of CONTROL_TYPE_RULES[controlType].motionAxes) {
    result[motionAxisIdForKind(kind)] = { ...MOTION_DEFAULTS[kind] };
  }
  return result;
};

type ShapeFieldKeysByPreset = {
  [P in ShapePresetId]: readonly (keyof ShapeDimensionValuesByPreset[P])[];
};

export const SHAPE_DIMENSION_KEYS = {
  cube: ["width", "height", "depth"],
  cyl: ["diameter", "height"],
  sphere: ["diameter"],
  ring: ["outerDiameter", "innerDiameter", "thickness"],
  sqRing: ["outerWidth", "outerDepth", "ringWidth", "thickness"],
  prism6: ["acrossFlats", "height"],
  external: ["width", "height", "depth"],
} as const satisfies ShapeFieldKeysByPreset;
