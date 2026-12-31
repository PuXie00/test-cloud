import type {
  ControlledObject as TimelineControlledObject,
  ProgramNode,
} from "@/app/pages/console/components/action-builder/timeline/timeline-data";
import {
  isSequenceProgramItemRef,
  type ActionSequenceConfig,
  type ControlledObjectConfig,
  type MotorConfig,
  type ProjectMotion,
  type VirtualAxisId,
} from "./project-document-types";
import { CONTROL_TYPE_RULES } from "./configuration-rules";
import type { MotionAxisKind } from "./configuration-types";
import { decodeControlType } from "./control-type-code";
import { clockwiseSign, isRotaryAxis, ROTARY_AXES } from "./rotary-travel";
import { motionAxisIdForVirtualAxis } from "./virtual-axis-mapping";
import { hasBoundMotor, resolveVirtualAxisMaxVelocity } from "./virtual-axis-max-velocity";

export const motionToProgramNodes = (motion: ProjectMotion): ProgramNode[] => {
  const seqById = new Map(motion.actionSequences.map((s) => [s.id, s]));

  return motion.programs.map((program) => ({
    id: program.id,
    name: program.name,
    type: "program" as const,
    ...(program.note !== undefined ? { note: program.note } : {}),
    children: program.chapters.map((chapter) => ({
      id: chapter.id,
      name: chapter.name,
      type: "chapter" as const,
      ...(chapter.note !== undefined ? { note: chapter.note } : {}),
      ...(chapter.channelNotes ? { channelNotes: [...chapter.channelNotes] } : {}),
      ...(chapter.channelTransitions ? { channelTransitions: structuredClone(chapter.channelTransitions) } : {}),
      children: chapter.items.flatMap((item) => {
        if (!isSequenceProgramItemRef(item)) return [];
        const sequence = seqById.get(item.refId);
        return [
          {
            id: String(item.refId),
            name: sequence?.name ?? String(item.refId),
            type: "sequence" as const,
            entryId: item.entryId,
            channelIndex: item.channelIndex,
            ...(item.note !== undefined ? { note: item.note } : {}),
            ...(item.runOptions ? { runOptions: item.runOptions } : {}),
          },
        ];
      }),
    })),
  }));
};

const motionAxesFor = (controlType: ControlledObjectConfig["controlType"]) =>
  CONTROL_TYPE_RULES[decodeControlType(controlType)].motionAxes as readonly MotionAxisKind[];

export const setupObjectToTimelineObject = (
  object: ControlledObjectConfig,
  motors: readonly MotorConfig[] = [],
): TimelineControlledObject => {
  const maxSpeedByAxis = resolveVirtualAxisMaxVelocity(object, motors);
  const motorless = object.enabledVirtualAxes.includes("v1") && !hasBoundMotor(object.id, motors);
  if (motorless) delete maxSpeedByAxis.v1;
  const minAccelTimeByAxis: Partial<Record<VirtualAxisId, number>> = {};
  const defaultSpeedByAxis: Partial<Record<VirtualAxisId, number>> = {};
  const defaultAccelByAxis: Partial<Record<VirtualAxisId, number>> = {};
  const rangeByAxis: Partial<Record<VirtualAxisId, { min: number; max: number }>> = {};
  for (const axis of object.enabledVirtualAxes) {
    const params = object.motionParams[motionAxisIdForVirtualAxis(axis)];
    if (!params) continue;
    minAccelTimeByAxis[axis] = params.minAccelTime;
    // 转动轴没有行程尽头：改值不夹、曲线不画限位线，存回去时收进 0–360°
    if (!isRotaryAxis(decodeControlType(object.controlType), axis)) {
      rangeByAxis[axis] = { min: params.minAngle, max: params.maxAngle };
    }
    if (Number.isFinite(params.speed) && params.speed > 0) defaultSpeedByAxis[axis] = params.speed;
    if (Number.isFinite(params.acceleration) && params.acceleration > 0) {
      defaultAccelByAxis[axis] = params.acceleration;
    }
  }
  const controlType = decodeControlType(object.controlType);
  const rotaryAxis = ROTARY_AXES.find((axis) => isRotaryAxis(controlType, axis));
  const primaryIsRotation = motionAxesFor(object.controlType).includes("rotation");
  return {
    id: object.id,
    name: object.name,
    color: object.color,
    currentPosition: 0,
    unit: primaryIsRotation ? "°" : "m",
    axisLabel: "升降/旋转",
    enabled: true,
    enabledAxes: [...object.enabledVirtualAxes],
    rangeByAxis,
    maxSpeedByAxis,
    ...(motorless ? { motorless } : {}),
    minAccelTimeByAxis,
    defaultSpeedByAxis,
    defaultAccelByAxis,
    controlType: decodeControlType(object.controlType),
    // 方向 1 的虚轴 1 是下放绳长，数值变小才升高
    ...(motionAxesFor(object.controlType).includes("move")
      ? { liftSign: object.modelRunDirection === 2 ? 1 : -1 }
      : {}),
    ...(rotaryAxis ? { rotary: { axis: rotaryAxis, sign: clockwiseSign(controlType, object.modelRunDirection) } } : {}),
  };
};

export const setupNamesToTimelineObjects = (
  setupObjectNames: Record<number, string>,
): TimelineControlledObject[] =>
  Object.entries(setupObjectNames).map(([id, name]) => ({
    id: Number(id),
    name,
    currentPosition: 0,
    unit: "mm",
    axisLabel: "升降/旋转",
    enabled: true,
  }));

export const hydrateMotionForActionBuilder = (
  motion: ProjectMotion,
  setupObjectNames: Record<number, string>,
  setupObjects?: ControlledObjectConfig[],
  motors: readonly MotorConfig[] = [],
): {
  sequences: ActionSequenceConfig[];
  programs: ProgramNode[];
  timelineObjects: TimelineControlledObject[];
} => {
  const timelineObjects = setupObjects
    ? setupObjects.map((object) => setupObjectToTimelineObject(object, motors))
    : setupNamesToTimelineObjects(setupObjectNames);
  return {
    sequences: structuredClone(motion.actionSequences),
    programs: motionToProgramNodes(motion),
    timelineObjects,
  };
};
