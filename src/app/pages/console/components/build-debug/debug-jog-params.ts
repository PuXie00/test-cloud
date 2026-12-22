import { panelJogSpeedLimit } from "@shared/panel/jog";
import type { Motor } from "../right-sidebar/config-wizard/config-wizard-types";

export type MotorJogParams = { velocity: number; acceleration: number };

export function motorAxisDirection(motor: Pick<Motor, "params">): 0 | 1 | null {
  const direction = motor.params?.axisDirection ?? 0;
  if (direction === 0 || direction === "0") return 0;
  if (direction === 1 || direction === "1") return 1;
  return null;
}

/** 缺少工程上限时只能依靠主控默认档。已配置的无效上限不能当成无限制。 */
export function motorSpeedLimit(motor: Pick<Motor, "params">): number | undefined {
  const value = motor.params?.maxAxisVelocity;
  if (value == null) return undefined;
  return typeof value === "boolean" ? 0 : panelJogSpeedLimit(Number(value));
}
