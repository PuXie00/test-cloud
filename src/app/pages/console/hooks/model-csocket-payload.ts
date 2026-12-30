import { isRotaryAxis, TURN_DEGREES } from "@/app/project/rotary-travel";
import type { ControlType, MotionAxisParams } from "@/app/project/configuration-types";
import type {
  ControlledObject,
  Motor,
} from "../components/right-sidebar/config-wizard/config-wizard-types";
import { CONTROL_TYPE_RULES } from "@/app/project/configuration-rules";
import { motionKindForAxisId } from "@/app/project/virtual-axis-mapping";
import { deriveMotionAxisLimitRates } from "@/app/project/motion-acceleration";
import { virtualAxisMaxVelocityOf } from "@/app/project/virtual-axis-max-velocity";
import { isCppAckFailed } from "@shared/csocket/ack";
import { adjustDistancesForPlc } from "@/app/project/multi-level-hoist";
import { runCsocket } from "./motor-csocket-payload";

export type ModelTypeCode = 2 | 3 | 4 | 5 | 7 | 9 | 10;

const MODEL_TYPE_BY_CONTROL_TYPE: Record<
  Exclude<ControlType, "staticProp">,
  ModelTypeCode
> = {
  singlePointMove: 2,
  singlePointRotation: 10,
  multiLevelHoist: 3,
  continuousRotation: 4,
  railCar: 5,
  multiPointSwing: 7,
  dualTiltFourPointSwing: 9,
};

export const encodeModelType = (controlType: ControlType): ModelTypeCode | null =>
  controlType === "staticProp" ? null : MODEL_TYPE_BY_CONTROL_TYPE[controlType];

type MappedAxis = {
  maxStroke: number;
  minStroke: number;
  defaultVelocity: number;
  defaultAcceleration: number;
  defaultDeceleration: number;
  maxAcceleration: number;
  maxDeceleration: number;
  abnormalDeceleration: number;
};

const ZERO_AXIS: MappedAxis = {
  maxStroke: 0,
  minStroke: 0,
  defaultVelocity: 0,
  defaultAcceleration: 0,
  defaultDeceleration: 0,
  maxAcceleration: 0,
  maxDeceleration: 0,
  abnormalDeceleration: 0,
};

/**
 * 最大加减速度 = 虚轴最大速度 / 最短加减速时间，异常减速度 = 虚轴最大速度 / 异常减速时间；
 * 按下发时的绑定驱动单元现算，不用 motionParams 里存的值，也不用运行速度 speed
 */
const mapAxis = (params: MotionAxisParams | undefined, maxVelocity: number, endless = false): MappedAxis => {
  if (!params) return ZERO_AXIS;
  const limits = deriveMotionAxisLimitRates(maxVelocity, params);
  return {
    // 没有行程尽头的转动轴固定发一圈
    maxStroke: endless ? TURN_DEGREES : params.maxAngle,
    minStroke: endless ? 0 : params.minAngle,
    defaultVelocity: params.speed,
    defaultAcceleration: params.acceleration,
    defaultDeceleration: params.deceleration,
    maxAcceleration: limits.maxAcceleration,
    maxDeceleration: limits.maxDeceleration,
    abnormalDeceleration: limits.abnormalDeceleration,
  };
};

export type ModelIdentityPayload = {
  deviceId: number;
  deviceType: ModelTypeCode;
};

export type ModelBindingParamCount = {
  hangingPointCount: number;
  hangingPointArray: number[][];
  axisIdList: number[];
};

export type ModelParamCount = ModelBindingParamCount & {
  modelType: ModelTypeCode;
  modelRunDirection: ControlledObject["modelRunDirection"];
  pulleyDistance: number;
  safetyRadius?: number;
  initialTiltDirection?: number;
  hMaxStroke: number;
  hMinStroke: number;
  hDefaultVelocity: number;
  hDefaultAcceleration: number;
  hDefaultDeceleration: number;
  hMaxAcceleration: number;
  hMaxDeceleration: number;
  hAbnormalDeceleration: number;
  pMaxStroke?: number;
  pMinStroke?: number;
  pDefaultVelocity?: number;
  pDefaultAcceleration?: number;
  pDefaultDeceleration?: number;
  pMaxAcceleration?: number;
  pMaxDeceleration?: number;
  pAbnormalDeceleration?: number;
  pDefaultMaxVelocity?: number;
  yMaxStroke?: number;
  yMinStroke?: number;
  yDefaultVelocity?: number;
  yDefaultAcceleration?: number;
  yDefaultDeceleration?: number;
  yMaxAcceleration?: number;
  yMaxDeceleration?: number;
  yAbnormalDeceleration?: number;
  yDefaultMaxVelocity?: number;
  /** 多级升降：中间分段点数量、位置（mm，严格递增）和过分段点速度保留比例（%） */
  nSections?: number;
  adjustDistanceList?: number[];
  decelerationRatio?: number;
};

export type ModelConfigurePayload = {
  deviceId: number;
  paramCount: ModelParamCount;
};

