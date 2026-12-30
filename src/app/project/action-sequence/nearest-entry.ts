import {
  AXIS_NAMES, COEFFICIENT_NAMES, bisectRight, fsum, hpyOf, nextAfter, pythonMod, ulp,
  type CoefficientPiece, type Hpy, type NearestParameters,
} from "./algorithm-params";
import { axisDelta, modelClock, readEntryModels, type EntryModel, type ModelClock } from "./entry-model";
import { BinaryHeap } from "./speed-interval";

/** python/就近算法/强制/强制就近.py 的 calculate_nearest_entry。 */
export type NearestEntryModelResult = {
  model_id: number;
  current_HPY: Hpy;
  target_HPY: Hpy;
  velocity_HPY: Hpy;
  acceleration_HPY: Hpy;
  deceleration_HPY: Hpy;
  execute_HPY: [boolean, boolean, boolean];
};

export type NearestEntryResult = {
  prepare_time_ms: number;
  prepare_time_ms_ceil: number;
  selected_curve_time_ms: number;
  reverse: boolean;
  effective_loop_count: number;
  motor_limit_scale: number;
  devices: { plc_id: string; models: NearestEntryModelResult[] }[];
};

const MAX_MS = 0xffffffff;

type Curve = EntryModel & {
  count: number;
  starts: number[];
  pieces: CoefficientPiece[];
};
type Track = Curve & { clock: ModelClock };
type Axis = {
  track: Track;
  i: number;
  enabled: boolean;
  velocity: number;
  selectionSpeed: number;
  acceleration: number;
  constant: boolean;
  /** 转动轴的曲线是累计角度，可以超过 360°，只按除以 360 的余数比 */
  turning: boolean;
};

const prepareCurve = (source: EntryModel): Curve => {
  const { model, current, lower, upper, periods } = source;
  const kind = model.model_type;
  if (![2, 3, 4, 7, 9].includes(kind)) throw new Error(`不支持的模型类型：${kind}`);
  const count = kind === 7 || kind === 9 ? 3 : 1;
  if (kind === 4) {
    if (lower[0] > 0 || upper[0] < 0 ||
        [lower[0], upper[0]].some((v) => Math.abs(v - Math.round(v / 360) * 360) > 1e-6)) {
      throw new Error(`模型${model.model_id}的H轴上下限须包含0且均为360°的整数倍`);
    }
    if (periods[0]) current[0] = lower[0] + pythonMod(current[0] - lower[0], periods[0]);
  }
  for (let i = 0; i < count; i++) {
    const valid = i === 2 && periods[2]
      ? current[2] >= lower[2] && current[2] < lower[2] + periods[2]
      : current[i]! >= lower[i]! - 1e-9 && current[i]! <= upper[i]! + 1e-9;
    if (!valid) throw new Error(`模型${model.model_id}的${AXIS_NAMES[i]}轴当前位置超出软行程`);
  }
  if (!model.segments?.length) throw new Error("模型列表和运动段不能为空");
  const pieces: CoefficientPiece[] = [];
  let previous = 0;
  for (const segment of model.segments) {
    const { start_frame: start, end_frame: end } = segment;
    if (![start, end].every((t) => Number.isInteger(t) && t >= 0 && t <= MAX_MS)) {
      throw new Error("原动作时间必须为无符号32位整数毫秒");
    }
    if (start < previous || start >= end) throw new Error("原动作段时间重叠或无效");
    let cursor = start;
    for (const piece of segment.coefficient_segments ?? [segment]) {
      if (piece.start_frame !== cursor || !Number.isFinite(piece.end_frame) ||
          !(cursor < piece.end_frame && piece.end_frame <= end)) throw new Error("系数阶段时间必须连续");
      for (const name of COEFFICIENT_NAMES) hpyOf(piece[name], `模型${model.model_id}的系数${name}`);
      pieces.push(piece as CoefficientPiece);
      cursor = piece.end_frame;
    }
    if (cursor !== end) throw new Error("系数阶段未覆盖完整运动段");
    previous = end;
  }
  return { ...source, count, pieces, starts: pieces.map((p) => p.start_frame) };
};

