import { DIMENSION_KEY_TO_VIRTUAL_AXIS, VIRTUAL_AXES } from "@/app/project/manual-jog";
import type { VirtualAxisId, VirtualAxisValues } from "@/app/project/project-document-types";
import { roundProjectCoordinate } from "@/app/project/project-quantity";
import {
  clockwiseSign,
  isRotaryAxis,
  rotaryTravel,
  splitTravel,
  wrapTurn,
  type RotaryApproach,
  type RotaryAxisId,
} from "@/app/project/rotary-travel";
import type { ControlledObjectSnapshot } from "../../monitor-grid/monitor-data";
import { applyTurnChange, type RotaryTurnChange, type RotaryTurnItem } from "../../rotary-turn-control";
import {
  clampToAxisRange,
  shadowBaseValues,
  type AxisRange,
  type GoReadyEntry,
} from "../../../hooks/go-ready";
import { intersectAxisRange, type AxisEditMode } from "../../action-builder/virtual-axis-edit";
import { virtualAxisRangeFor, type AxisRangeSource } from "./dimension-axis-range";

/**
 * 维度控制的批量编辑规则，和动作页「多选位姿」一致：
 * - 显示所选物体虚轴的并集（按虚轴 id，不是按位置）
 * - 绝对：各物体值相同时显示该值，不同时显示 --；物体的值 = 已设的 GO 目标，没设目标就是当前监控位置
 *   （离线时没有监控位置，从断开前最后的位置或安装姿态起，见 shadowBaseValues）
 * - 相对：输入从 0 开始，确认后保留增量；每次写入优先使用已设 GO 目标为基准，否则使用当前位置
 * - 单位只有在所有会被写入的物体一致时才显示
 * - 绝对输入的上下限是各物体行程的交集，写入时再按每个物体自己的行程截断
 * - 没有该虚轴的物体不写入
 * 不同的只有一点：写入不是直接动物体，而是设为 GO 目标（影子模型），按 GO 才执行。
 */

export type DimensionParticipant = {
  /** String(物体 id)，和 GO 准备条目的 objectId 一致 */
  objectId: string;
  snapshot: ControlledObjectSnapshot;
  /** 物体启用的虚轴（取自描述的维度，按 v1→v3 排列） */
  axes: readonly VirtualAxisId[];
  /** 各虚轴的标准单位（mm / °） */
  unitByAxis: Partial<Record<VirtualAxisId, string>>;
  /** 各虚轴的行程，没有配置时缺省 */
  ranges: Partial<Record<VirtualAxisId, AxisRange>>;
  /** 没有行程尽头的转动轴；sign 是数值增大时俯视的方向，1 顺时针，-1 逆时针 */
  rotary?: { axis: RotaryAxisId; sign: 1 | -1 };
};

export type DimensionWrite = {
  mode: AxisEditMode;
  axis: VirtualAxisId;
  value: number;
};

/** 直接改位姿的写入；turn 是转动轴多转多少度，俯视顺时针为正 */
export type PoseDimensionWrite = Omit<DimensionWrite, "mode"> & { mode: AxisEditMode | "turn" };

export type DimensionWriteResult = {
  entries: GoReadyEntry[];
  /** 相对模式下有物体缺少已设目标和监控位置，无法算出基准而被跳过 */
  missingPosition: boolean;
};