export type ModelAddPayload = ModelConfigurePayload & {
  deviceType: ModelTypeCode;
};

export const buildModelDeletePayload = (
  object: ControlledObject,
): ModelIdentityPayload | null => {
  const deviceType = encodeModelType(object.controlType);
  if (deviceType === null) return null;
  return { deviceId: object.id, deviceType };
};

const buildHangingBinding = (
  object: ControlledObject,
  motors: readonly Motor[],
): ModelBindingParamCount => ({
  hangingPointCount: object.axes.length,
  hangingPointArray: object.axes.map((axis) => [axis.mount.x, axis.mount.z]),
  axisIdList: object.axes.map(
    (axis) =>
      motors.find(
        (motor) =>
          motor.controlledObjectId === object.id && motor.axisKey === axis.key,
      )?.id ?? 0,
  ),
});

/** p / y 只在该控制类型有这根轴时下发 */
const resolveSwingParams = (
  object: ControlledObject,
  id: "p" | "y",
): MotionAxisParams | undefined =>
  motionKindForAxisId(CONTROL_TYPE_RULES[object.controlType].motionAxes, id) !== undefined
    ? object.motionParams?.[id]
    : undefined;

const prefixedAxisFields = (prefix: "p" | "y", axis: MappedAxis) =>
  prefix === "p"
    ? {
        pMaxStroke: axis.maxStroke,
        pMinStroke: axis.minStroke,
        pDefaultVelocity: axis.defaultVelocity,
        pDefaultAcceleration: axis.defaultAcceleration,
        pDefaultDeceleration: axis.defaultDeceleration,
        pMaxAcceleration: axis.maxAcceleration,
        pMaxDeceleration: axis.maxDeceleration,
        pAbnormalDeceleration: axis.abnormalDeceleration,
      }
    : {
        yMaxStroke: axis.maxStroke,
        yMinStroke: axis.minStroke,
        yDefaultVelocity: axis.defaultVelocity,
        yDefaultAcceleration: axis.defaultAcceleration,
        yDefaultDeceleration: axis.defaultDeceleration,
        yMaxAcceleration: axis.maxAcceleration,
        yMaxDeceleration: axis.maxDeceleration,
        yAbnormalDeceleration: axis.abnormalDeceleration,
      };

/** 多级升降的分段配置；行程外的分段点（行程改小后）不下发 */
const multiLevelFields = (object: ControlledObject, h: MappedAxis) => {
  if (object.controlType !== "multiLevelHoist" || !object.multiLevel) return {};
  const points = adjustDistancesForPlc(object.multiLevel.adjustDistances, {
    min: h.minStroke,
    max: h.maxStroke,
  });
  return {
    nSections: points.length,
    adjustDistanceList: points,
    decelerationRatio: object.multiLevel.decelerationRatio,
  };
};

export const buildModelParamPayload = (
  object: ControlledObject,
  motors: readonly Motor[],
): ModelConfigurePayload | null => {
  const modelType = encodeModelType(object.controlType);
  if (modelType === null) return null;

  const hanging = buildHangingBinding(object, motors);

  const maxVelocityOf = (axis: "v1" | "v2" | "v3") =>
    virtualAxisMaxVelocityOf(object, motors, axis);

  const h = mapAxis(object.motionParams?.h, maxVelocityOf("v1"), isRotaryAxis(object.controlType, "v1"));
  const pRaw = resolveSwingParams(object, "p");
  const yRaw = resolveSwingParams(object, "y");
  const p = pRaw ? mapAxis(pRaw, maxVelocityOf("v2")) : undefined;
  const y = yRaw ? mapAxis(yRaw, maxVelocityOf("v3"), isRotaryAxis(object.controlType, "v3")) : undefined;

  return {
    deviceId: object.id,
    paramCount: {
      modelType,
      modelRunDirection: object.modelRunDirection,
      pulleyDistance: object.pulleyDistance,
      ...(object.safetyRadius !== undefined ? { safetyRadius: object.safetyRadius } : {}),
      ...(object.initialTiltDirection !== undefined
        ? { initialTiltDirection: object.initialTiltDirection }
        : {}),
      ...hanging,
      hMaxStroke: h.maxStroke,
      hMinStroke: h.minStroke,
      hDefaultVelocity: h.defaultVelocity,
      hDefaultAcceleration: h.defaultAcceleration,
      hDefaultDeceleration: h.defaultDeceleration,
      hMaxAcceleration: h.maxAcceleration,
      hMaxDeceleration: h.maxDeceleration,
      hAbnormalDeceleration: h.abnormalDeceleration,
      ...(p ? prefixedAxisFields("p", p) : {}),
      ...(p && pRaw?.defaultMaxVelocity !== undefined ? { pDefaultMaxVelocity: pRaw.defaultMaxVelocity } : {}),
      ...(y ? prefixedAxisFields("y", y) : {}),
      ...(y && yRaw?.defaultMaxVelocity !== undefined ? { yDefaultMaxVelocity: yRaw.defaultMaxVelocity } : {}),
      ...multiLevelFields(object, h),
    },
  };
};

