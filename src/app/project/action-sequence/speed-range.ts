import {
  COEFFICIENT_NAMES,
  fsum,
  type ActionSegment,
  type AlgorithmModel,
  type CoefficientPiece,
  type Hpy,
  type RangeParameters,
} from "./algorithm-params";
import { motorSpeedPeak } from "./motor-speed";

/** python/调速范围算法/adjust_speed.py 的 calculate_range，保留控台对能力、行程、角度的输入校验。 */
export const RANGE_RESULT_VERSION = "shared_json_v2";

export type SpeedRangeResult = {
  max_factor: number | null;
  unlimited: boolean;
  action_category: string;
  range_version: string;
};

type Piece = Pick<CoefficientPiece, "start_frame" | "end_frame"> & Partial<Pick<CoefficientPiece, (typeof COEFFICIENT_NAMES)[number]>>;
type SegmentLike = ActionSegment | CoefficientPiece;

const SUPPORTED_MODEL_TYPES: Record<number, string> = {
  2: "单点",
  3: "多级升降",
  4: "无极旋转",
  7: "多点摆",
  9: "XY多点摆",
};

const unsupportedModelType = (kind: unknown): Error =>
  new Error(`不支持的模型类型：${String(kind)}，目前只支持2、3、4、7、9`);

/** 单虚轴直接映射：实轴峰速就是 H 峰速，非强制也不比较虚轴同步 */
const isSingleAxisModel = (kind: number): boolean => kind === 2 || kind === 3 || kind === 4;

const HPY_NAMES = "HPY";

const piecesOf = (segment: SegmentLike): Piece[] =>
  "coefficient_segments" in segment && segment.coefficient_segments !== undefined
    ? segment.coefficient_segments
    : [segment];

const coefficientOf = (piece: Piece, name: (typeof COEFFICIENT_NAMES)[number], axis: number): number =>
  Number(piece[name]?.[axis]);

/** 多项式（常数项在前）在 x 处的值，按 math.fsum 求和 */
const polynomialAt = (coefficients: readonly number[], x: number): number =>
  fsum(coefficients.map((value, index) => value * x ** index));

/** calculate_virtual_state：原动作绝对时间的位置与每秒速度 */
export const calculateVirtualState = (
  segment: SegmentLike | Piece,
  timeMs: number,
  unitMs: number,
): { positions: Hpy; velocities: Hpy } => {
  const startMs = Number(segment.start_frame);
  const endMs = Number(segment.end_frame);
  if (![startMs, endMs, timeMs, unitMs].every(Number.isFinite)) {
    throw new Error("动作帧、当前时间和系数时间单位必须是有限数值");
  }
  if (unitMs <= 0 || endMs <= startMs) throw new Error("系数时间单位必须大于 0，结束帧必须大于开始帧");
  if (!(startMs <= timeMs && timeMs <= endMs)) {
    throw new Error("当前时间必须位于该动作段的开始帧和结束帧之间");
  }
  if ("coefficient_segments" in segment && segment.coefficient_segments !== undefined) {
    const pieces = segment.coefficient_segments;
    if (!Array.isArray(pieces) || pieces.length === 0) throw new Error("coefficient_segments 必须是非空阶段列表");
    let previousEnd = startMs;
    let selected: Piece | null = null;
    pieces.forEach((piece, index) => {
      const pieceStart = Number(piece.start_frame);
      const pieceEnd = Number(piece.end_frame);
      if (![pieceStart, pieceEnd].every(Number.isFinite) || pieceEnd <= pieceStart) {
        throw new Error("系数阶段起止时间必须有限且结束晚于开始");
      }
      if (pieceStart !== previousEnd || pieceEnd > endMs) {
        throw new Error("系数阶段必须连续且完整地覆盖动作段，不能有间隔、重叠或越界");
      }
      if ((pieceStart <= timeMs && timeMs < pieceEnd) || (index === pieces.length - 1 && timeMs === pieceEnd)) {
        selected = piece;
      }
      previousEnd = pieceEnd;
    });
    if (previousEnd !== endMs || selected === null) throw new Error("系数阶段未完整覆盖动作段或当前时刻");
    return calculateVirtualState(selected, timeMs, unitMs);
  }
  const coefficients = COEFFICIENT_NAMES.map((name) => {
    const values = (segment as Piece)[name];
    if (!Array.isArray(values) || values.length !== 3) throw new Error(`系数 ${name} 必须包含 H/P/Y 三个数值`);
    const numbers = values.map(Number);
    if (!numbers.every(Number.isFinite)) throw new Error(`系数 ${name} 必须是有限数值`);
    return numbers;
  });
  // u 是段内的多项式自变量；例如经过 2500ms、单位为 100ms，则 u=25
  const u = (timeMs - startMs) / unitMs;
  const perSecond = 1000 / unitMs;
  const positions: Hpy = [0, 0, 0];
  const velocities: Hpy = [0, 0, 0];
  for (let axis = 0; axis < 3; axis += 1) {
    const [a, b, c, d, e, f] = coefficients.map((values) => values[axis]!) as [number, number, number, number, number, number];
    positions[axis] = a + b * u + c * u ** 2 + d * u ** 3 + e * u ** 4 + f * u ** 5;
    velocities[axis] = (b + 2 * c * u + 3 * d * u ** 2 + 4 * e * u ** 3 + 5 * f * u ** 4) * perSecond;
  }
  return { positions, velocities };
};

