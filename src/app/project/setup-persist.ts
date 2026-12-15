import type {
  ControlledObject,
  Motor,
  Plc,
} from "@/app/pages/console/components/right-sidebar/config-wizard/config-wizard-types";
import { getDefaultPlcRegistryEntry } from "@/app/pages/console/hooks/motor-config";
import {
  clearUnsupportedDriveAxes,
  defaultMotionParamsForControlType,
  ENABLED_VIRTUAL_AXES_BY_CONTROL_TYPE,
  ensureMinimumDriveAxes,
  resolveSwingYawModelParams,
} from "./configuration-rules";
import {
  DEFAULT_MODEL_RUN_DIRECTION,
  DEFAULT_PULLEY_DISTANCE,
  normalizeModelRunDirection,
  normalizeSafetyRadius,
} from "./hoist-point-defaults";
import { encodeControlType } from "./control-type-code";
import { normalizeMaxAxisVelocity } from "./motion-speed";
import { normalizeMotionParams } from "./motion-acceleration";
import type { MotionAxisId } from "./configuration-types";
import { MOTION_AXIS_IDS, virtualAxisForMotionAxisId } from "./virtual-axis-mapping";
import { virtualAxisMaxVelocityOf } from "./virtual-axis-max-velocity";
import { resolveMultiLevelParams } from "./multi-level-hoist";
import type {
  ControlType,
  ControlledObjectConfig,
  MotionParamsByAxis,
  MotorConfig,
  MountLayout,
  PlcConfig,
  ProjectSetup,
  ShapeDimensions,
  ShapePresetId,
  VirtualAxisId,
} from "./project-document-types";
import { normalizeObjectRotationDeg } from "./object-rotation";
import { areSemanticallyEqual } from "./project-configuration-history";
import {
  roundProjectCoordinate,
  roundProjectMount,
  roundProjectVec3,
} from "./project-quantity";

const assertControlType = (controlType: string): ControlType => {
  if (!(controlType in ENABLED_VIRTUAL_AXES_BY_CONTROL_TYPE)) {
    throw new Error(`Unknown control type "${controlType}"`);
  }
  return controlType as ControlType;
};

export type WizardSetupState = {
  objects: ControlledObject[];
  plcs: Plc[];
  motors: Motor[];
};

const deriveShapeDimensions = (
  shapePreset: ShapePresetId,
  dimensions: { w: number; h: number; d: number },
): ShapeDimensions => {
  const { w, h, d } = dimensions;
  switch (shapePreset) {
    case "cube":
      return { width: w, height: h, depth: d };
    case "cyl":
      return { diameter: Math.max(w, d), height: h };
    case "sphere":
      return { diameter: Math.max(w, h, d) };
    case "ring": {
      const outerDiameter = Math.max(w, d);
      return { outerDiameter, innerDiameter: outerDiameter * 0.6, thickness: h };
    }
    case "sqRing":
      return {
        outerWidth: w,
        outerDepth: d,
        ringWidth: Math.min(w, d) * 0.2,
        thickness: h,
      };
    case "prism6":
      return { acrossFlats: Math.max(w, d), height: h };
    case "external":
      return { width: w, height: h, depth: d };
  }
};

const resolveShapeDimensions = (object: ControlledObject): ShapeDimensions =>
  object.shapeDimensions ?? deriveShapeDimensions(object.shapePreset, object.dimensions);

/** 落盘时按绑定驱动单元重算最大加减速度、异常减速度（虚轴最大速度 / 最短加减速时间、异常减速时间） */
const resolveMotionParams = (
  object: ControlledObject,
  controlType: ControlType,
  motors: readonly Motor[],
): MotionParamsByAxis => {
  const raw =
    Object.keys(object.motionParams ?? {}).length > 0
      ? (object.motionParams ?? {})
      : defaultMotionParamsForControlType(controlType);
  const maxVelocityByAxis = Object.fromEntries(
    MOTION_AXIS_IDS.map((id) => [
      id,
      virtualAxisMaxVelocityOf(
        { id: object.id, motionParams: raw },
        motors,
        virtualAxisForMotionAxisId(id),
      ),
    ]),
  ) as Record<MotionAxisId, number>;
  return normalizeMotionParams(raw, maxVelocityByAxis);
};

const persistMountLayout = (layout: MountLayout | undefined): MountLayout | undefined => {
  if (!layout) return undefined;
  if (layout.kind === "custom") return { kind: "custom" };
  if (layout.kind === "line") {
    return {
      kind: "line",
      spacings: layout.spacings.map(roundProjectCoordinate),
    };
  }
  return {
    kind: "circle",
    radius: roundProjectCoordinate(layout.radius),
    chordLengths: layout.chordLengths.map(roundProjectCoordinate),
  };
};

