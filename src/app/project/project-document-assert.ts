import { isExternalSignalRule } from "../../../shared/external-signals";
import {
  CONTROL_TYPE_RULES,
  clearUnsupportedDriveAxes,
  controlTypeHasMultiPointSwingParams,
  maxDriveAxesForControlType,
  SHAPE_DIMENSION_KEYS,
} from "./configuration-rules";
import type { ControlType, MotionAxisId, ShapePresetId } from "./configuration-types";
import {
  CONTROL_TYPE_CODES,
  decodeControlType,
  isControlTypeCode,
  type ControlTypeCode,
} from "./control-type-code";
import { PROJECT_SCHEMA_VERSION, type ProjectDocument } from "./project-document-types";
import { channelTransitionMatcher, checkProgramChannelFields, isProgramChannelIndex } from "./program-channels";
import { ROTARY_AXES } from "./rotary-travel";
import { GRID_SIZE_PRESETS, VIEW_PRESETS } from "../viz3d/types";
import { motionAxisIdForKind } from "./virtual-axis-mapping";
import {
  controlTypeHasMultiLevelParams,
  MULTI_LEVEL_MAX_SECTIONS,
} from "./multi-level-hoist";
import { motionAxisHasDefaultMaxVelocity } from "./virtual-axis-max-velocity";
import { INSTRUCTION_PRESET_IDS } from "./action-sequence/instruction-registry";

const CURRENT_WIZARD_STEPS = ["objects", "hardware", "binding", "review"] as const;
const SHAPE_PRESETS = Object.keys(SHAPE_DIMENSION_KEYS) as ShapePresetId[];
const VIRTUAL_AXES = ["v1", "v2", "v3"] as const;
const PASS_SPEED_MODES = ["prev", "next"] as const;
const MOTION_PARAM_KEYS = [
  "minAngle",
  "maxAngle",
  "speed",
  "accelTime",
  "minAccelTime",
  "emergencyDecelTime",
  "acceleration",
  "deceleration",
  "maxAcceleration",
  "maxDeceleration",
  "abnormalDeceleration",
] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

class StructuralAssertions {
  constructor(readonly allowLegacyDriveAxes = false) {}

  private invalid(path: string, expected: string): never {
    throw new Error(
      `Invalid ${PROJECT_SCHEMA_VERSION} project document at ${path}: ${expected}`,
    );
  }

  fail(path: string, expected: string): never {
    return this.invalid(path, expected);
  }

  record(value: unknown, path: string): Record<string, unknown> {
    if (!isRecord(value)) return this.invalid(path, "expected an object");
    return value;
  }

  array(value: unknown, path: string): unknown[] {
    if (!Array.isArray(value)) return this.invalid(path, "expected an array");
    return value;
  }

  string(value: unknown, path: string): string {
    if (typeof value !== "string") return this.invalid(path, "expected a string");
    return value;
  }

  optionalString(value: unknown, path: string): void {
    if (value !== undefined) this.string(value, path);
  }

  boolean(value: unknown, path: string): boolean {
    if (typeof value !== "boolean") return this.invalid(path, "expected a boolean");
    return value;
  }

  optionalBoolean(value: unknown, path: string): void {
    if (value !== undefined) this.boolean(value, path);
  }

  finite(value: unknown, path: string): number {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return this.invalid(path, "expected a finite number");
    }
    return value;
  }

  optionalFinite(value: unknown, path: string): void {
    if (value !== undefined) this.finite(value, path);
  }

  nonNegativeFinite(value: unknown, path: string): number {
    const number = this.finite(value, path);
    if (number < 0) {
      return this.invalid(path, "expected a non-negative finite number");
    }
    return number;
  }

  nonNegativeInteger(value: unknown, path: string): number {
    const number = this.finite(value, path);
    if (!Number.isInteger(number) || number < 0) {
      return this.invalid(path, "expected a non-negative integer");
    }
    return number;
  }

  nullableString(value: unknown, path: string): string | null {
    if (value === null) return null;
    return this.string(value, path);
  }

  optionalNullableString(value: unknown, path: string): void {
    if (value !== undefined) this.nullableString(value, path);
  }

  enum<T extends string>(value: unknown, allowed: readonly T[], path: string): T {
    const text = this.string(value, path);
    if (!allowed.includes(text as T)) {
      return this.invalid(path, `expected one of ${allowed.join(", ")}`);
    }
    return text as T;
  }
}

const indexedPath = (path: string, index: number): string => `${path}[${index}]`;
const keyedPath = (path: string, key: string): string => `${path}[${JSON.stringify(key)}]`;

const validateStringArray = (value: unknown, path: string, a: StructuralAssertions): void => {
  a.array(value, path).forEach((item, index) => a.string(item, indexedPath(path, index)));
};

const validateSetupEntityId = (value: unknown, path: string, a: StructuralAssertions): number => {
  const id = a.nonNegativeInteger(value, path);
  if (id < 1 || id > 65535) a.fail(path, "expected integer in 1~65535");
  return id;
};

const validateSetupEntityIdArray = (
  value: unknown,
  path: string,
  a: StructuralAssertions,
): void => {
  a.array(value, path).forEach((item, index) =>
    validateSetupEntityId(item, indexedPath(path, index), a),
  );
};

const validateEnumArray = <T extends string>(
  value: unknown,
  allowed: readonly T[],
  path: string,
  a: StructuralAssertions,
): void => {
  a.array(value, path).forEach((item, index) => a.enum(item, allowed, indexedPath(path, index)));
};

const validateVector = (value: unknown, path: string, a: StructuralAssertions): void => {
  const vector = a.record(value, path);
  for (const key of ["x", "y", "z"] as const) a.finite(vector[key], `${path}.${key}`);
};

const validateDimensions = (value: unknown, path: string, a: StructuralAssertions): void => {
  const dimensions = a.record(value, path);
  for (const key of ["w", "h", "d"] as const) a.finite(dimensions[key], `${path}.${key}`);
};

