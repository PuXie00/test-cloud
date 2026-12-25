import type { ControlledObjectConfig, MotorConfig, VirtualAxisId } from "../project-document-types";
import { controlledAxesOf, defaultVadFor, maxVadFor } from "./algorithm-models";
import type { ResolvedActionSequence } from "./resolve-sequence";
import type { ActionSequenceConfig, TransitionDefaults } from "./types";

export const canSetTransitionDefaults = (
  resolved: ResolvedActionSequence,
  object: Pick<ControlledObjectConfig, "id" | "enabledVirtualAxes">,
): boolean => {
  const axes = controlledAxesOf(resolved, object);
  return axes.length === 1 && axes[0] === "v1";
};

/** 准备指令的速度和加减速度均按 uint16 × 0.1 编码。 */
const rateLimit = (value: number) => Math.min(65535, Math.floor(value * 10 + 1e-8)) / 10;

export const transitionLimits = (speed: number, acceleration: number): TransitionDefaults => ({
  speed: rateLimit(speed),
  acceleration: rateLimit(acceleration),
});

export const transitionDefaultsFor = (
  object: ControlledObjectConfig,
  motors: readonly MotorConfig[],
  axis: VirtualAxisId = "v1",
): { defaults: TransitionDefaults; limits: TransitionDefaults } => {
  const max = maxVadFor(object, motors, axis);
  const [speed, acceleration] = defaultVadFor(object, axis, max);
  const limits = transitionLimits(max[0], max[1]);
  return {
    defaults: {
      speed: Math.min(speed, limits.speed),
      acceleration: Math.min(acceleration, limits.acceleration),
    },
    limits,
  };
};

export const withTransitionDefaults = (
  sequence: ActionSequenceConfig,
  objectId: number,
  value: TransitionDefaults | undefined,
): ActionSequenceConfig => {
  const { transitionDefaultsByObject, ...rest } = sequence;
  const previous = transitionDefaultsByObject?.[objectId];
  if (previous?.speed === value?.speed && previous?.acceleration === value?.acceleration) return sequence;
  const next = { ...transitionDefaultsByObject };
  if (value) next[objectId] = value;
  else delete next[objectId];
  return Object.keys(next).length ? { ...rest, transitionDefaultsByObject: next } : rest;
};
