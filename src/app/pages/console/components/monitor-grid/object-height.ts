import { CONTROL_TYPE_RULES } from "@/app/project/configuration-rules";
import { motionParamsOfKind } from "@/app/project/virtual-axis-mapping";
import type { ControlledObject } from "../right-sidebar/config-wizard/config-wizard-types";

/** 主控描述里不设上限的写法（uint32 最大值） */
const UNBOUNDED_STROKE = 4294967295;

type HeightObject = Pick<ControlledObject, "controlType" | "modelRunDirection" | "motionParams">;

export type ObjectHeight =
  /** 没有高低可言（转台，或已耦合但没设行程）：只分整条和断开 */
  | { kind: "none"; uncoupled: boolean }
  /** 已耦合：整体一个高度，0 最低、1 最高；没有读数为 null */
  | { kind: "whole"; level: number | null }
  /** 未耦合：每台有读数的电机各自的高度 */
  | { kind: "split"; levels: number[] };

/** 升降行程；没设上限时返回 undefined */
const strokeOf = (object: HeightObject): { min: number; max: number } | undefined => {
  const params = motionParamsOfKind(CONTROL_TYPE_RULES[object.controlType].motionAxes, object.motionParams, "move");
  if (!params || params.maxAngle >= UNBOUNDED_STROKE || !(params.maxAngle > params.minAngle)) return undefined;
  return { min: params.minAngle, max: params.maxAngle };
};

/** 没有行程时电机之间互相比：读数两头各留四分之一，全都一样高时落在正中 */
const rangeAround = (values: readonly number[]): { min: number; max: number } => {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const margin = Math.max((max - min) / 4, 1);
  return { min: min - margin, max: max + margin };
};

/**
 * motorPositions 为 null 是已耦合，只看整体高度；未耦合时给每台电机的实际位置。
 * 电机位置和虚轴 1 同一量纲、同一正方向（耦合弹窗也是直接拿它们对照），所以画在同一把尺上。
 */
export const resolveObjectHeight = (
  object: HeightObject,
  height: number | undefined,
  motorPositions: readonly number[] | null,
): ObjectHeight => {
  const vertical = CONTROL_TYPE_RULES[object.controlType].motionAxes.some((kind) => kind === "move");
  const stroke = strokeOf(object);
  if (!vertical || (!motorPositions && !stroke)) return { kind: "none", uncoupled: motorPositions !== null };
  const range = stroke ?? rangeAround(motorPositions ?? []);
  const levelOf = (value: number): number => {
    const ratio = Math.min(1, Math.max(0, (value - range.min) / (range.max - range.min)));
    // 运行方向 1 是放绳长度，数值越大越低
    return object.modelRunDirection === 2 ? ratio : 1 - ratio;
  };
  return motorPositions
    ? { kind: "split", levels: motorPositions.map(levelOf) }
    : { kind: "whole", level: height === undefined ? null : levelOf(height) };
};

/** 最高和最低电机差多少；有读数的不到两台时为 null */
export const motorSpread = (positions: readonly number[]): number | null =>
  positions.length < 2 ? null : Math.max(...positions) - Math.min(...positions);