const validateWizard = (
  value: unknown,
  allowedSteps: readonly string[],
  path: string,
  a: StructuralAssertions,
): void => {
  const wizard = a.record(value, path);
  a.enum(wizard.currentStep, allowedSteps, `${path}.currentStep`);
  validateEnumArray(wizard.completedSteps, allowedSteps, `${path}.completedSteps`, a);
  validateEnumArray(wizard.skippedSteps, allowedSteps, `${path}.skippedSteps`, a);
  a.boolean(wizard.simulationOnly, `${path}.simulationOnly`);
  a.boolean(wizard.wizardCompleted, `${path}.wizardCompleted`);
};

const validateMeta = (
  value: unknown,
  wizardSteps: readonly string[],
  path: string,
  a: StructuralAssertions,
): void => {
  const meta = a.record(value, path);
  for (const key of ["id", "name", "createdAt", "modifiedAt", "author"] as const) {
    a.string(meta[key], `${path}.${key}`);
  }
  if (meta.status !== undefined) {
    a.enum(meta.status, ["active", "draft", "archived"], `${path}.status`);
  }
  a.optionalString(meta.note, `${path}.note`);
  if (meta.tags !== undefined) validateStringArray(meta.tags, `${path}.tags`, a);
  validateWizard(meta.wizard, wizardSteps, `${path}.wizard`, a);
};

const validatePlc = (value: unknown, path: string, a: StructuralAssertions): void => {
  const plc = a.record(value, path);
  validateSetupEntityId(plc.id, `${path}.id`, a);
  a.string(plc.ip, `${path}.ip`);
  a.string(plc.masterTypeId, `${path}.masterTypeId`);
};

const validateParamsRecord = (value: unknown, path: string, a: StructuralAssertions): void => {
  const params = a.record(value, path);
  for (const [key, item] of Object.entries(params)) {
    if (typeof item === "number") a.finite(item, keyedPath(path, key));
    else if (typeof item === "boolean" || typeof item === "string") continue;
    else a.fail(keyedPath(path, key), "expected number, boolean, or string");
  }
};

const validateMotor = (value: unknown, path: string, a: StructuralAssertions): void => {
  const motor = a.record(value, path);
  a.string(motor.productModel, `${path}.productModel`);
  validateSetupEntityId(motor.id, `${path}.id`, a);
  validateSetupEntityId(motor.plcId, `${path}.plcId`, a);
  if (motor.mid !== undefined) a.fail(`${path}.mid`, "unexpected mid (use id)");
  const busNo = a.finite(motor.busNo, `${path}.busNo`);
  if (busNo !== 0 && busNo !== 1) a.fail(`${path}.busNo`, "expected 0 or 1");
  const axisType = a.finite(motor.axisType, `${path}.axisType`);
  if (axisType !== 0 && axisType !== 1) a.fail(`${path}.axisType`, "expected 0 or 1");
  a.nullableString(motor.nodeAddress, `${path}.nodeAddress`);
  a.optionalNullableString(motor.discoveryId, `${path}.discoveryId`);
  if (motor.controlledObjectId === null) {
    /* ok */
  } else {
    validateSetupEntityId(motor.controlledObjectId, `${path}.controlledObjectId`, a);
  }
  a.nullableString(motor.axisKey, `${path}.axisKey`);
  validateParamsRecord(motor.params, `${path}.params`, a);
};

const validateDriveAxisMount = (
  value: unknown,
  path: string,
  a: StructuralAssertions,
  required: boolean,
): void => {
  if (value === undefined) {
    if (required) a.fail(path, "expected mount coordinates");
    return;
  }
  const mount = a.record(value, path);
  a.finite(mount.x, `${path}.x`);
  a.finite(mount.z, `${path}.z`);
};

/** 多级升降的分段配置：只有多级升降可以有；分段点不超过 10 个且严格递增，保留比例 0–100 */
const validateMultiLevel = (
  value: unknown,
  controlType: ControlType,
  path: string,
  a: StructuralAssertions,
): void => {
  if (value === undefined) return;
  if (!controlTypeHasMultiLevelParams(controlType)) {
    a.fail(path, "expected multiLevel only for multi-level hoist");
    return;
  }
  const config = a.record(value, path);
  const points = a.array(config.adjustDistances, `${path}.adjustDistances`);
  if (points.length > MULTI_LEVEL_MAX_SECTIONS) {
    a.fail(`${path}.adjustDistances`, `expected at most ${MULTI_LEVEL_MAX_SECTIONS} section points`);
  }
  let previous = -Infinity;
  for (let index = 0; index < points.length; index += 1) {
    const point = a.finite(points[index], `${path}.adjustDistances[${index}]`);
    if (point <= previous) {
      a.fail(`${path}.adjustDistances[${index}]`, "expected strictly increasing positions");
    }
    previous = point;
  }
  const ratio = a.finite(config.decelerationRatio, `${path}.decelerationRatio`);
  if (ratio < 0 || ratio > 100) {
    a.fail(`${path}.decelerationRatio`, "expected a number in [0, 100]");
  }
};

const validateMountLayout = (
  value: unknown,
  path: string,
  axisCount: number,
  a: StructuralAssertions,
): void => {
  if (value === undefined) return;
  const layout = a.record(value, path);
  const kind = a.string(layout.kind, `${path}.kind`);
  if (kind === "custom") return;
  if (kind === "line") {
    const spacings = a.array(layout.spacings, `${path}.spacings`);
    const expected = axisCount - 1;
    if (spacings.length !== expected) {
      a.fail(
        `${path}.spacings`,
        `expected ${expected} spacings to match driveAxes`,
      );
    }
    for (let index = 0; index < spacings.length; index += 1) {
      const spacing = a.finite(spacings[index], `${path}.spacings[${index}]`);
      if (spacing <= 0) {
        a.fail(`${path}.spacings[${index}]`, "expected a positive number");
      }
    }
    return;
  }
  if (kind !== "circle") {
    a.fail(`${path}.kind`, 'expected "custom", "line" or "circle"');
  }
  const radius = a.finite(layout.radius, `${path}.radius`);
  if (radius <= 0) {
    a.fail(`${path}.radius`, "expected a positive number");
  }
  const chordLengths = a.array(layout.chordLengths, `${path}.chordLengths`);
  if (chordLengths.length !== axisCount) {
    a.fail(
      `${path}.chordLengths`,
      `expected ${axisCount} chord lengths to match driveAxes`,
    );
  }
  for (let index = 0; index < chordLengths.length; index += 1) {
    const chord = a.finite(chordLengths[index], `${path}.chordLengths[${index}]`);
    if (chord <= 0) {
      a.fail(`${path}.chordLengths[${index}]`, "expected a positive number");
    }
  }
};