export const buildDimensionParticipants = (
  snapshots: readonly ControlledObjectSnapshot[],
  objects: readonly AxisRangeSource[],
): DimensionParticipant[] => {
  const objectById = new Map(objects.map((object) => [object.id, object]));
  return snapshots.map((snapshot) => {
    const axes: VirtualAxisId[] = [];
    const unitByAxis: Partial<Record<VirtualAxisId, string>> = {};
    for (const dim of snapshot.descriptor.dimensions) {
      const axis = DIMENSION_KEY_TO_VIRTUAL_AXIS[dim.key];
      if (!axis || axes.includes(axis)) continue;
      axes.push(axis);
      unitByAxis[axis] = dim.unit;
    }
    const object = objectById.get(snapshot.descriptor.id);
    const ranges: Partial<Record<VirtualAxisId, AxisRange>> = {};
    for (const axis of axes) {
      const range = object ? virtualAxisRangeFor(object, axis) : undefined;
      if (range) ranges[axis] = range;
    }
    const rotaryAxis = object && axes.find((axis) => isRotaryAxis(object.controlType, axis));
    return {
      objectId: String(snapshot.descriptor.id),
      snapshot,
      axes: VIRTUAL_AXES.filter((axis) => axes.includes(axis)),
      unitByAxis,
      ranges,
      ...(rotaryAxis && object
        ? { rotary: { axis: rotaryAxis as RotaryAxisId, sign: clockwiseSign(object.controlType, object.modelRunDirection) } }
        : {}),
    };
  });
};

/** 会被这根虚轴的写入影响的物体 */
export const writableParticipants = (
  participants: readonly DimensionParticipant[],
  axis: VirtualAxisId,
): DimensionParticipant[] => participants.filter((item) => item.axes.includes(axis));

export const unionAxes = (participants: readonly DimensionParticipant[]): VirtualAxisId[] =>
  VIRTUAL_AXES.filter((axis) => participants.some((item) => item.axes.includes(axis)));

/** 所有会被写入的物体单位一致才返回，否则不显示单位 */
export const axisUnit = (
  participants: readonly DimensionParticipant[],
  axis: VirtualAxisId,
): string | undefined => {
  const units = writableParticipants(participants, axis).map((item) => item.unitByAxis[axis]);
  const [first] = units;
  return first !== undefined && units.every((unit) => unit === first) ? first : undefined;
};

/** 绝对输入的上下限：各物体行程的交集；没有交集或没有行程时不设 */
export const axisInputRange = (
  participants: readonly DimensionParticipant[],
  axis: VirtualAxisId,
): { min?: number; max?: number } =>
  intersectAxisRange(
    writableParticipants(participants, axis).flatMap((item) => {
      const range = item.ranges[axis];
      return range ? [range] : [];
    }),
  );

/** 比较和显示都按输入框的精度（一位小数）；+ 0 把 -0 变成 0 */
const roundToInputPrecision = (value: number): number => Math.round(value * 10) / 10 + 0;

/**
 * 绝对模式的显示值：每个物体取已设的 GO 目标，没设目标就取当前监控位置；
 * 各物体一致时显示该值，不一致或没有位置数据时返回 undefined（显示 --）。
 */
export const sharedAxisValue = (
  participants: readonly DimensionParticipant[],
  axis: VirtualAxisId,
  armedTargetsByObjectId: Readonly<Record<string, VirtualAxisValues>>,
): number | undefined =>
  sharedRoundedValue(
    writableParticipants(participants, axis).map(
      (item) =>
        armedTargetsByObjectId[item.objectId]?.[axis] ??
        shadowBaseValues(item.snapshot, item.axes)[axis],
    ),
  );

const sharedRoundedValue = (raw: readonly (number | undefined)[]): number | undefined => {
  const values = raw.map((value) => (value === undefined ? undefined : roundToInputPrecision(value)));
  const [shared] = values;
  if (shared === undefined || values.some((value) => value !== shared)) return undefined;
  return shared;
};

/**
 * 把一次虚轴输入转成每个物体的 GO 目标：
 * - 绝对：该轴 = 输入值；相对：该轴 = 已设目标（缺省时取当前监控位置） + 增量
 * - 每个物体按自己的行程截断；没有这根虚轴的物体不写
 * - 转动轴的目标收进 0–360°；相对加减改的是总转角，转过半圈、整圈时方向和圈数跟着变
 * - 物体第一次进入 GO 准备时，其余虚轴保持当前位置（和输入框里看到的一致），写进目标，
 *   否则按 GO 时没写的轴会被当成 0；已经有目标的物体只改这一根轴
 */