export const buildModelAddPayload = (
  object: ControlledObject,
  motors: readonly Motor[],
): ModelAddPayload | null => {
  const payload = buildModelParamPayload(object, motors);
  if (!payload) return null;
  return { ...payload, deviceType: payload.paramCount.modelType };
};

export type ModelSyncState = {
  objects: readonly ControlledObject[];
  motors: readonly Motor[];
};

export type ModelSyncMode =
  | "explicit"
  | "tracked-preview"
  | "tracked-commit"
  | "history";

type ModelTypeChangePayload = {
  deviceId: number;
  oldDeviceType: ModelTypeCode;
  deviceType: ModelTypeCode;
  paramCount: ModelParamCount;
};

const modelParamKey = (object: ControlledObject, motors: readonly Motor[]): string => {
  const paramCount = buildModelParamPayload(object, motors)?.paramCount;
  if (!paramCount) return "null";
  return JSON.stringify({
    ...paramCount,
    axisKeys: object.axes.map((axis) => axis.key),
    dimensions: object.dimensions,
    shapeDimensions: object.shapeDimensions,
  });
};

const isPlcModel = (object: ControlledObject | undefined): object is ControlledObject =>
  object !== undefined && encodeModelType(object.controlType) !== null;

export const syncModelsByDiff = (
  prev: ModelSyncState,
  next: ModelSyncState,
  mode: ModelSyncMode = "explicit",
): { creating: number[]; ready: Promise<boolean> } | undefined => {
  const prevById = new Map(prev.objects.map((object) => [object.id, object]));
  const nextById = new Map(next.objects.map((object) => [object.id, object]));
  const ids = new Set([...prevById.keys(), ...nextById.keys()]);

  const removed: ModelIdentityPayload[] = [];
  const typeChanged: ModelTypeChangePayload[] = [];
  const added: ModelAddPayload[] = [];
  const paramsChanged: ModelConfigurePayload[] = [];

  for (const id of ids) {
    const prevObject = prevById.get(id);
    const nextObject = nextById.get(id);
    const prevPlc = isPlcModel(prevObject);
    const nextPlc = isPlcModel(nextObject);

    if (prevPlc && !nextPlc) {
      const payload = buildModelDeletePayload(prevObject);
      if (payload) removed.push(payload);
      continue;
    }

    if (!prevPlc && nextPlc) {
      const payload = buildModelAddPayload(nextObject, next.motors);
      if (payload) added.push(payload);
      continue;
    }

    if (!prevPlc || !nextPlc) continue;

    const prevModelType = encodeModelType(prevObject.controlType);
    const nextModelType = encodeModelType(nextObject.controlType);
    const nextParamCount = buildModelParamPayload(nextObject, next.motors)?.paramCount;
    if (prevModelType !== nextModelType && nextParamCount) {
      if (nextModelType !== null && prevModelType !== null) {
        typeChanged.push({
          deviceId: nextObject.id,
          oldDeviceType: prevModelType as ModelTypeCode,
          deviceType: nextModelType as ModelTypeCode,
          paramCount: nextParamCount,
        });
      }
      continue;
    }

    if (modelParamKey(prevObject, prev.motors) !== modelParamKey(nextObject, next.motors)) {
      const payload = buildModelParamPayload(nextObject, next.motors);
      if (payload) paramsChanged.push(payload);
    }
  }

  const emitLifecycle = mode !== "tracked-commit";
  const emitParams = mode !== "tracked-preview";

  const removedBatch = emitLifecycle ? removed : [];
  const typeBatch = emitLifecycle ? typeChanged : [];
  const addedBatch = emitLifecycle ? added : [];
  const paramBatch = emitParams ? paramsChanged : [];

  if (
    removedBatch.length === 0 &&
    typeBatch.length === 0 &&
    addedBatch.length === 0 &&
    paramBatch.length === 0
  ) {
    return;
  }

  const ready = runCsocket("syncModelsByDiff", async () => {
    if (removedBatch.length > 0) {
      const result = await window.csocketApi.deleteModelPlc(removedBatch);
      if (isCppAckFailed(result)) return result;
    }
    if (typeBatch.length > 0) {
      console.log('typeBatch', typeBatch)
      const result = await window.csocketApi.modifyModelType(typeBatch);
      if (isCppAckFailed(result)) return result;
    }
    if (addedBatch.length > 0) {
      const result = await window.csocketApi.addModelWithDefaultValues(addedBatch);
      if (isCppAckFailed(result)) return result;
    }
    if (paramBatch.length > 0) {
      const result = await window.csocketApi.configureModelParamModel(paramBatch);
      if (isCppAckFailed(result)) return result;
    }
    return { success: true };
  });
  // 恢复被删除的模型或切换模型类型时，安全组要等模型在下位机建好。
  return { creating: [...addedBatch, ...typeBatch].map(item => item.deviceId), ready };
};