/** find_unit_interval_roots：多项式（常数项在前）在 [0,1] 内的实根 */
export const findUnitIntervalRoots = (input: readonly number[]): number[] => {
  let coefficients = [...input];
  if (!coefficients.every(Number.isFinite)) throw new Error("求极值的系数必须是有限数值");
  while (coefficients.length > 0 && coefficients[coefficients.length - 1] === 0) coefficients.pop();
  if (coefficients.length <= 1) return [];
  const scale = Math.max(...coefficients.map(Math.abs));
  coefficients = coefficients.map((value) => value / scale);
  const derivative = coefficients.slice(1).map((value, index) => (index + 1) * value);
  const turningPoints = findUnitIntervalRoots(derivative);
  const boundaries = [...new Set([0, 1, ...turningPoints])].sort((left, right) => left - right);
  const evaluate = (x: number) => polynomialAt(coefficients, x);
  const values = boundaries.map(evaluate);
  // 包括切触 0 的重根；它不一定在两侧产生符号变化
  const roots = boundaries.filter((_, index) => Math.abs(values[index]!) <= 1e-12);
  for (let index = 0; index < boundaries.length - 1; index += 1) {
    let left = boundaries[index]!;
    let right = boundaries[index + 1]!;
    let leftValue = values[index]!;
    const rightValue = values[index + 1]!;
    if (leftValue * rightValue >= 0) continue;
    for (let step = 0; step < 60; step += 1) {
      const middle = (left + right) / 2;
      const middleValue = evaluate(middle);
      if (middleValue === 0) {
        left = middle;
        right = middle;
        break;
      }
      if (leftValue < 0 === middleValue < 0) {
        left = middle;
        leftValue = middleValue;
      } else {
        right = middle;
      }
    }
    roots.push((left + right) / 2);
  }
  return [...new Set(roots)].sort((left, right) => left - right);
};

/** max_velocity_HPY / max_acceleration_HPY / max_deceleration_HPY：三个有限非负数 */
const hpyLimitsOf = (supplied: unknown, shapeMessage: string, valueMessage: string): Hpy => {
  if (!Array.isArray(supplied) || supplied.length !== 3) throw new Error(shapeMessage);
  if (supplied.some((value) => typeof value === "boolean")) throw new Error(valueMessage);
  const limits = supplied.map((value) =>
    typeof value === "number" || typeof value === "string" ? Number(value) : Number.NaN,
  ) as Hpy;
  if (limits.some((value) => !Number.isFinite(value) || value < 0)) throw new Error(valueMessage);
  return limits;
};

const CAPABILITY_FIELDS = ["max_acceleration_HPY", "max_deceleration_HPY"] as const;

