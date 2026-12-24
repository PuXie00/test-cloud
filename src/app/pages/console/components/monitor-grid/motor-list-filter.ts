import { MOTOR_STATUS_LABEL, motorRuntimeStatusFromLive, type MotorRuntimeStatus } from "./monitor-status";
import type { MotorMonitorRow } from "./motor-monitor-rows";

/** 状态筛选里的「仅选中」：跟着 3D、列表里的选择走，和状态二选一 */
export const SELECTED_ONLY = "selected";

/** 「负载偏高」：只看负载率标黄的 */
const LOAD_HIGH_ONLY = "loadHigh";

/** 监控、调试两个电机列表的筛选；状态按列表里显示的算，有报警码的都在「报警」里 */
export type MotorFilter = "all" | typeof SELECTED_ONLY | typeof LOAD_HIGH_ONLY | MotorRuntimeStatus;

export const MOTOR_FILTER_OPTIONS: { value: MotorFilter; label: string }[] = [
  { value: "all", label: "全部状态" },
  { value: SELECTED_ONLY, label: "仅选中" },
  { value: LOAD_HIGH_ONLY, label: "负载偏高" },
  ...(["powerOff", "error", "idle", "moving"] as const).map((value) => ({ value, label: MOTOR_STATUS_LABEL[value] })),
];

export const motorPassesFilter = (motor: MotorMonitorRow, filter: MotorFilter, selected: boolean): boolean => {
  if (filter === "all") return true;
  if (filter === SELECTED_ONLY) return selected;
  if (filter === LOAD_HIGH_ONLY) return motor.loadHigh;
  return motorRuntimeStatusFromLive(motor) === filter;
};