const position = (piece: CoefficientPiece, i: number, t: number): number =>
  piece.a[i]! + t * (piece.b[i]! + t * (piece.c[i]! + t * (piece.d[i]! + t * (piece.e[i]! + t * piece.f[i]!))));

const localFrame = ({ first, last, begin, end }: ModelClock, frame: number): number => {
  if (frame >= first && frame < last) return frame;
  if (frame <= begin) return first;
  if (frame >= end) return last;
  return first + pythonMod(frame - first, last - first);
};

const targetAt = (curve: Curve, frame: number, unit: number): Hpy => {
  const piece = curve.pieces[bisectRight(curve.starts, frame) - 1]!;
  const t = (Math.min(frame, piece.end_frame) - piece.start_frame) / unit;
  return [position(piece, 0, t), position(piece, 1, t), position(piece, 2, t)];
};

const effectiveLoopCount = (curves: Curve[], loops: number, unit: number, turns: boolean): number => {
  if (!Number.isInteger(loops) || loops < 0 || loops > 65535) throw new Error("循环次数无效");
  if (loops === 1) return 1;
  for (const curve of curves) {
    const { model, pieces } = curve;
    const first = model.segments[0]!;
    const last = model.segments[model.segments.length - 1]!;
    const start = first.start_HPY ?? pieces[0]!.start_HPY ?? targetAt(curve, first.start_frame, unit);
    const end = last.target_HPY ?? pieces[pieces.length - 1]!.target_HPY ?? targetAt(curve, last.end_frame, unit);
    const axes = model.follow_axes ?? model.active_axes ?? AXIS_NAMES;
    if (AXIS_NAMES.some((axis, i) => axes.includes(axis) &&
      Math.abs(turns ? axisDelta(start[i]! - end[i]!, curve.periods[i]) : start[i]! - end[i]!) > 0.001)) return 1;
  }
  return loops;
};

const isConstant = (track: Track, i: number): boolean =>
  track.pieces.every((p) => p.a[i] === track.pieces[0]!.a[i] &&
    !p.b[i] && !p.c[i] && !p.d[i] && !p.e[i] && !p.f[i]);

const prepareAxis = (track: Track, i: number, turns: boolean): Axis => {
  const { model } = track;
  const enabled = track.axes.includes(AXIS_NAMES[i]!);
  const v = model.default_velocity_HPY[i]!;
  const a = model.default_acceleration_HPY[i]!;
  const acceleration = Number.isFinite(a) && a > 0 && a <= model.max_acceleration_HPY[i]! &&
    a <= model.max_deceleration_HPY[i]! ? a : 0;
  // 无有效参数的轴只有在无需移动时才能接入。
  const velocity = Number.isFinite(v) && v > 0 && v <= model.max_velocity_HPY[i]! && acceleration > 0 ? v : 0;
  // 保留控台原有选帧口径。modelForStart 已把本次准备速度写入 max_velocity_HPY。
  const selectionSpeed = model.max_velocity_HPY[i]!;
  const turning = turns && track.periods[i]! > 0;
  return { track, i, enabled, velocity, acceleration, selectionSpeed, constant: isConstant(track, i), turning };
};

const distanceTo = ({ track, i, turning }: Axis, target: number): number => {
  const period = track.periods[i]!;
  if (turning) {
    const distance = Math.abs(axisDelta(target - track.current[i]!, period));
    return distance > 1e-12 ? distance : 0;
  }
  if (!(target >= track.lower[i]! - 1e-9 && target <= track.upper[i]! + 1e-9)) return Infinity;
  if (i === 2 && period && (target < 0 || target >= period)) return Infinity;
  let distance = Math.abs(target - track.current[i]!);
  if (period) {
    distance %= period;
    distance = Math.min(distance, period - distance);
  }
  return distance > 1e-12 ? distance : 0;
};