const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/**
 * _validate_rotation_curve：无极旋转是纯姿态，只有 H 有效，P/Y 不能有运动；
 * 软行程 [min, max] 宽度 ≥ workingStroke 时覆盖整圈（上限可以超过周期），曲线可以连续跨零（350→370）；
 * 部分软行程时每段的位置包络（端点和内部极值）须落在同一个 [min+k·P, max+k·P] 副本里，
 * 不能只把几个点取模再判断，否则会漏掉穿过禁用区的路径。
 */
const validateRotationCurve = (model: AlgorithmModel, unitMs: number): void => {
  const period = model.workingStroke;
  if (!isFiniteNumber(period) || period <= 0) throw new Error("无极旋转workingStroke须为真实有限正周期");
  const count = model.motor_num ?? 1;
  if (!Number.isInteger(count) || count < 1 || count > 32) {
    throw new Error("无极旋转motor_num须为1到32的整数");
  }
  const [lower, upper] = (["min_position_HPY", "max_position_HPY"] as const).map((name) => {
    const values: unknown = model[name];
    if (!Array.isArray(values) || values.length !== 3 || !values.every(isFiniteNumber)) {
      throw new Error(`无极旋转${name}须提供H/P/Y三个有限数值`);
    }
    return values[0] as number;
  }) as [number, number];
  if (!(0 <= lower && lower < upper)) {
    throw new Error("无极旋转H软行程须满足0<=min<max，workingStroke仍为真实正周期");
  }
  if (!model.segments || model.segments.length === 0) throw new Error("无极旋转至少需要一段动作");
  const tolerance = 1e-8;
  const fullPeriod = upper - lower >= period - tolerance;
  for (const segment of model.segments) {
    calculateVirtualState(segment, segment.start_frame, unitMs);
    for (const piece of piecesOf(segment)) {
      if ((["b", "c", "d", "e", "f"] as const).some((name) => [1, 2].some((axis) => coefficientOf(piece, name, axis) !== 0))) {
        throw new Error("无极旋转只支持H角度轴，P/Y不能包含运动");
      }
      // 区间覆盖整个姿态圆，不把宽度误当作真实周期
      if (fullPeriod) continue;
      const start = Number(piece.start_frame);
      const end = Number(piece.end_frame);
      const duration = (end - start) / unitMs;
      const velocity = (["b", "c", "d", "e", "f"] as const).map(
        (name, offset) => (offset + 1) * coefficientOf(piece, name, 0) * duration ** offset,
      );
      const frames = [start, end, ...findUnitIntervalRoots(velocity).map((x) => start + x * (end - start))];
      const positions = frames.map((frame) => calculateVirtualState(piece, frame, unitMs).positions[0]);
      if (!positions.every(Number.isFinite)) throw new Error("无极旋转原曲线位置必须为有限数值");
      const minimum = Math.min(...positions);
      const maximum = Math.max(...positions);
      const cycle = Math.floor((minimum - lower + tolerance) / period);
      if (minimum < lower + cycle * period - tolerance || maximum > upper + cycle * period + tolerance) {
        throw new Error("无极旋转原曲线越过允许姿态弧；部分范围不能跨过禁用区");
      }
    }
  }
};

/** 在各单调区间二分变号点，同时保留原有边界，避免漏掉重根。 */
const addRoots = (times: number[], evaluate: (t: number) => number): number[] => {
  const result = new Set(times);
  for (let j = 1; j < times.length; j++) {
    let left = times[j - 1]!;
    let right = times[j]!;
    const a = evaluate(left);
    const b = evaluate(right);
    if (!((a < 0 && b > 0) || (a > 0 && b < 0))) continue;
    for (let iteration = 0; iteration < 60; iteration++) {
      const mid = (left + right) / 2;
      if (mid === left || mid === right) break;
      const v = evaluate(mid);
      if (v === 0) {
        left = right = mid;
        break;
      }
      if ((v > 0) === (a > 0)) left = mid;
      else right = mid;
    }
    result.add((left + right) / 2);
  }
  return [...result].sort((a, b) => a - b);
};