const validateDriveAxes = (
  value: unknown,
  path: string,
  a: StructuralAssertions,
  requireMount = false,
): void => {
  const usedKeys = new Set<string>();
  a.array(value, path).forEach((item, index) => {
    const axisPath = indexedPath(path, index);
    const axis = a.record(item, axisPath);
    const key = a.string(axis.key, `${axisPath}.key`);
    if (usedKeys.has(key)) a.fail(`${axisPath}.key`, `duplicate drive axis key "${key}"`);
    usedKeys.add(key);
    a.optionalBoolean(axis.custom, `${axisPath}.custom`);
    validateDriveAxisMount(axis.mount, `${axisPath}.mount`, a, requireMount);
  });
};

const validateObjectBase = (
  value: unknown,
  path: string,
  a: StructuralAssertions,
  options: { requireMount?: boolean } = {},
): Record<string, unknown> => {
  const object = a.record(value, path);
  validateSetupEntityId(object.id, `${path}.id`, a);
  a.string(object.name, `${path}.name`);
  validateEnumArray(object.enabledVirtualAxes, VIRTUAL_AXES, `${path}.enabledVirtualAxes`, a);
  a.optionalString(object.modelId, `${path}.modelId`);
  validateDimensions(object.dimensions, `${path}.dimensions`, a);
  validateVector(object.position, `${path}.position`, a);
  validateVector(object.centerOffset, `${path}.centerOffset`, a);
  a.string(object.color, `${path}.color`);
  a.optionalBoolean(object.tintModel, `${path}.tintModel`);
  if (object.parentId !== undefined && object.parentId !== null) {
    validateSetupEntityId(object.parentId, `${path}.parentId`, a);
  }
  validateDriveAxes(object.driveAxes, `${path}.driveAxes`, a, options.requireMount ?? false);
  return object;
};

const validateShapeDimensions = (
  value: unknown,
  shapePreset: ShapePresetId,
  path: string,
  a: StructuralAssertions,
): void => {
  const dimensions = a.record(value, path);
  for (const key of SHAPE_DIMENSION_KEYS[shapePreset]) {
    a.finite(dimensions[key], `${path}.${key}`);
  }
};

const validateMotionAxisParams = (
  value: unknown,
  id: MotionAxisId,
  path: string,
  a: StructuralAssertions,
): void => {
  const params = a.record(value, path);
  for (const key of MOTION_PARAM_KEYS) a.finite(params[key], `${path}.${key}`);
  if (motionAxisHasDefaultMaxVelocity(id)) {
    const defaultMaxVelocity = a.finite(params.defaultMaxVelocity, `${path}.defaultMaxVelocity`);
    if (defaultMaxVelocity <= 0) {
      a.fail(`${path}.defaultMaxVelocity`, "expected a positive number");
    }
  } else if (params.defaultMaxVelocity !== undefined) {
    a.fail(`${path}.defaultMaxVelocity`, "expected defaultMaxVelocity only on motion axes p / y");
  }
};

const validateMotionParams = (
  value: unknown,
  controlType: ControlType,
  path: string,
  a: StructuralAssertions,
): void => {
  const motionParams = a.record(value, path);
  const expectedAxes: readonly MotionAxisId[] =
    CONTROL_TYPE_RULES[controlType].motionAxes.map(motionAxisIdForKind);
  
  for (const axis of expectedAxes) {
    if (motionParams[axis] === undefined) {
      a.fail(path, `missing expected motion axis "${axis}" for control type "${controlType}"`);
    }
  }
  
  for (const axis of Object.keys(motionParams)) {
    if (!expectedAxes.includes(axis as MotionAxisId)) {
      a.fail(path, `unexpected motion axis "${axis}" for control type "${controlType}"`);
    }
    validateMotionAxisParams(motionParams[axis], axis as MotionAxisId, `${path}.${axis}`, a);
  }
};

const validateControlTypeCode = (
  value: unknown,
  path: string,
  a: StructuralAssertions,
): ControlType => {
  const code = a.nonNegativeInteger(value, path);
  if (!isControlTypeCode(code)) {
    a.fail(path, `expected one of ${CONTROL_TYPE_CODES.join(", ")}`);
  }
  return decodeControlType(code as ControlTypeCode);
};