export const buildDimensionEntries = (
  participants: readonly DimensionParticipant[],
  write: DimensionWrite,
  armedTargetsByObjectId: Readonly<Record<string, VirtualAxisValues>> = {},
  armedApproaches: Readonly<Record<string, RotaryApproach | undefined>> = {},
): DimensionWriteResult => {
  const { mode, axis, value } = write;
  const entries: GoReadyEntry[] = [];
  let missingPosition = false;

  for (const item of writableParticipants(participants, axis)) {
    const armed = armedTargetsByObjectId[item.objectId];
    const current = shadowBaseValues(item.snapshot, item.axes);
    const target: VirtualAxisValues = {};
    const rotary = item.rotary?.axis === axis;
    let approach: RotaryApproach | undefined;

    if (mode === "rel") {
      if (value === 0) continue;
      const base = armed?.[axis] ?? current[axis];
      if (base === undefined) {
        missingPosition = true;
        continue;
      }
      const from = current[axis];
      if (rotary && from !== undefined) {
        const planned = armed?.[axis] === undefined ? 0 : rotaryTravel(from, armed[axis], armedApproaches[item.objectId]);
        const turned = splitTravel(from, planned + value);
        target[axis] = wrapTurn(roundProjectCoordinate(turned.target));
        approach = turned.approach;
      } else {
        target[axis] = rotary ? wrapTurn(base + value) : clampToAxisRange(base + value, item.ranges[axis]);
      }
    } else {
      target[axis] = rotary ? wrapTurn(value) : clampToAxisRange(value, item.ranges[axis]);
    }

    if (!armed) {
      for (const other of item.axes) {
        if (other === axis) continue;
        const held = current[other];
        if (held !== undefined) target[other] = clampToAxisRange(held, item.ranges[other]);
      }
    }

    entries.push({ objectId: item.objectId, target, current, ...(approach ? { approach } : {}) });
  }

  return { entries, missingPosition };
};

/** 这根轴在所选物体上都是转动轴（混着升降的不算），才给方向和圈数 */
export const rotaryParticipants = (
  participants: readonly DimensionParticipant[],
  axis: VirtualAxisId,
): DimensionParticipant[] => {
  const group = writableParticipants(participants, axis);
  return group.every((item) => item.rotary?.axis === axis) ? group : [];
};

type ArmedEntry = Pick<GoReadyEntry, "target" | "approach">;

/** 各台从实际位置转到目标：没设目标的就停在原地 */
export const rotaryTurnItems = (
  participants: readonly DimensionParticipant[],
  axis: VirtualAxisId,
  armed: ReadonlyMap<string, ArmedEntry>,
): RotaryTurnItem[] =>
  rotaryParticipants(participants, axis).map((item) => {
    const entry = armed.get(item.objectId);
    const from = shadowBaseValues(item.snapshot, item.axes)[axis];
    return { from, target: entry?.target[axis] ?? from, approach: entry?.approach, sign: item.rotary!.sign };
  });

/** 改方向、圈数：目标角度不动。还没设目标的停回原来的角度，可以原地转整圈 */
export const buildTurnEntries = (
  participants: readonly DimensionParticipant[],
  axis: VirtualAxisId,
  change: RotaryTurnChange,
  armed: ReadonlyMap<string, ArmedEntry>,
): DimensionWriteResult => {
  const targets = Object.fromEntries([...armed].map(([id, entry]) => [id, entry.target]));
  let missingPosition = false;
  const entries = rotaryParticipants(participants, axis).flatMap((item): GoReadyEntry[] => {
    const entry = armed.get(item.objectId);
    const target = entry?.target[axis] ?? shadowBaseValues(item.snapshot, item.axes)[axis];
    if (target === undefined) {
      missingPosition = true;
      return [];
    }
    const written = buildDimensionEntries([item], { mode: "abs", axis, value: roundProjectCoordinate(target) }, targets);
    const approach = applyTurnChange({ approach: entry?.approach, sign: item.rotary!.sign }, change);
    return written.entries.map((next) => ({ ...next, approach }));
  });
  return { entries, missingPosition };
};