export const wizardControlledObjectToConfig = (
  object: ControlledObject,
  motors: readonly Motor[],
): ControlledObjectConfig => {
  const controlType = assertControlType(object.controlType);
  const swingYaw = resolveSwingYawModelParams(controlType, object);
  const mountLayout = persistMountLayout(object.mountLayout);

  return {
    id: object.id,
    name: object.name,
    controlType: encodeControlType(controlType),
    enabledVirtualAxes: [...ENABLED_VIRTUAL_AXES_BY_CONTROL_TYPE[controlType]] as VirtualAxisId[],
    shapePreset: object.shapePreset,
    shapeDimensions: resolveShapeDimensions(object),
    dimensions: object.dimensions,
    position: roundProjectVec3(object.position),
    centerOffset: roundProjectVec3(object.centerOffset),
    rotation: roundProjectVec3(normalizeObjectRotationDeg(object.rotation, controlType)),
    color: object.color,
    ...(object.tintModel === true ? { tintModel: true } : {}),
    ...(typeof object.parentId === "number" ? { parentId: object.parentId } : {}),
    pulleyDistance:
      typeof object.pulleyDistance === "number" &&
      Number.isFinite(object.pulleyDistance) &&
      object.pulleyDistance >= 0
        ? roundProjectCoordinate(object.pulleyDistance)
        : DEFAULT_PULLEY_DISTANCE,
    modelRunDirection: normalizeModelRunDirection(
      object.modelRunDirection ?? DEFAULT_MODEL_RUN_DIRECTION,
    ),
    maxAxisVelocity: normalizeMaxAxisVelocity(object.maxAxisVelocity),
    ...(swingYaw.safetyRadius !== undefined
      ? {
          safetyRadius: roundProjectCoordinate(normalizeSafetyRadius(swingYaw.safetyRadius)),
          initialTiltDirection: swingYaw.initialTiltDirection,
        }
      : {}),
    ...(mountLayout !== undefined ? { mountLayout } : {}),
    ...resolveMultiLevelParams(controlType, object),
    driveAxes: ensureMinimumDriveAxes(
      controlType,
      object.axes.map((axis) => ({
        key: axis.key,
        ...(axis.custom ? { custom: true } : {}),
        mount: roundProjectMount(axis.mount),
      })),
    ),
    motionParams: resolveMotionParams(object, controlType, motors),
    ...(object.motionSpeedControl !== undefined
      ? { motionSpeedControl: object.motionSpeedControl }
      : {}),
    ...(object.modelId !== undefined ? { modelId: object.modelId } : {}),
    params: { ...object.params },
  };
};

export const wizardPlcToConfig = (plc: Plc, existing?: PlcConfig): PlcConfig => ({
  id: plc.id,
  masterTypeId:
    plc.masterTypeId || existing?.masterTypeId || getDefaultPlcRegistryEntry().productModel,
  ip: plc.ip,
});

export const wizardMotorToConfig = (motor: Motor): MotorConfig => ({
  id: motor.id,
  productModel: motor.productModel,
  plcId: motor.plcId,
  busNo: motor.busNo,
  axisType: motor.axisType,
  nodeAddress: motor.nodeAddress,
  discoveryId: motor.discoveryId ?? null,
  controlledObjectId: motor.controlledObjectId,
  axisKey: motor.axisKey,
  params: { ...motor.params },
});

export const persistSetupFromWizard = (
  state: WizardSetupState,
  existing?: ProjectSetup,
  baseline?: WizardSetupState,
): ProjectSetup => {
  const existingPlcsById = new Map(existing?.plcs.map((plc) => [plc.id, plc]) ?? []);
  const objectIds = new Set(state.objects.map((object) => object.id));

  const alignment = Object.fromEntries(
    Object.entries(existing?.alignment ?? {}).filter(([objectId]) =>
      objectIds.has(Number(objectId)),
    ),
  );

  const setup: ProjectSetup = {
    plcs: state.plcs.map((plc) => wizardPlcToConfig(plc, existingPlcsById.get(plc.id))),
    motors: state.motors.map(wizardMotorToConfig),
    controlledObjects: state.objects.map((object) =>
      wizardControlledObjectToConfig(object, state.motors),
    ),
    alignment,
    ...(existing?.scene !== undefined ? { scene: existing.scene } : {}),
    ...(existing?.safetyGroup !== undefined ? { safetyGroup: existing.safetyGroup } : {}),
    ...(existing?.manualJog !== undefined ? { manualJog: existing.manualJog } : {}),
  };
  clearUnsupportedDriveAxes(setup);
  // 搭建的单次编辑会序列化所有设备。未编辑的记录保留原值，避免补默认值、
  // 坐标取整等规范化操作误改其他已耦合物体。电机变动时两侧物体都要重新推导参数。
  if (existing && baseline) {
    const previousMotors = new Map(existing.motors.map((motor) => [motor.id, motor]));
    const affected = new Set<number>();
    setup.motors = setup.motors.map((motor) => {
      const previous = previousMotors.get(motor.id);
      previousMotors.delete(motor.id);
      if (previous && areSemanticallyEqual({ ...previous, discoveryId: previous.discoveryId ?? null }, motor)) {
        return previous;
      }
      if (previous?.controlledObjectId != null) affected.add(previous.controlledObjectId);
      if (motor.controlledObjectId != null) affected.add(motor.controlledObjectId);
      return motor;
    });
    for (const removed of previousMotors.values()) {
      if (removed.controlledObjectId != null) affected.add(removed.controlledObjectId);
    }
    const before = new Map(baseline.objects.map((object) => [object.id, object]));
    const originals = new Map(existing.controlledObjects.map((object) => [object.id, object]));
    setup.controlledObjects = setup.controlledObjects.map((object, index) => {
      const original = originals.get(object.id);
      return original && !affected.has(object.id) && areSemanticallyEqual(before.get(object.id), state.objects[index])
        ? original
        : object;
    });
  }
  return setup;
};