const costAt = (axis: Axis, frame: number, unit: number): number => {
  const { track, i, enabled, velocity } = axis;
  const local = localFrame(track.clock, frame);
  const piece = track.pieces[bisectRight(track.starts, local) - 1]!;
  const t = (Math.min(local, piece.end_frame) - piece.start_frame) / unit;
  const distance = distanceTo(axis, position(piece, i, t));
  if (!distance || (!enabled && distance <= 1e-5)) return 0;
  return enabled && velocity && axis.selectionSpeed > 0 ? distance / axis.selectionSpeed : Infinity;
};

/** 停止点所在公共段优先。只按运动模型的原动作段分界，循环接缝按需展开。 */
function* searchRanges(
  tracks: Track[], start: number, end: number, reference: number | null | undefined, reverse: boolean,
): Generator<[number, number]> {
  if (reference == null) {
    yield [start, end];
    return;
  }
  if (!Number.isInteger(reference) || reference < start || reference > end) {
    throw new Error("停止时间必须是动作范围内的整数毫秒");
  }
  const boundaries = tracks.filter((track) => ![0, 1, 2].every((i) => isConstant(track, i))).map(({ clock, model }) => {
    const offsets = new Set(model.segments.flatMap((s) => [s.start_frame - clock.first, s.end_frame - clock.first]));
    return { clock, offsets: [...offsets].sort((a, b) => a - b) };
  });
  let cursor = Math.min(end - 1, Math.max(start, reference - Number(reverse)));
  while (start <= cursor && cursor < end) {
    let left = start;
    let right = end;
    for (const { clock, offsets } of boundaries) {
      if (cursor < clock.begin) right = Math.min(right, clock.begin);
      else if (cursor >= clock.end) left = Math.max(left, clock.end);
      else {
        // begin 与 first 相差整圈，反向连续循环时从 first 取余可避免超大毫秒数损失精度。
        const offset = pythonMod(cursor - clock.first, clock.last - clock.first);
        const index = bisectRight(offsets, offset);
        left = Math.max(left, cursor - offset + offsets[index - 1]!);
        right = Math.min(right, cursor - offset + offsets[index]!);
      }
    }
    yield [left, right];
    cursor = reverse ? left - 1 : right;
  }
}

const BINOMIAL: readonly (readonly number[])[] = [
  [1],
  [1, 1],
  [1, 2, 1],
  [1, 3, 3, 1],
  [1, 4, 6, 4, 1],
  [1, 5, 10, 10, 5, 1],
];

/**
 * _forced_polynomial_position_bounds：0~5 次位置多项式在 u∈[uStart, uEnd] 上的保守外包，
 * 不拿两端采样冒充整段范围；三次以上换成 Bernstein 控制值。外包放宽到覆盖求值舍入，溢出时不剪枝。
 */