/** 倍率不区分正反向，加速度、减速度上限都要与两个方向中的较大峰值比较。 */
const axisPeaks = (
  piece: CoefficientPiece, i: number, duration: number, scale: number, checkTilt: boolean,
): [speed: number, acceleration: number, angle: number] => {
  const a = piece.a[i]!;
  const b = piece.b[i]!;
  const c = piece.c[i]!;
  const d = piece.d[i]!;
  const e = piece.e[i]!;
  const f = piece.f[i]!;
  if (!d && !e && !f && !checkTilt) {
    const end = b + 2 * c * duration;
    return [Math.max(Math.abs(b), Math.abs(end)) * scale, Math.abs(2 * c) * scale ** 2, 0];
  }
  const velocity = (t: number) => b + t * (2 * c + t * (3 * d + t * (4 * e + t * 5 * f)));
  const acceleration = (t: number) => 2 * c + t * (6 * d + t * (12 * e + t * 20 * f));
  const jerk = (t: number) => 6 * d + t * (24 * e + t * 60 * f);
  let times = [0, duration];
  if (f) {
    const vertex = -e / (5 * f);
    if (0 < vertex && vertex < duration) times.splice(1, 0, vertex);
  }
  times = addRoots(times, jerk);
  times = addRoots(times, acceleration);
  const peak = Math.max(...times.map((t) => Math.abs(velocity(t)))) * scale;
  times = addRoots(times, velocity);
  const peakAD = Math.max(...times.map((t) => Math.abs(acceleration(t)))) * scale ** 2;
  const angle = checkTilt
    ? Math.max(...times.map((t) => Math.abs(a + t * (b + t * (c + t * (d + t * (e + t * f)))))))
    : 0;
  return [peak, peakAD, angle];
};

/** 只比较同一原动作段中实际有运动的虚轴，逐个系数阶段判断同步。 */
const synchronized = (pieces: CoefficientPiece[], unit: number): boolean => {
  const axes = [0, 1, 2].filter((i) => pieces.some((p) => p.b[i] || p.c[i] || p.d[i] || p.e[i] || p.f[i]));
  if (axes.length <= 1) return true;
  for (const p of pieces) {
    const duration = (p.end_frame - p.start_frame) / unit;
    let reference: string | undefined;
    for (const i of axes) {
      if (p.d[i] || p.e[i] || p.f[i]) return false;
      const start = p.b[i]!;
      const c = p.c[i]!;
      let phase = start ? "匀速" : "静止";
      if (c) {
        const end = start + 2 * c * duration;
        const tolerance = 1e-12 * Math.max(Math.abs(start), Math.abs(end));
        if ((start < -tolerance && end > tolerance) || (start > tolerance && end < -tolerance)) return false;
        phase = Math.abs(end) > Math.abs(start) ? "加速" : "减速";
      }
      if (reference !== undefined && reference !== phase) return false;
      reference = phase;
    }
  }
  return true;
};

