import { CONTROL_TYPE_RULES, controlTypeHasNoDriveAxes, ensureMinimumDriveAxes } from "@/app/project/configuration-rules";
import type { ControlType } from "@/app/project/configuration-types";
import { defaultMountForAxisIndex } from "@/app/project/hoist-point-defaults";
import type { AxisDefinition, ControlledObject } from "./config-wizard-types";

export const formatAxisLabel = (index: number): string => `吊${index + 1}`;

export const buildTemplateAxes = (
  template: { key: string }[],
  controlType: ControlType,
): AxisDefinition[] =>
  template.map((axis, index) => ({
    key: axis.key,
    custom: false,
    mount: defaultMountForAxisIndex(controlType, index),
  }));

export const buildAxesForControlType = (controlType: ControlType): AxisDefinition[] =>
  buildTemplateAxes(ensureMinimumDriveAxes(controlType, []), controlType);

export const axesForControlTypeChange = (
  object: ControlledObject,
  controlType: ControlType,
): AxisDefinition[] => {
  const existing = object.axes;
  const minimum = CONTROL_TYPE_RULES[controlType].minimumDriveAxes;
  if (controlTypeHasNoDriveAxes(controlType)) return [];
  if (existing.length >= minimum) return existing;

  const keys = new Set(existing.map((axis) => axis.key));
  const additions = buildAxesForControlType(controlType).filter((axis) => !keys.has(axis.key));
  return [...existing, ...additions.slice(0, minimum - existing.length)];
};
