import { formatAxisLabel } from "../right-sidebar/config-wizard/axis-utils";
import type { ControlledObject, Motor } from "../right-sidebar/config-wizard/config-wizard-types";
import { AXIS_TYPE, resolveAxisType } from "../right-sidebar/property-forms/motor-drive-params";
import { TEMPERATURE_ALARM_C } from "../build-debug/build-debug-types";
import type { MotorMonitorSnapshot } from "./monitor-data";

/** 电机监控表的一行：实时读数，加上这台电机吊在哪个物体的哪个点 */
export type MotorMonitorRow = MotorMonitorSnapshot & {
  /** 没绑定物体为 null */
  objectId: number | null;
  objectName: string | null;
  objectColor: string | null;
  /** 所属物体未耦合，这台可以单独动 */
  uncoupled: boolean;
  /** 吊1、吊2…；没绑定物体为 null */
  hoistLabel: string | null;
  /** 无极旋转轴：位置、速度是角度 */
  rotary: boolean;
  loadHigh: boolean;
  temperatureHigh: boolean;
};

const LOAD_HIGH_RATIO = 0.8;

/** 电机到这个温度就算偏高，和调试页的告警一致 */
const isMotorTemperatureHigh = (temperature: number | null): boolean =>
  temperature !== null && temperature >= TEMPERATURE_ALARM_C;

/** 负载率到「负载率上限」的八成就算偏高；上限没填或填 0（关闭）时按 100% 算 */
export const isMotorLoadHigh = (loadRate: number | null, loadLimit: Motor["params"][string] | undefined): boolean => {
  const limit = Number(loadLimit);
  return loadRate !== null && loadRate >= (limit > 0 ? limit : 100) * LOAD_HIGH_RATIO;
};

/** 按物体、吊点的顺序排，同一物体的电机挨着；没绑定物体的按工程顺序排在最后 */
export const buildMotorMonitorRows = (
  snapshots: readonly MotorMonitorSnapshot[],
  objects: readonly Pick<ControlledObject, "id" | "name" | "axes" | "color">[],
  motors: readonly Pick<Motor, "id" | "axisType" | "controlledObjectId" | "axisKey" | "params">[],
  uncoupledIds: ReadonlySet<number>,
): MotorMonitorRow[] => {
  const motorById = new Map(motors.map((motor) => [motor.id, motor]));
  const objectIndexById = new Map<number | null, number>(objects.map((object, index) => [object.id, index]));

  return snapshots
    .map((snapshot) => {
      const motor = motorById.get(snapshot.id);
      const objectIndex = objectIndexById.get(motor?.controlledObjectId ?? null) ?? objects.length;
      const object = objects[objectIndex];
      const axisIndex = object?.axes.findIndex((axis) => axis.key === motor?.axisKey) ?? -1;
      const row: MotorMonitorRow = {
        ...snapshot,
        objectId: object?.id ?? null,
        objectName: object?.name ?? null,
        objectColor: object?.color ?? null,
        uncoupled: object !== undefined && uncoupledIds.has(object.id),
        hoistLabel: axisIndex < 0 ? null : formatAxisLabel(axisIndex),
        rotary: resolveAxisType(motor?.axisType) === AXIS_TYPE.continuous,
        loadHigh: isMotorLoadHigh(snapshot.actualLoadRate, motor?.params.loadHigh),
        temperatureHigh: isMotorTemperatureHigh(snapshot.actualTemperature),
      };
      return { row, objectIndex, axisIndex };
    })
    .sort((a, b) => a.objectIndex - b.objectIndex || a.axisIndex - b.axisIndex)
    .map((item) => item.row);
};

/** 未耦合物体的电机：台数，以及有读数的几台现在各在哪 */
export type UncoupledMotors = { count: number; positions: number[] };

export const groupUncoupledMotors = (
  rows: readonly MotorMonitorRow[],
  uncoupledIds: ReadonlySet<number>,
): ReadonlyMap<number, UncoupledMotors> => {
  const byObject = new Map<number, UncoupledMotors>();
  for (const id of uncoupledIds) byObject.set(id, { count: 0, positions: [] });
  for (const { objectId, actualPosition } of rows) {
    const motors = objectId === null ? undefined : byObject.get(objectId);
    if (!motors) continue;
    motors.count += 1;
    if (actualPosition !== null) motors.positions.push(actualPosition);
  }
  return byObject;
};

/** 搜索范围和表里「物体」「电机」「名称」三列看到的一致 */
export const motorRowMatches = (row: MotorMonitorRow, search: string): boolean =>
  [row.objectName, row.hoistLabel, `#${row.id}`, row.displayName]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()
    .includes(search.toLowerCase());