const validateCurrentObject = (value: unknown, path: string, a: StructuralAssertions): void => {
  const object = validateObjectBase(value, path, a, { requireMount: true });
  if ("deviceType" in object) a.string(undefined, `${path}.deviceType`);
  const controlType = validateControlTypeCode(object.controlType, `${path}.controlType`, a);
  const shapePreset = a.enum(object.shapePreset, SHAPE_PRESETS, `${path}.shapePreset`);
  const driveAxes = a.array(object.driveAxes, `${path}.driveAxes`);
  const minimumDriveAxes = CONTROL_TYPE_RULES[controlType].minimumDriveAxes;
  if (driveAxes.length < minimumDriveAxes) {
    a.fail(`${path}.driveAxes`, `expected at least ${minimumDriveAxes} drive axes`);
  }
  const maximumDriveAxes = maxDriveAxesForControlType(controlType);
  const legacyZeroAxisObject = a.allowLegacyDriveAxes && maximumDriveAxes === 0;
  if (!legacyZeroAxisObject && maximumDriveAxes !== undefined && driveAxes.length > maximumDriveAxes) {
    a.fail(`${path}.driveAxes`, `expected at most ${maximumDriveAxes} drive axes`);
  }
  const pulleyDistance = a.finite(object.pulleyDistance, `${path}.pulleyDistance`);
  if (pulleyDistance < 0) {
    a.fail(`${path}.pulleyDistance`, "expected a non-negative number");
  }
  const modelRunDirection = a.finite(object.modelRunDirection, `${path}.modelRunDirection`);
  if (modelRunDirection !== 1 && modelRunDirection !== 2) {
    a.fail(`${path}.modelRunDirection`, "expected 1 (forward) or 2 (reverse)");
  }
  if (controlTypeHasMultiPointSwingParams(controlType)) {
    const safetyRadius = a.finite(object.safetyRadius, `${path}.safetyRadius`);
    if (safetyRadius < 0) {
      a.fail(`${path}.safetyRadius`, "expected a non-negative number");
    }
    const initialTiltDirection = a.finite(
      object.initialTiltDirection,
      `${path}.initialTiltDirection`,
    );
    if (initialTiltDirection < 0 || initialTiltDirection > 360) {
      a.fail(`${path}.initialTiltDirection`, "expected a number in [0, 360]");
    }
  }
  if (maximumDriveAxes === 0 && object.mountLayout !== undefined) {
    a.fail(`${path}.mountLayout`, "expected no mount layout for a control type without drive axes");
  }
  validateMountLayout(object.mountLayout, `${path}.mountLayout`, driveAxes.length, a);
  validateMultiLevel(object.multiLevel, controlType, `${path}.multiLevel`, a);
  validateVector(object.rotation, `${path}.rotation`, a);
  const rotation = a.record(object.rotation, `${path}.rotation`);
  for (const axis of ["x", "y", "z"] as const) {
    const angle = a.finite(rotation[axis], `${path}.rotation.${axis}`);
    if (angle < 0 || angle > 360) {
      a.fail(`${path}.rotation.${axis}`, "expected a number in [0, 360]");
    }
  }
  validateShapeDimensions(object.shapeDimensions, shapePreset, `${path}.shapeDimensions`, a);
  validateMotionParams(object.motionParams, controlType, `${path}.motionParams`, a);
  const maxAxisVelocity = a.finite(object.maxAxisVelocity, `${path}.maxAxisVelocity`);
  if (maxAxisVelocity <= 0) {
    a.fail(`${path}.maxAxisVelocity`, "expected a positive number");
  }
  if (object.params !== undefined) {
    const params = a.record(object.params, `${path}.params`);
    for (const [key, item] of Object.entries(params)) {
      a.finite(item, keyedPath(`${path}.params`, key));
    }
  }
};

const validateAlignment = (value: unknown, path: string, a: StructuralAssertions): void => {
  const alignment = a.record(value, path);
  for (const [objectId, item] of Object.entries(alignment)) {
    const itemPath = keyedPath(path, objectId);
    const record = a.record(item, itemPath);
    if (record.method !== null) {
      a.enum(record.method, ["distance", "calibrate"], `${itemPath}.method`);
    }
    a.enum(record.status, ["not_started", "in_progress", "aligned"], `${itemPath}.status`);
    a.nullableString(record.alignedAt, `${itemPath}.alignedAt`);
  }
};

const validateScene = (value: unknown, path: string, a: StructuralAssertions): void => {
  if (value === undefined) return;
  const scene = a.record(value, path);
  if (scene.groups === undefined) return;
  a.array(scene.groups, `${path}.groups`).forEach((item, index) => {
    const groupPath = indexedPath(`${path}.groups`, index);
    const group = a.record(item, groupPath);
    a.string(group.id, `${groupPath}.id`);
    a.string(group.name, `${groupPath}.name`);
    validateSetupEntityIdArray(group.objectIds, `${groupPath}.objectIds`, a);
  });
};

/** 工程文件（包括快照）和编辑时共用，允许同一设备属于多个安全组。 */
export const assertSafetyGroups = (
  value: unknown,
  path: string,
  modelIds: ReadonlySet<number>,
): void => {
  if (value === undefined) return;
  const a = new StructuralAssertions();
  const groupIds = new Set<number>();
  const names = new Set<string>();
  a.array(value, path).forEach((item, index) => {
    const groupPath = indexedPath(path, index);
    const group = a.record(item, groupPath);
    const id = a.nonNegativeInteger(group.groupId, `${groupPath}.groupId`);
    if (!Number.isSafeInteger(id) || id < 1 || groupIds.has(id)) {
      a.fail(`${groupPath}.groupId`, "安全组编号必须是唯一的正整数");
    }
    groupIds.add(id);
    const name = a.string(group.name, `${groupPath}.name`).trim();
    if (!name || names.has(name)) a.fail(`${groupPath}.name`, "安全组名称不能为空或重复");
    names.add(name);
    if (group.enable !== 0 && group.enable !== 1) {
      a.fail(`${groupPath}.enable`, "expected 0 or 1");
    }
    const memberPath = `${groupPath}.modelList`;
    const members = a.array(group.modelList, memberPath);
    if (!members.length) a.fail(memberPath, "安全组至少需要一个模型");
    const seen = new Set<number>();
    members.forEach((member, memberIndex) => {
      const itemPath = indexedPath(memberPath, memberIndex);
      const modelId = validateSetupEntityId(member, itemPath, a);
      if (!modelIds.has(modelId)) a.fail(itemPath, `安全组「${name}」引用了无效的模型设备 ${modelId}`);
      if (seen.has(modelId)) a.fail(itemPath, `安全组「${name}」中模型设备 ${modelId} 重复`);
      seen.add(modelId);
    });
  });
};