const polynomialPositionBounds = (
  coefficients: readonly number[],
  uStart: number,
  uEnd: number,
): [number, number] => {
  const terms = [...coefficients];
  while (terms.length > 1 && terms[terms.length - 1] === 0) terms.pop();
  const degree = terms.length - 1;
  const left = Math.min(uStart, uEnd);
  const right = Math.max(uStart, uEnd);
  try {
    const value = (u: number): number => {
      let result = 0;
      for (let index = terms.length - 1; index >= 0; index -= 1) result = result * u + terms[index]!;
      return result;
    };
    let values: number[];
    let scale: number;
    if (degree <= 2) {
      values = [value(left), value(right)];
      if (degree === 2 && terms[2] !== 0) {
        const vertex = -terms[1]! / (2 * terms[2]!);
        if (left < vertex && vertex < right) values.push(value(vertex));
      }
      scale = Math.max(1, ...values.map(Math.abs));
    } else {
      // u = left + (right-left)·x 换到 x∈[0,1]，再转成 Bernstein 控制值
      const width = right - left;
      const power = Array.from({ length: degree + 1 }, (_, k) =>
        fsum(
          Array.from({ length: degree - k + 1 }, (__, offset) => {
            const j = k + offset;
            return terms[j]! * BINOMIAL[j]![k]! * left ** (j - k) * width ** k;
          }),
        ),
      );
      values = Array.from({ length: degree + 1 }, (_, i) =>
        fsum(Array.from({ length: i + 1 }, (__, k) => (power[k]! * BINOMIAL[i]![k]!) / BINOMIAL[degree]![k]!)),
      );
      scale = Math.max(1, fsum(power.map(Math.abs)), ...values.map(Math.abs));
    }
    // 平移前的大项也可能相消：外包要覆盖原求值过程的舍入误差
    const radius = Math.max(Math.abs(left), Math.abs(right));
    scale = Math.max(scale, fsum(terms.map((coefficient, power) => Math.abs(coefficient) * radius ** power)));
    if (!Number.isFinite(scale) || !values.every(Number.isFinite)) {
      return [Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY];
    }
    const pad = Math.max(1e-12, 128 * ulp(scale));
    return [
      nextAfter(Math.min(...values) - pad, Number.NEGATIVE_INFINITY),
      nextAfter(Math.max(...values) + pad, Number.POSITIVE_INFINITY),
    ];
  } catch {
    // 外包溢出只放弃这次剪枝，不能误排除可能更近的区间
    return [Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY];
  }
};

/** 在单轮内包住所有系数阶段和段间保持，不跨接缝插值。 */
const axisBounds = (axis: Axis, left: number, right: number, unit: number): [number, number] => {
  const { track, i } = axis;
  const { pieces, starts, clock } = track;
  let lo = localFrame(clock, left);
  let hi = localFrame(clock, right);
  if (lo > hi || (clock.end - clock.begin > clock.last - clock.first && right - left >= clock.last - clock.first)) {
    lo = clock.first;
    hi = clock.last;
  }
  let low = Infinity;
  let high = -Infinity;
  for (let index = bisectRight(starts, lo) - 1; index < pieces.length; index++) {
    const piece = pieces[index]!;
    if (piece.start_frame > hi) break;
    const start = (Math.min(piece.end_frame, Math.max(lo, piece.start_frame)) - piece.start_frame) / unit;
    const end = (Math.min(hi, piece.end_frame) - piece.start_frame) / unit;
    const [a, b] = polynomialPositionBounds(COEFFICIENT_NAMES.map((k) => piece[k][i]!), start, end);
    low = Math.min(low, a);
    high = Math.max(high, b);
  }
  return [low, high];
};

const intervalCost = (axis: Axis, low: number, high: number): number => {
  const { track, i } = axis;
  const current = track.current[i]!;
  const period = track.periods[i]!;
  if (!axis.turning && (low > track.upper[i]! + 1e-9 || high < track.lower[i]! - 1e-9)) return Infinity;
  let distance = Math.max(0, low - current, current - high);
  if (period) {
    if (high - low >= period || current + Math.ceil((low - current) / period) * period <= high) return 0;
    distance = Math.min(Math.abs(axisDelta(low - current, period)), Math.abs(axisDelta(high - current, period)));
  }
  if (!axis.enabled) return distance <= 1e-5 ? 0 : Infinity;
  if (distance <= 1e-12) return 0;
  return axis.velocity && axis.selectionSpeed > 0 ? distance / axis.selectionSpeed : Infinity;
};

