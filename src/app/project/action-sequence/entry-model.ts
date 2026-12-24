import {
  AXIS_NAMES, hpyOf, pythonRoundInt, type AlgorithmModel, type AxisName, type Hpy, type NearestParameters,
} from "./algorithm-params";

/** 强制和非强制的输入都按 PLC + 模型匹配反馈。下发时又只按 model_id 找设备。 */
export type EntryModel = {
  model: AlgorithmModel;
  current: Hpy;
  lower: Hpy;
  upper: Hpy;
  axes: readonly AxisName[];
  periods: Hpy;
};

export type ModelClock = {
  first: number;
  last: number;
  begin: number;
  end: number;
};

export const modelClock = (first: number, last: number, reverse: boolean, count: number): ModelClock => {
  if (!Number.isFinite(first) || !Number.isFinite(last) || first >= last) throw new Error("模型循环周期无效");
  const duration = count ? (last - first) * count : Infinity;
  return { first, last, begin: reverse ? last - duration : first, end: reverse ? last : first + duration };
};

/** 保留小位移的精度，正好半周期时取正向。 */
export const axisDelta = (delta: number, period = 0): number => {
  if (!period) return delta;
  const value = delta % period;
  if (value > period / 2) return value - period;
  return value <= -period / 2 ? value + period : value;
};

/** 两个脚本都使用虚轴行程。强制多点摆仅在 Y 接近整圈倍数时走 PLC 原生周期。 */
export const axisPeriods = (model: AlgorithmModel, forced: boolean): Hpy => {
  const periods: Hpy = [0, 0, 0];
  if (model.model_type !== 4 && model.model_type !== 7) return periods;
  const i = model.model_type === 4 ? 0 : 2;
  const low = model.min_position_HPY![i]!;
  const high = model.max_position_HPY![i]!;
  const span = high - low;
  if (forced && i === 2) {
    const period = pythonRoundInt(span / 360) * 360;
    const tolerance = Math.min(0.01, Math.max(1e-6, 8 * 2 ** -23 * Math.max(1, Math.abs(low), Math.abs(high), period)));
    if (period >= 360 && Math.abs(span - period) <= tolerance) periods[2] = period;
  } else {
    if (!Number.isFinite(span) || span < 0) throw new Error(`模型${model.model_id}的行程无效`);
    if (i === 0) periods[0] = span;
    else periods[2] = span;
  }
  return periods;
};

export const readEntryModels = (
  { models, runtime, command }: NearestParameters,
  tolerance: number,
): EntryModel[] => {
  if (!models?.length) throw new Error("模型列表不能为空");
  if (new Set(models.map((model) => model.model_id)).size !== models.length) {
    throw new Error("上位机按 model_id 配对，模型编号不能重复");
  }
  const states = new Map<string, NearestParameters["runtime"]["models"][number]>();
  for (const state of runtime.models) {
    const key = `${state.plc_id}:${state.model_id}`;
    if (states.has(key)) throw new Error(`模型${key}的实时反馈重复`);
    states.set(key, state);
  }
  const forced = command.trajectory_run;
  return models.map((model) => {
    const key = `${model.plc_id}:${model.model_id}`;
    const state = states.get(key);
    if (!state) throw new Error(`模型('${model.plc_id}', ${model.model_id})缺少实时反馈`);
    const axes = model.prepare_axes ?? model.follow_axes ?? model.active_axes ?? AXIS_NAMES;
    if (!forced && (!axes.length || [...axes].some((axis) => !AXIS_NAMES.includes(axis)))) {
      throw new Error(`模型${key}必须明确指定有效的准备轴H、P或Y`);
    }
    const lower = hpyOf(model.min_position_HPY, `模型${key}的min_position_HPY`);
    const upper = hpyOf(model.max_position_HPY, `模型${key}的max_position_HPY`);
    if (lower.some((lo, i) => lo > upper[i]!)) throw new Error(`模型${key}行程上下限颠倒`);
    const current = hpyOf(state.position_HPY, `模型${key}的反馈位置`);
    const velocity = hpyOf(state.velocity_HPY, `模型${key}的反馈速度`);
    if (state.standstill !== true || velocity.some((v) => Math.abs(v) > tolerance)) {
      throw new Error(`模型${key}尚未停稳，无法计算就近接入`);
    }
    const periods = axisPeriods(model, forced);
    if (!forced) {
      const i = model.model_type === 4 ? 0 : 2;
      if ((model.model_type === 4 || model.model_type === 7) && !periods[i] && axes.includes(AXIS_NAMES[i]!)) {
        throw new Error(`模型${model.model_id}的${AXIS_NAMES[i]}轴周期无效`);
      }
    }
    return { model, axes, lower, upper, current, periods };
  });
};