const validateSetup = (value: unknown, path: string, a: StructuralAssertions): void => {
  const setup = a.record(value, path);
  a.array(setup.plcs, `${path}.plcs`).forEach((plc, index) =>
    validatePlc(plc, indexedPath(`${path}.plcs`, index), a),
  );
  const motors = a.array(setup.motors, `${path}.motors`);
  motors.forEach((motor, index) =>
    validateMotor(motor, indexedPath(`${path}.motors`, index), a),
  );
  a.array(setup.controlledObjects, `${path}.controlledObjects`).forEach((object, index) => {
    validateCurrentObject(object, indexedPath(`${path}.controlledObjects`, index), a);
  });
  const usedIds = new Map<number, string>();
  const claim = (id: number, ownerPath: string) => {
    const existing = usedIds.get(id);
    if (existing !== undefined) {
      a.fail(ownerPath, `duplicate setup entity id ${id} (also at ${existing})`);
    }
    usedIds.set(id, ownerPath);
  };
  a.array(setup.plcs, `${path}.plcs`).forEach((item, index) => {
    const plc = a.record(item, indexedPath(`${path}.plcs`, index));
    claim(
      validateSetupEntityId(plc.id, indexedPath(`${path}.plcs`, index) + ".id", a),
      indexedPath(`${path}.plcs`, index) + ".id",
    );
  });
  motors.forEach((item, index) => {
    const motor = a.record(item, indexedPath(`${path}.motors`, index));
    claim(
      validateSetupEntityId(motor.id, indexedPath(`${path}.motors`, index) + ".id", a),
      indexedPath(`${path}.motors`, index) + ".id",
    );
  });
  const modelIds = new Set<number>();
  a.array(setup.controlledObjects, `${path}.controlledObjects`).forEach((item, index) => {
    const object = a.record(item, indexedPath(`${path}.controlledObjects`, index));
    const idPath = indexedPath(`${path}.controlledObjects`, index) + ".id";
    const id = validateSetupEntityId(object.id, idPath, a);
    claim(id, idPath);
    if (object.controlType !== 0) modelIds.add(id);
  });
  validateAlignment(setup.alignment, `${path}.alignment`, a);
  validateScene(setup.scene, `${path}.scene`, a);
  assertSafetyGroups(setup.safetyGroup, `${path}.safetyGroup`, modelIds);
};

const TIMELINE_BLOCK_KINDS = ["pose", "instruction", "static-preset", "dynamic-preset", "sequence-ref"] as const;
const MOTION_PROFILE_KINDS = ["trapezoid", "idle"] as const;

const validateMotionProfile = (value: unknown, path: string, a: StructuralAssertions): void => {
  const profile = a.record(value, path);
  a.enum(profile.kind, MOTION_PROFILE_KINDS, `${path}.kind`);
  if (profile.kind === "idle") {
    if (profile.params !== undefined) {
      a.fail(`${path}.params`, "idle profiles must not have params");
    }
    return;
  }
  const params = a.record(profile.params, `${path}.params`);
  a.finite(params.accelMs, `${path}.params.accelMs`);
  a.finite(params.decelMs, `${path}.params.decelMs`);
};

const validateAxisMotionProfiles = (value: unknown, path: string, a: StructuralAssertions): void => {
  const profiles = a.record(value, path);
  validateMotionProfile(profiles.v1, `${path}.v1`, a);
  validateMotionProfile(profiles.v2, `${path}.v2`, a);
  validateMotionProfile(profiles.v3, `${path}.v3`, a);
};

/** 位姿块的值：缺少的轴表示不设定 */
const validateKeyframePose = (value: unknown, path: string, a: StructuralAssertions): void => {
  const pose = a.record(value, path);
  a.optionalFinite(pose.v1, `${path}.v1`);
  a.optionalFinite(pose.v2, `${path}.v2`);
  a.optionalFinite(pose.v3, `${path}.v3`);
};

/** 速度、加减速度一组：都要大于 0 */
const validateMotionRates = (value: unknown, path: string, a: StructuralAssertions): void => {
  const rates = a.record(value, path);
  for (const field of ["speed", "acceleration"]) {
    const fieldPath = `${path}.${field}`;
    if (a.finite(rates[field], fieldPath) <= 0) {
      a.fail(fieldPath, "expected a positive finite number");
    }
  }
};

const validatePresetParams = (value: unknown, path: string, a: StructuralAssertions): void => {
  const params = a.record(value, path);
  for (const [key, paramValue] of Object.entries(params)) {
    const paramPath = keyedPath(path, key);
    if (typeof paramValue === "number") {
      a.finite(paramValue, paramPath);
      continue;
    }
    if (typeof paramValue !== "string" && typeof paramValue !== "boolean") {
      a.fail(paramPath, "expected a number, string, or boolean");
    }
  }
};

const validatePresetBlockBase = (
  block: Record<string, unknown>,
  path: string,
  a: StructuralAssertions,
): void => {
  a.string(block.presetId, `${path}.presetId`);
  validateSetupEntityIdArray(block.orderedObjectIds, `${path}.orderedObjectIds`, a);
  validatePresetParams(block.params, `${path}.params`, a);
  if (block.layout !== undefined) {
    const layout = a.record(block.layout, `${path}.layout`);
    a.finite(layout.angleDeg, `${path}.layout.angleDeg`);
    const offsets = a.array(layout.offsets, `${path}.layout.offsets`);
    offsets.forEach((offset, index) =>
      a.nonNegativeFinite(offset, indexedPath(`${path}.layout.offsets`, index)),
    );
    if (Array.isArray(block.orderedObjectIds) && offsets.length !== block.orderedObjectIds.length) {
      a.fail(`${path}.layout.offsets`, "must match orderedObjectIds");
    }
  }
};