/** 原控台按最大归一化位移选帧，同分取运行方向上的首帧。只用包络排除不可能更优的区间。 */
const prepareSearch = (axes: Axis[], unit: number, reverse: boolean, fine: number, coarse: number) => {
  if (!Number.isInteger(fine) || !Number.isInteger(coarse) || fine <= 0 || coarse < fine) {
    throw new Error("搜索步长须为整数ms且0<细步长<=粗步长");
  }
  const varying = axes.filter((axis) => !axis.constant);
  let fixed = 0;
  let tolerance = 0;
  for (const axis of axes) {
    const { track, i, selectionSpeed } = axis;
    if (axis.constant) fixed = Math.max(fixed, costAt(axis, track.clock.first, unit));
    if (!axis.enabled || !(selectionSpeed > 0)) continue;
    const bounds = axisBounds(axis, track.clock.first, track.clock.last, unit);
    const scale = Math.max(1, Math.abs(track.current[i]!), ...bounds.filter(Number.isFinite).map(Math.abs));
    tolerance = Math.max(tolerance, Math.max(1e-12, 32 * ulp(scale)) / selectionSpeed);
  }
  return (start: number, end: number): number | undefined => {
    if (!Number.isFinite(fixed)) return undefined;
    const direction = reverse ? -1 : 1;
    const origin = reverse ? end : start;
    const span = end - start;
    if (!varying.length) return origin;
    let minimum = Infinity;
    // 相对全局最小值判同分，防止微小舍入误差逐帧累积。
    const ties = new BinaryHeap<{ offset: number; score: number }>((a, b) => a.offset - b.offset);
    const consider = (offset: number) => {
      let score = fixed;
      for (const axis of varying) {
        score = Math.max(score, costAt(axis, origin + direction * offset, unit));
        if (!Number.isFinite(score) || score > minimum + tolerance) return;
      }
      minimum = Math.min(minimum, score);
      while (ties.size && ties.peek()!.score > minimum + tolerance) ties.pop();
      if (!ties.size || offset < ties.peek()!.offset || score < ties.peek()!.score) ties.push({ offset, score });
    };

    // 粗网格先给出上界，细网格覆盖整个窗口，包括不对齐步长的末端。
    const scanGrid = (step: number) => {
      const visit = (first: number, last: number) => {
        if (first > last) return;
        const startOffset = first * step;
        const best = ties.peek();
        if (best && startOffset >= best.offset && best.score <= fixed + tolerance) return;
        if (last - first <= 7) {
          for (let j = first; j <= last; j++) consider(j * step);
          return;
        }
        const a = origin + direction * startOffset;
        const b = origin + direction * last * step;
        for (const axis of varying) {
          const bounds = axisBounds(axis, Math.min(a, b), Math.max(a, b), unit);
          const lower = intervalCost(axis, ...bounds);
          if (!Number.isFinite(lower) || lower > minimum + tolerance ||
              (best && startOffset >= best.offset && lower >= best.score)) return;
        }
        const middle = Math.floor((first + last) / 2);
        consider(middle * step);
        visit(first, middle - 1);
        visit(middle + 1, last);
      };
      visit(1, Math.floor((span - 1) / step));
    };
    consider(0);
    if (minimum === fixed) return origin;
    consider(span);
    scanGrid(coarse);
    if (fine !== coarse) scanGrid(fine);
    const selected = ties.peek();
    return selected && origin + direction * selected.offset;
  };
};

/** 各轴按本次参数独立停稳，最长时间向上取整给 1006。先到的轴保持等待。 */
export const forcedAxisSeconds = (distance: number, velocity: number, acceleration: number): number =>
  distance <= velocity ** 2 / acceleration
    ? 2 * Math.sqrt(distance / acceleration)
    : distance / velocity + velocity / acceleration;

