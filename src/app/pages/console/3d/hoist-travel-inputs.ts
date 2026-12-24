import type { HoistMotorState, HoistTravelDirection, HoistTravelInput } from "@/app/viz3d";
import type { MotorMonitorSnapshot } from "../components/monitor-grid/monitor-data";
import { motorRuntimeStatusFromLive, type MotorRuntimeStatus } from "../components/monitor-grid/monitor-status";
import type { Motor } from "../components/right-sidebar/config-wizard/config-wizard-types";
import {
  AXIS_TYPE,
  MOTOR_DRIVE_PARAM_IDS,
  resolveAxisType,
} from "../components/right-sidebar/property-forms/motor-drive-params";

/** 驱动参数 axisDirection：0 正向，1 反向；缺省按正向（与下发 PLC 的取值一致） */
const AXIS_DIRECTION_REVERSE = 1;

const axisDirectionOf = (params: Motor["params"] | undefined): HoistTravelDirection =>
  Number(params?.[MOTOR_DRIVE_PARAM_IDS.axisDirection]) === AXIS_DIRECTION_REVERSE
    ? "reverse"
    : "forward";

const HOIST_STATE: Record<MotorRuntimeStatus, HoistMotorState> = {
  powerOff: "idle",
  idle: "idle",
  moving: "moving",
  error: "alarm",
};

/**
 * 已绑定吊点、在线的电机 → 吊点显示输入。
 * 整机画的物体（isWhole）已经在实际位置上，它的电机只给状态、不给行程，再画一段就重复了。
 */
export const hoistTravelInputs = (
  motors: readonly Pick<Motor, "id" | "axisType" | "controlledObjectId" | "params">[],
  snapshots: readonly Pick<MotorMonitorSnapshot, "id" | "live" | "actualPosition" | "axisStatus" | "driveAlarmCode">[],
  isWhole: (objectId: number) => boolean,
): HoistTravelInput[] => {
  const snapshotById = new Map(snapshots.map((snapshot) => [snapshot.id, snapshot]));
  return motors.flatMap((motor): HoistTravelInput[] => {
    const snapshot = snapshotById.get(motor.id);
    if (motor.controlledObjectId == null || !snapshot?.live) return [];
    return [
      {
        motorId: String(motor.id),
        axisKind: resolveAxisType(motor.axisType) === AXIS_TYPE.continuous ? "rotary" : "linear",
        direction: axisDirectionOf(motor.params),
        position: isWhole(motor.controlledObjectId) ? null : snapshot.actualPosition,
        state: HOIST_STATE[motorRuntimeStatusFromLive(snapshot)],
      },
    ];
  });
};