const validateTimelineBlock = (value: unknown, path: string, a: StructuralAssertions): void => {
  const block = a.record(value, path);
  a.string(block.id, `${path}.id`);
  a.optionalString(block.label, `${path}.label`);
  const kind = a.enum(block.kind, TIMELINE_BLOCK_KINDS, `${path}.kind`);

  switch (kind) {
    case "pose":
      validateSetupEntityId(block.objectId, `${path}.objectId`, a);
      a.nonNegativeFinite(block.atMs, `${path}.atMs`);
      validateKeyframePose(block.pose, `${path}.pose`, a);
      if (block.approach !== undefined) {
        const byAxis = a.record(block.approach, `${path}.approach`);
        for (const [axis, value] of Object.entries(byAxis)) {
          a.enum(axis, ROTARY_AXES, `${path}.approach`);
          const itemPath = keyedPath(`${path}.approach`, axis);
          const approach = a.record(value, itemPath);
          if (approach.direction !== 0 && approach.direction !== 1 && approach.direction !== -1) {
            a.fail(`${itemPath}.direction`, "expected 0, 1 or -1");
          }
          if (approach.turns !== undefined) {
            const turns = a.nonNegativeFinite(approach.turns, `${itemPath}.turns`);
            if (!Number.isInteger(turns)) a.fail(`${itemPath}.turns`, "expected an integer");
          }
        }
      }
      if (block.passSpeeds !== undefined) {
        const speeds = a.record(block.passSpeeds, `${path}.passSpeeds`);
        for (const [axis, speed] of Object.entries(speeds)) {
          a.enum(axis, VIRTUAL_AXES, `${path}.passSpeeds`);
          a.nonNegativeFinite(speed, keyedPath(`${path}.passSpeeds`, axis));
        }
      }
      if (block.passSpeedModes !== undefined) {
        const modes = a.record(block.passSpeedModes, `${path}.passSpeedModes`);
        for (const [axis, mode] of Object.entries(modes)) {
          a.enum(axis, VIRTUAL_AXES, `${path}.passSpeedModes`);
          a.enum(mode, PASS_SPEED_MODES, keyedPath(`${path}.passSpeedModes`, axis));
        }
      }
      if (block.moveRates !== undefined) {
        const byAxis = a.record(block.moveRates, `${path}.moveRates`);
        for (const [axis, value] of Object.entries(byAxis)) {
          a.enum(axis, VIRTUAL_AXES, `${path}.moveRates`);
          validateMotionRates(value, keyedPath(`${path}.moveRates`, axis), a);
        }
      }
      break;
    case "instruction":
      validateSetupEntityId(block.objectId, `${path}.objectId`, a);
      a.nonNegativeFinite(block.atMs, `${path}.atMs`);
      a.enum(block.presetId, INSTRUCTION_PRESET_IDS, `${path}.presetId`);
      if (block.enabled !== undefined) {
        a.fail(`${path}.enabled`, "instruction enabled must live in instr");
      }
      {
        const instr = a.record(block.instr, `${path}.instr`);
        a.boolean(instr.enabled, `${path}.instr.enabled`);
        for (const key of Object.keys(instr)) {
          if (key !== "enabled") {
            a.fail(keyedPath(`${path}.instr`, key), "unknown instruction parameter");
          }
        }
      }
      break;
    case "static-preset":
      validatePresetBlockBase(block, path, a);
      a.nonNegativeFinite(block.atMs, `${path}.atMs`);
      break;
    case "dynamic-preset":
      validatePresetBlockBase(block, path, a);
      a.nonNegativeFinite(block.startMs, `${path}.startMs`);
      a.nonNegativeFinite(block.endMs, `${path}.endMs`);
      validateAxisMotionProfiles(block.profiles, `${path}.profiles`, a);
      break;
    case "sequence-ref": {
      validateSetupEntityId(block.sequenceId, `${path}.sequenceId`, a);
      a.nonNegativeFinite(block.atMs, `${path}.atMs`);
      a.nonNegativeFinite(block.durationMs, `${path}.durationMs`);
      validateSetupEntityIdArray(block.orderedObjectIds, `${path}.orderedObjectIds`, a);
      const content = a.record(block.content, `${path}.content`);
      a.string(content.name, `${path}.content.name`);
      a.boolean(content.trajectoryMode, `${path}.content.trajectoryMode`);
      validateSequenceContent(content, `${path}.content`, a);
      break;
    }
  }
};

/** 序列的块和区间设置（序列本身、引用块里存的内容都用） */
function validateSequenceContent(
  sequence: Record<string, unknown>,
  path: string,
  a: StructuralAssertions,
): void {
  if (sequence.transitionDefaultsByObject !== undefined) {
    const defaultsPath = `${path}.transitionDefaultsByObject`;
    const defaults = a.record(sequence.transitionDefaultsByObject, defaultsPath);
    for (const [key, value] of Object.entries(defaults)) {
      const itemPath = keyedPath(defaultsPath, key);
      const id = validateSetupEntityId(Number(key), itemPath, a);
      if (String(id) !== key) a.fail(itemPath, "expected a numeric object id");
      validateMotionRates(value, itemPath, a);
    }
  }
  a.array(sequence.blocks, `${path}.blocks`).forEach((block, index) =>
    validateTimelineBlock(block, indexedPath(`${path}.blocks`, index), a),
  );
  a.array(sequence.segments, `${path}.segments`).forEach((item, index) => {
    const segmentPath = indexedPath(`${path}.segments`, index);
    const segment = a.record(item, segmentPath);
    a.string(segment.fromRef, `${segmentPath}.fromRef`);
    a.string(segment.toRef, `${segmentPath}.toRef`);
    const settings = a.record(segment.settings, `${segmentPath}.settings`);
    if (settings.curve !== undefined) {
      a.fail(`${segmentPath}.settings.curve`, "legacy curve is not accepted");
    }
    validateAxisMotionProfiles(settings.profiles, `${segmentPath}.settings.profiles`, a);
  });
}