export const calculateNearestEntry = (parameters: NearestParameters): NearestEntryResult => {
  const { command, settings } = parameters;
  if (command.trajectory_run !== true) throw new Error("当前算法仅支持强制轨迹");
  const { reverse = false, nearest_start: nearest = true, use_specified_time: specified = false } = command;
  if (![reverse, nearest, specified].every((v) => typeof v === "boolean")) {
    throw new Error("运行方向和启动方式必须为布尔值");
  }
  const unit = settings?.forced_coefficient_time_unit_ms;
  if (!unit || !Number.isFinite(unit) || unit <= 0) throw new Error("系数时间单位必须大于0");
  const curves = readEntryModels(parameters, 1e-7).map(prepareCurve);
  const turns = settings?.rotary_turns === true;
  const loops = effectiveLoopCount(curves, command.loop_count ?? (command.loop_once === false ? 0 : 1), unit, turns);
  const tracks = curves.map((curve) => {
    const { pieces } = curve;
    const clock = modelClock(pieces[0]!.start_frame, pieces[pieces.length - 1]!.end_frame, reverse, loops || 10000000);
    return { ...curve, clock };
  });
  const axes = tracks.map((track) => Array.from({ length: track.count }, (_, i) => prepareAxis(track, i, turns)));
  const start = Math.min(...tracks.map((track) => track.clock.first));
  const end = Math.max(...tracks.map((track) => track.clock.last));
  let frame: number | undefined;
  if (specified) {
    frame = command.specified_time_ms ?? 0;
    if (!Number.isInteger(frame) || frame < start || frame > end) throw new Error("指定时间必须是动作范围内的整数毫秒");
  } else if (!nearest) {
    frame = reverse ? end : start;
  } else {
    const search = prepareSearch(axes.flat(), unit, reverse, settings?.fine_step_ms ?? 10, settings?.coarse_step_ms ?? 100);
    for (const [left, right] of searchRanges(tracks, start, end, command.stopped_time_ms, reverse)) {
      frame = search(left, right);
      if (frame !== undefined) break;
    }
  }
  if (frame === undefined) throw new Error("未找到可用的公共接入帧");

  const groups = new Map<string, NearestEntryModelResult[]>();
  let seconds = 0;
  for (const [index, track] of tracks.entries()) {
    const { current, model } = track;
    const plc = String(model.plc_id);
    const target = targetAt(track, localFrame(track.clock, frame), unit);
    const velocity: Hpy = [0, 0, 0];
    const acceleration: Hpy = [0, 0, 0];
    const execute: [boolean, boolean, boolean] = [false, false, false];
    for (const axis of axes[index]!) {
      const { i } = axis;
      const distance = distanceTo(axis, target[i]!);
      if (!distance) continue;
      const name = `模型${model.model_id}的${AXIS_NAMES[i]}轴`;
      if (!Number.isFinite(distance)) throw new Error(`${name}目标超出软行程或PLC原生周期范围`);
      if (!axis.enabled) {
        if (distance > 1e-5) throw new Error(`${name}需要移动但未参与准备`);
        continue;
      }
      if (!axis.acceleration) throw new Error(`${name}默认加减速度无效或超限`);
      if (!axis.velocity) throw new Error(`${name}默认速度无效或超限`);
      seconds = Math.max(seconds, forcedAxisSeconds(distance, axis.velocity, axis.acceleration));
      velocity[i] = axis.velocity;
      acceleration[i] = axis.acceleration;
      execute[i] = true;
    }
    if (!groups.has(plc)) groups.set(plc, []);
    groups.get(plc)!.push({
      model_id: model.model_id,
      current_HPY: current,
      target_HPY: target,
      velocity_HPY: velocity,
      acceleration_HPY: acceleration,
      deceleration_HPY: [...acceleration],
      execute_HPY: execute,
    });
  }
  const ms = seconds * 1000;
  if (!Number.isFinite(ms) || ms > MAX_MS) throw new Error("准备时间超出PLC毫秒范围");
  return {
    prepare_time_ms: ms,
    prepare_time_ms_ceil: Math.ceil(ms),
    selected_curve_time_ms: frame,
    reverse,
    effective_loop_count: loops,
    motor_limit_scale: 1,
    devices: Array.from(groups, ([plc_id, models]) => ({ plc_id, models })),
  };
};
