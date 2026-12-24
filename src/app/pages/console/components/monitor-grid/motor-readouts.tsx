import { cn } from "@/app/components/ui/utils";
import {
  formatLengthFamilyValue,
  getDisplayLengthFamilyUnit,
  type DisplayLengthUnit,
} from "@/app/project/display-length-units";
import { MotorStatusBadge } from "../build-debug/motor-status-badge";
import type { MotorMonitorSnapshot } from "./monitor-data";
import { formatMotorLoadRate } from "./monitor-format";
import { motorRuntimeStatusFromLive } from "./monitor-status";

/** 监控、调试两个电机列表共用的读数，同一台电机在两边的列名、单位、写法都一样 */
export type MotorReadoutKey =
  | "actualLoadRate"
  | "actualTemperature"
  | "actualSpeed"
  | "actualPosition"
  | "actualTorque";

export const MOTOR_READOUT_LABEL: Record<MotorReadoutKey, string> = {
  actualLoadRate: "负载率",
  actualTemperature: "温度",
  actualSpeed: "速度",
  actualPosition: "位置",
  actualTorque: "力矩",
};

const POSITION_UNIT = "mm";
const SPEED_UNIT = "mm/s";
/** 位置、速度都到 0.1 */
const LENGTH_PRECISION = 1;

/** 跟在列名后面的单位，随会话长度单位变；其余几项的单位写在数值后面 */
export const motorReadoutUnit = (key: MotorReadoutKey, display: DisplayLengthUnit): string | undefined => {
  if (key === "actualPosition") return getDisplayLengthFamilyUnit(POSITION_UNIT, display);
  if (key === "actualSpeed") return getDisplayLengthFamilyUnit(SPEED_UNIT, display);
  return undefined;
};

/** 线性轴按会话长度单位换算；无极旋转轴是角度，自己带单位 */
export const formatMotorPosition = (
  value: number,
  rotary: boolean,
  display: DisplayLengthUnit,
  trimTrailingZeros = true,
): string => {
  const options = { canonicalPrecision: LENGTH_PRECISION, trimTrailingZeros };
  return rotary
    ? `${formatLengthFamilyValue(value, "°", display, options)}°`
    : formatLengthFamilyValue(value, POSITION_UNIT, display, options);
};

type MotorReadings = Pick<MotorMonitorSnapshot, MotorReadoutKey> & { rotary: boolean };

/** 没有读数写「—」 */
export const formatMotorReadout = (motor: MotorReadings, key: MotorReadoutKey, display: DisplayLengthUnit): string => {
  const value = motor[key];
  if (value === null) return "—";
  switch (key) {
    case "actualLoadRate":
      return formatMotorLoadRate(value);
    case "actualTemperature":
      return `${Math.round(value)}°`;
    case "actualTorque":
      return `${Math.round(value)}%`;
    case "actualPosition":
      return formatMotorPosition(value, motor.rotary, display);
    case "actualSpeed":
      return motor.rotary
        ? `${formatLengthFamilyValue(value, "°/s", display, { canonicalPrecision: LENGTH_PRECISION })}°/s`
        : formatLengthFamilyValue(value, SPEED_UNIT, display, { canonicalPrecision: LENGTH_PRECISION });
  }
};

/** 超限的读数，两个列表都只把这个数值标黄 */
export const isMotorReadoutHigh = (
  motor: { loadHigh: boolean; temperatureHigh: boolean },
  key: MotorReadoutKey,
): boolean =>
  (key === "actualLoadRate" && motor.loadHigh) || (key === "actualTemperature" && motor.temperatureHigh);

/** 报警的电机整行红底 */
export const ALARM_ROW_CLASS = "bg-danger/45";

type MotorTextProps = {
  children: string;
  /** 所在行是报警的红底 */
  alarmed: boolean;
  /** 这个列表里主要看的读数 */
  strong?: boolean;
  /** 超限：只把这个数值标黄 */
  warn?: boolean;
  className?: string;
};

/** 列表里的一个等宽数值 */
export const MotorText = ({ children, alarmed, strong, warn, className }: MotorTextProps) => (
  <span
    className={cn(
      "whitespace-nowrap font-mono text-mono-sm tabular-nums",
      warn
        ? "text-warning"
        : alarmed
          ? strong ? "text-danger-foreground" : "text-danger-foreground/80"
          : strong ? "text-foreground" : "text-muted-foreground",
      className,
    )}
  >
    {children}
  </span>
);

/** 状态，报警码直接跟在后面 */
export const MotorStatusCell = ({ motor }: {
  motor: Pick<MotorMonitorSnapshot, "live" | "axisStatus" | "driveAlarmCode">;
}) => (
  <span className="inline-flex items-center gap-1.5">
    <MotorStatusBadge status={motorRuntimeStatusFromLive(motor)} />
    {motor.live && motor.driveAlarmCode ? <MotorText alarmed strong>{String(motor.driveAlarmCode)}</MotorText> : null}
  </span>
);

/** 「吊3 #107」；没绑定物体的只有编号。型号名悬停可见 */
export const MotorName = ({ motor, alarmed }: {
  motor: Pick<MotorMonitorSnapshot, "id" | "displayName"> & { hoistLabel: string | null };
  alarmed: boolean;
}) => (
  <span
    className={cn("truncate whitespace-nowrap", alarmed ? "text-danger-foreground" : "text-foreground")}
    title={motor.displayName}
  >
    {motor.hoistLabel && `${motor.hoistLabel} `}
    <MotorText alarmed={alarmed}>{`#${motor.id}`}</MotorText>
  </span>
);