const validateSequence = (value: unknown, path: string, a: StructuralAssertions): void => {
  const sequence = a.record(value, path);
  validateSetupEntityId(sequence.id, `${path}.id`, a);
  a.string(sequence.name, `${path}.name`);
  a.optionalString(sequence.note, `${path}.note`);
  a.boolean(sequence.trajectoryMode, `${path}.trajectoryMode`);
  a.optionalBoolean(sequence.loop, `${path}.loop`);
  if (sequence.initialPoses !== undefined) {
    a.fail(`${path}.initialPoses`, "legacy initialPoses are not accepted");
  }
  validateSequenceContent(sequence, path, a);
  if (sequence.markers !== undefined) {
    a.array(sequence.markers, `${path}.markers`).forEach((item, index) => {
      const markerPath = indexedPath(`${path}.markers`, index);
      const marker = a.record(item, markerPath);
      a.string(marker.id, `${markerPath}.id`);
      a.nonNegativeFinite(marker.atMs, `${markerPath}.atMs`);
      a.string(marker.name, `${markerPath}.name`);
    });
  }
  if (sequence.tracks !== undefined) {
    a.fail(`${path}.tracks`, "legacy tracks are not accepted");
  }
};

/** 工程导入和节目编辑共用。序列内容和运行方向的变化单独做运动校验。 */
export const assertChannelTransitions = (
  value: unknown,
  items: readonly unknown[],
  path: string,
  objects?: ReadonlyMap<number, unknown>,
): void => {
  if (value === undefined) return;
  const a = new StructuralAssertions();
  const matches = channelTransitionMatcher(items);
  const seen = new Set<string>();
  a.array(value, path).forEach((raw, index) => {
    const itemPath = indexedPath(path, index);
    const transition = a.record(raw, itemPath);
    const channel = a.nonNegativeInteger(transition.channelIndex, `${itemPath}.channelIndex`);
    const from = a.string(transition.fromEntryId, `${itemPath}.fromEntryId`);
    const to = a.string(transition.toEntryId, `${itemPath}.toEntryId`);
    if (!isProgramChannelIndex(channel) || !matches(channel, from, to)) {
      a.fail(itemPath, "expected consecutive entries in the same channel");
    }
    if (seen.has(from)) a.fail(itemPath, "duplicate channel transition");
    seen.add(from);
    a.nonNegativeFinite(transition.durationMs, `${itemPath}.durationMs`);
    const profilesPath = `${itemPath}.profilesByObject`;
    const profiles = a.record(transition.profilesByObject, profilesPath);
    for (const [key, axes] of Object.entries(profiles)) {
      const objectPath = keyedPath(profilesPath, key);
      const id = validateSetupEntityId(Number(key), objectPath, a);
      if (String(id) !== key) a.fail(objectPath, "expected a numeric object id");
      if (objects && !objects.has(id)) a.fail(objectPath, `unknown object ${id}`);
      validateAxisMotionProfiles(axes, objectPath, a);
    }
  });
};

const validateProgram = (value: unknown, path: string, a: StructuralAssertions): void => {
  const program = a.record(value, path);
  a.string(program.id, `${path}.id`);
  a.string(program.name, `${path}.name`);
  a.optionalString(program.note, `${path}.note`);
  a.array(program.chapters, `${path}.chapters`).forEach((item, index) => {
    const chapterPath = indexedPath(`${path}.chapters`, index);
    const chapter = a.record(item, chapterPath);
    a.string(chapter.id, `${chapterPath}.id`);
    a.string(chapter.name, `${chapterPath}.name`);
    a.optionalString(chapter.note, `${chapterPath}.note`);
    const items = a.array(chapter.items, `${chapterPath}.items`);
    checkProgramChannelFields(chapter.channelNotes, items, (field, message) =>
      a.fail(`${chapterPath}.${field}`, message),
    );
    assertChannelTransitions(chapter.channelTransitions, items, `${chapterPath}.channelTransitions`);
    items.forEach((chapterItem, itemIndex) => {
      const itemPath = indexedPath(`${chapterPath}.items`, itemIndex);
      const reference = a.record(chapterItem, itemPath);
      a.enum(reference.kind, ["sequence"], `${itemPath}.kind`);
      validateSetupEntityId(reference.refId, `${itemPath}.refId`, a);
      a.optionalString(reference.note, `${itemPath}.note`);
      if (reference.runOptions !== undefined) {
        const runOptionsPath = `${itemPath}.runOptions`;
        const runOptions = a.record(reference.runOptions, runOptionsPath);
        a.optionalBoolean(runOptions.nearest, `${runOptionsPath}.nearest`);
        a.optionalBoolean(runOptions.reverse, `${runOptionsPath}.reverse`);
        a.optionalBoolean(runOptions.safeGroup, `${runOptionsPath}.safeGroup`);
      }
    });
  });
};

const validateMotion = (value: unknown, path: string, a: StructuralAssertions): void => {
  const motion = a.record(value, path);
  const sequences = a.array(motion.actionSequences, `${path}.actionSequences`);
  sequences.forEach((sequence, index) =>
    validateSequence(sequence, indexedPath(`${path}.actionSequences`, index), a),
  );
  const usedSequenceIds = new Map<number, string>();
  sequences.forEach((item, index) => {
    const sequence = a.record(item, indexedPath(`${path}.actionSequences`, index));
    const ownerPath = indexedPath(`${path}.actionSequences`, index) + ".id";
    const id = validateSetupEntityId(sequence.id, ownerPath, a);
    const existing = usedSequenceIds.get(id);
    if (existing !== undefined) {
      a.fail(ownerPath, `duplicate sequence id ${id} (also at ${existing})`);
    }
    usedSequenceIds.set(id, ownerPath);
  });
  a.array(motion.programs, `${path}.programs`).forEach((program, index) =>
    validateProgram(program, indexedPath(`${path}.programs`, index), a),
  );
};