export const calculateRangeResult = ({ command, settings, models }: RangeParameters): SpeedRangeResult => {
  const forced = command?.trajectory_run;
  if (typeof forced !== "boolean") throw new Error("trajectory_run必须是true或false");
  const unit = settings?.forced_coefficient_time_unit_ms;
  if (!unit || !Number.isFinite(unit) || unit <= 0) throw new Error("系数时间单位必须是有限的正数");
  if (!models?.length) throw new Error("模型列表不能为空");
  const scale = 1000 / unit;
  let allowSpeedUp = true;
  let factor = Infinity;
  for (const model of models) {
    const kind = model.model_type;
    const label = `模型${model.model_id}`;
    if (!(kind in SUPPORTED_MODEL_TYPES)) throw unsupportedModelType(kind);
    if (!model.segments?.length) throw new Error(`${label}缺少运动段`);
    if (kind === 4) validateRotationCurve(model, unit);
    if (!Number.isFinite(model.max_motor_velocity) || model.max_motor_velocity <= 0) {
      throw new Error(`${label}的max_motor_velocity须为有限正数`);
    }
    const maxVelocity = hpyLimitsOf(
      model.max_velocity_HPY,
      `${label}需要H/P/Y三个max_velocity_HPY最大速度`,
      `${label}的max_velocity_HPY须为三个有限非负数`,
    );
    const count = isSingleAxisModel(kind) ? 1 : 3;
    const peaks: Hpy = [0, 0, 0];
    const acceleration: Hpy = [0, 0, 0];
    const stages: CoefficientPiece[] = [];
    for (const segment of model.segments) {
      const pieces = piecesOf(segment) as CoefficientPiece[];
      let cursor = segment.start_frame;
      for (const piece of pieces) {
        const duration = (piece.end_frame - piece.start_frame) / unit;
        if (piece.start_frame !== cursor || !Number.isFinite(duration) || duration <= 0) {
          throw new Error(`${label}运动阶段时间异常`);
        }
        cursor = piece.end_frame;
        for (const name of COEFFICIENT_NAMES) {
          const values = piece[name];
          if (!Array.isArray(values) || values.length !== 3 || !values.every(Number.isFinite)) {
            throw new Error(`${label}系数${name}必须包含 H/P/Y 三个有限数值`);
          }
        }
        stages.push(piece);
        for (let i = 0; i < count; i++) {
          const tilt = (i === 1 && kind === 7) || (kind === 9 && i > 0);
          const [v, ad, angle] = axisPeaks(piece, i, duration, scale, tilt);
          if (![v, ad, angle].every(Number.isFinite)) throw new Error(`${label}原曲线峰值必须是有限数值`);
          if (angle >= 90) throw new Error(`${label}的${HPY_NAMES[i]}倾角须在(-90,90)内`);
          peaks[i] = Math.max(peaks[i]!, v);
          acceleration[i] = Math.max(acceleration[i]!, ad);
        }
      }
      if (!pieces.length || cursor !== segment.end_frame) throw new Error(`${label}运动阶段未覆盖完整运动段`);
      if (!forced && count === 3 && !synchronized(pieces, unit)) allowSpeedUp = false;
    }
    peaks.forEach((peak, i) => {
      if (!peak) return;
      if (!maxVelocity[i]) throw new Error(`${label}的${HPY_NAMES[i]}最大速度为0，但原曲线包含运动`);
      factor = Math.min(factor, maxVelocity[i]! / peak);
    });
    for (const name of CAPABILITY_FIELDS) {
      if (model[name] === undefined) continue;
      const limits = hpyLimitsOf(model[name], `${label}的${name}须提供H/P/Y三个真实能力`, `${label}的${name}须为三个有限非负数`);
      acceleration.forEach((peak, i) => {
        if (!peak) return;
        if (!limits[i]) throw new Error(`${label}的${HPY_NAMES[i]}轴${name}为0，但原曲线需要相应加减速`);
        factor = Math.min(factor, Math.sqrt(limits[i]! / peak));
      });
    }
    const motor = count === 1 ? peaks[0] : motorSpeedPeak(model, stages, peaks, unit);
    if (motor > 0) factor = Math.min(factor, model.max_motor_velocity / motor);
  }

  let category = "强制轨迹：按原始曲线计算";
  if (!allowSpeedUp) {
    factor = Math.min(1, factor);
    category = "不同步或未确认同步的非单点：只能降速，最高100%";
  } else if (!forced) {
    if (models.some((m) => !isSingleAxisModel(m.model_type))) category = "同步非单点：可升速、可降速";
    else category = models.some((m) => m.model_type === 4)
      ? "全部单点/多级升降/无极旋转：可升速、可降速"
      : "全部单点/多级升降：可升速、可降速";
  }
  if (!(factor > 0)) throw new Error("最大调速倍率必须大于0，请检查原动作和电机限速");
  return {
    max_factor: factor === Infinity ? null : factor,
    unlimited: factor === Infinity,
    action_category: category,
    range_version: RANGE_RESULT_VERSION,
  };
};