const validateRules = (value: unknown, path: string, a: StructuralAssertions): void => {
  const rules = a.record(value, path);
  if (rules.externalSignals !== undefined) {
    const ids = new Set<number>();
    a.array(rules.externalSignals, `${path}.externalSignals`).forEach((item, index) => {
      const itemPath = indexedPath(`${path}.externalSignals`, index);
      // 保留后来被删除的节目引用，供操作员重新绑定。
      if (!isExternalSignalRule(item)) return a.fail(itemPath, "invalid external signal rule");
      if (ids.has(item.ruleId)) a.fail(`${itemPath}.ruleId`, "duplicate rule id");
      ids.add(item.ruleId);
    });
  }
  a.array(rules.rules, `${path}.rules`).forEach((item, index) => {
    const rulePath = indexedPath(`${path}.rules`, index);
    const rule = a.record(item, rulePath);
    a.string(rule.id, `${rulePath}.id`);
    a.string(rule.name, `${rulePath}.name`);
    a.boolean(rule.enabled, `${rulePath}.enabled`);
    a.optionalString(rule.note, `${rulePath}.note`);
  });
};

const VIEWPORT_LAYOUTS = ["single", "dual", "quad"] as const;
const SECONDARY_VIEWPORT_CELLS = [
  "dualRight",
  "quadTopRight",
  "quadBottomLeft",
  "quadBottomRight",
] as const;

const validateSavedCameraView = (
  view: Record<string, unknown>,
  path: string,
  a: StructuralAssertions,
): void => {
  const target = a.array(view.target, `${path}.target`);
  if (target.length !== 3) {
    a.fail(`${path}.target`, "expected [x,y,z]");
  }
  target.forEach((n, i) => a.finite(n, `${path}.target[${i}]`));
  a.finite(view.alpha, `${path}.alpha`);
  a.finite(view.beta, `${path}.beta`);
  a.finite(view.zoomRadius, `${path}.zoomRadius`);
  a.finite(view.orthoHalfHeight, `${path}.orthoHalfHeight`);
  a.enum(view.preset, VIEW_PRESETS, `${path}.preset`);
  a.finite(view.focalLengthMm, `${path}.focalLengthMm`);
  if (view.orthographic !== undefined) {
    a.boolean(view.orthographic, `${path}.orthographic`);
  }
};

const validateSavedView = (value: unknown, path: string, a: StructuralAssertions): void => {
  const view = a.record(value, path);
  validateSavedCameraView(view, path, a);
  const gridSize = a.finite(view.gridSize, `${path}.gridSize`);
  if (!(GRID_SIZE_PRESETS as readonly number[]).includes(gridSize)) {
    a.fail(`${path}.gridSize`, `expected one of ${GRID_SIZE_PRESETS.join(", ")}`);
  }
  if (view.cells !== undefined) {
    const cells = a.record(view.cells, `${path}.cells`);
    for (const id of SECONDARY_VIEWPORT_CELLS) {
      if (cells[id] !== undefined) {
        validateSavedCameraView(a.record(cells[id], `${path}.cells.${id}`), `${path}.cells.${id}`, a);
      }
    }
  }
  if (view.layout !== undefined) {
    a.enum(view.layout, VIEWPORT_LAYOUTS, `${path}.layout`);
  }
  if (view.split !== undefined) {
    const split = a.record(view.split, `${path}.split`);
    a.finite(split.x, `${path}.split.x`);
    a.finite(split.y, `${path}.split.y`);
  }
};

const validateSnapshotPayloadEnvelope = (
  value: unknown,
  path: string,
  a: StructuralAssertions,
): void => {
  const payload = a.record(value, path);
  a.enum(payload.schemaVersion, [PROJECT_SCHEMA_VERSION], `${path}.schemaVersion`);
  validateMeta(payload.meta, CURRENT_WIZARD_STEPS, `${path}.meta`, a);
  validateSetup(payload.setup, `${path}.setup`, a);
  validateMotion(payload.motion, `${path}.motion`, a);
  validateRules(payload.rules, `${path}.rules`, a);
};

const validateSnapshots = (value: unknown, path: string, a: StructuralAssertions): void => {
  a.array(value, path).forEach((item, index) => {
    const snapshotPath = indexedPath(path, index);
    const snapshot = a.record(item, snapshotPath);
    a.string(snapshot.id, `${snapshotPath}.id`);
    a.string(snapshot.label, `${snapshotPath}.label`);
    a.string(snapshot.createdAt, `${snapshotPath}.createdAt`);
    a.optionalString(snapshot.author, `${snapshotPath}.author`);
    a.optionalString(snapshot.note, `${snapshotPath}.note`);
    validateSnapshotPayloadEnvelope(snapshot.payload, `${snapshotPath}.payload`, a);
  });
};

function validateDocument(input: unknown, allowLegacyDriveAxes = false): asserts input is ProjectDocument {
  const a = new StructuralAssertions(allowLegacyDriveAxes);
  const document = a.record(input, "$");
  a.enum(document.schemaVersion, [PROJECT_SCHEMA_VERSION], "schemaVersion");
  validateMeta(document.meta, CURRENT_WIZARD_STEPS, "meta", a);
  validateSetup(document.setup, "setup", a);
  validateMotion(document.motion, "motion", a);
  validateRules(document.rules, "rules", a);
  validateSavedView(document.view, "view", a);
  validateSnapshots(document.snapshots, "snapshots", a);
}

export function assertProjectDocumentStructure(input: unknown): asserts input is ProjectDocument {
  validateDocument(input);
}

/** 输入是磁盘数据解析后的对象或 IPC 副本。旧版本可为无驱动类型保存吊点。 */
export function readStoredProjectDocument(input: unknown): ProjectDocument {
  validateDocument(input, true);
  clearUnsupportedDriveAxes(input.setup);
  for (const snapshot of input.snapshots) clearUnsupportedDriveAxes(snapshot.payload.setup);
  return input;
}

/** 单条动作序列的结构，与工程文件里 motion.actionSequences[] 的要求一致 */
export const assertActionSequenceStructure = (input: unknown, path = "sequence"): void =>
  validateSequence(input, path, new StructuralAssertions());
