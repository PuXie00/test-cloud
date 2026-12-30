import {
  AXIS_NAMES, COEFFICIENT_NAMES, bisectLeft, bisectRight, fsum, hpyOf, pythonMod, ulp,
  type Hpy, type NearestParameters,
} from "./algorithm-params";
import { axisDelta, modelClock, readEntryModels, type EntryModel, type ModelClock } from "./entry-model";

export const MATCH_VELOCITY = 0.05;

type Piece = { start: number; end: number; a: Hpy; b: Hpy; c: Hpy };

export type Track = EntryModel & {
  clock: ModelClock;
  pieces: Piece[];
  starts: number[];
  active: number[];
  unit: number;
  reverse: boolean;
};
export type Context = {
  tracks: Track[];
  reverse: boolean;
  specified: boolean;
  tolerance: number;
  positionTolerance: number;
  step: number;
  /** 转动轴的准备 Move 带方向和圈数，可以一次转过半圈 */
  turns: boolean;
  first: number;
  last: number;
  begin: number;
  end: number;
};
export type State = { position: Hpy; velocity: Hpy };
export type Candidate = {
  frame: number;
  low: number;
  high: number;
  peak: number;
  sum: number;
  states: State[];
};

export const prepareContext = ({ command, settings, models, runtime }: NearestParameters): Context => {
  if (command.trajectory_run !== false) throw new Error("当前算法仅支持非强制轨迹");
  const { reverse = false, nearest_start: nearest = true, use_specified_time: specified = false } = command;
  if (typeof reverse !== "boolean") throw new Error("运行方向必须为布尔值");
  if (typeof nearest !== "boolean" || typeof specified !== "boolean") throw new Error("就近启动和指定时间启动标志必须为布尔值");
  const loops = command.loop_count ?? 1;
  if (!Number.isInteger(loops) || loops < 0) throw new Error("循环次数必须为非负整数");
  const unit = settings?.forced_coefficient_time_unit_ms;
  if (!unit || !Number.isFinite(unit) || unit <= 0) throw new Error("系数时间单位必须为有限正数");
  const tolerance = settings?.entry_velocity_tolerance ?? 1e-6;
  const positionTolerance = settings?.entry_position_tolerance ?? 0.05;
  const step = settings?.nonforced_frame_step_ms ?? 1;
  if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance > MATCH_VELOCITY) {
    throw new Error("停稳速度容差必须在0到0.05之间");
  }
  if (!Number.isFinite(positionTolerance) || positionTolerance < 0) throw new Error("接入位置容差必须为非负有限数");
  if (nearest && !specified && (!Number.isInteger(step) || step <= 0)) throw new Error("非强制搜索步长必须为正整数");

  const sources = readEntryModels({ command, settings, models, runtime }, tolerance);
  const tracks = sources.map((source): Track => {
    const { model, axes } = source;
    const pieces: Piece[] = [];
    for (const segment of model.segments) {
      for (const p of segment.coefficient_segments ?? [segment]) {
        const { start_frame: start, end_frame: end } = p;
        if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) throw new Error("系数阶段的起止时间无效");
        if (p.a === undefined) throw new Error("系数阶段缺少起始位置a");
        const coefficients = COEFFICIENT_NAMES.map((k) => hpyOf(p[k] === undefined ? [0, 0, 0] : p[k], `系数${k}`));
        if (coefficients.slice(3).some((values) => values.some((v) => Math.abs(v) > 1e-12))) {
          throw new Error("非强制轨迹的d、e、f系数必须为0");
        }
        pieces.push({ start, end, a: coefficients[0]!, b: coefficients[1]!, c: coefficients[2]! });
      }
    }
    if (!pieces.length) throw new Error("模型缺少运动阶段");
    pieces.sort((a, b) => a.start - b.start);
    if (pieces.some((p, j) => j && p.start < pieces[j - 1]!.end)) throw new Error("系数阶段时间重叠");
    const clock = modelClock(
      Math.min(...model.segments.map((s) => s.start_frame)),
      Math.max(...model.segments.map((s) => s.end_frame)),
      reverse, command.loop_once === true ? 1 : loops,
    );
    const active = AXIS_NAMES.flatMap((name, i) => axes.includes(name) ? [i] : []);
    return { ...source, active, pieces, starts: pieces.map((p) => p.start), clock, unit, reverse };
  });
  return {
    tracks, reverse, specified, tolerance, positionTolerance, step, turns: settings?.rotary_turns === true,
    first: Math.min(...tracks.map((t) => t.starts[0]!)),
    last: Math.max(...tracks.map((t) => t.pieces[t.pieces.length - 1]!.end)),
    begin: Math.min(...tracks.map((t) => t.clock.begin)),
    end: Math.max(...tracks.map((t) => t.clock.end)),
  };
};

/** 每个模型独立循环。正向接缝取首帧，反向接缝取末帧，小数段点误差收进 8 ulp。 */
export const modelFrame = (
  { first, last, begin, end }: ModelClock, frame: number, reverse: boolean, nodes: number[],
): number => {
  const eps = 8 * ulp(Math.max(Math.abs(frame), Math.abs(first), Math.abs(last)));
  let local = frame;
  if (frame <= begin + eps) local = first;
  else if (frame >= end - eps) local = last;
  else if (frame <= first + eps || frame >= last - eps) {
    const period = last - first;
    const offset = pythonMod(frame - first, period);
    local = Math.min(offset, period - offset) <= eps ? (reverse ? last : first) : first + offset;
  }
  if (Number.isInteger(local) && Number.isInteger(first) && Number.isInteger(last)) return local;
  const j = bisectLeft(nodes, local);
  const tolerance = 8 * ulp(Math.max(Math.abs(frame), Math.abs(local), Math.abs(nodes[nodes.length - 1]!)));
  if (j < nodes.length && Math.abs(nodes[j]! - local) <= tolerance) return nodes[j]!;
  if (j && Math.abs(nodes[j - 1]! - local) <= tolerance) return nodes[j - 1]!;
  return local;
};

export const stateAt = (track: Track, frame: number, original = false): State => {
  const { starts, pieces, clock, reverse, unit } = track;
  const local = original ? frame : modelFrame(clock, frame, reverse, starts);
  let j = Math.max(0, bisectRight(starts, local) - 1);
  if (reverse && j > 0 && local === starts[j] && local === pieces[j - 1]!.end) j--;
  const { start, end, a, b, c } = pieces[j]!;
  const t = (Math.max(start, Math.min(end, local)) - start) / unit;
  const position = a.map((v, i) => v + t * (b[i]! + c[i]! * t)) as Hpy;
  if (local < start || local > end || (!original && (frame < clock.begin || frame > clock.end))) {
    return { position, velocity: [0, 0, 0] };
  }
  const scale = (reverse ? -1000 : 1000) / unit;
  return { position, velocity: b.map((v, i) => (v + 2 * c[i]! * t) * scale) as Hpy };
};

const isClose = (a: number, b: number, absolute = 0) =>
  a === b || Math.abs(a - b) <= Math.max(absolute, Math.max(Math.abs(a), Math.abs(b)) * 1e-12);

/** 从静止接到有符号速度时的可行时间窗（毫秒）。零速轴可以提前停稳等待。 */
export const axisEntryTime = (
  delta: number, targetVelocity: number, maxV: number, acc: number, dec: number, tolerance: number,
): [number, number] | null => {
  if (![delta, targetVelocity, maxV, acc, dec].every(Number.isFinite)) throw new Error("单轴接入参数必须为有限数值");
  if (Math.min(maxV, acc, dec) < 0) throw new Error("速度、加减速度上限和速度容差不能为负数");
  const distance = Math.abs(delta);
  let v = Math.abs(targetVelocity) > tolerance ? Math.abs(targetVelocity) : 0;
  if (distance === 0 && v === 0) return [0, Infinity];
  if (!Math.min(maxV, acc, dec) || (v && delta * targetVelocity <= 0) || (v > maxV && !isClose(v, maxV))) return null;
  v = Math.min(v, maxV);
  const needed = v * v / (2 * acc);
  if (distance < needed && !isClose(distance, needed, 1e-12)) return null;
  const peak = Math.min(maxV, Math.sqrt(v * v + 2 * Math.max(0, distance - needed) / (1 / acc + 1 / dec)));
  const up = peak / acc;
  const down = (peak - v) / dec;
  const cruise = Math.max(0, distance - peak * up / 2 - (peak + v) * down / 2);
  const low = (up + cruise / peak + down) * 1000;
  return [low, v ? Math.max(low, 2000 * distance / v) : Infinity];
};

export const checkFrame = (ctx: Context, frame: number, checkDelayedStart = false): Candidate | null => {
  const { reverse, tolerance } = ctx;
  let low = 0;
  let high = Infinity;
  let peak = 0;
  const distances: number[] = [];
  const states: State[] = [];
  for (const track of ctx.tracks) {
    const { model, clock, current, periods } = track;
    const waiting = checkDelayedStart && (reverse ? frame > clock.end : frame < clock.begin);
    const state = stateAt(track, waiting ? (reverse ? clock.last : clock.first) : frame);
    states.push(state);
    for (const i of track.active) {
      if (waiting) {
        if (Math.abs(state.velocity[i]!) > tolerance) return null;
        state.velocity[i] = 0;
      }
      const delta = axisDelta(state.position[i]! - current[i]!, periods[i]);
      const cap = model.max_velocity_HPY[i]!;
      const window = axisEntryTime(delta, state.velocity[i]!, cap, model.max_acceleration_HPY[i]!,
        (model.max_deceleration_HPY ?? model.max_acceleration_HPY)[i]!, tolerance);
      if (!window) return null;
      const cost = cap ? Math.abs(delta) / cap : 0;
      distances.push(cost);
      peak = Math.max(peak, cost);
      low = Math.max(low, window[0]);
      high = Math.min(high, window[1]);
      if (low > high && !isClose(low, high, 1e-9)) return null;
    }
  }
  return { frame, low, high: Math.max(low, high), peak, sum: fsum(distances), states };
};

export type FollowPath = { time: number; distance: number; speed: number }[];

/** 沿原表走到本轴下一次停车。带速跨接缝时最多多查一轮，最后一轮不得借用下一轮减速。 */
export const followPath = (
  track: Track, frame: number, i: number, state: State, tolerance: number,
): FollowPath | null => {
  const { reverse, clock, starts, pieces, unit, periods } = track;
  const direction = reverse ? -1 : 1;
  const speed = state.velocity[i]!;
  const sign = Math.sign(speed);
  const path: FollowPath = [{ time: 0, distance: 0, speed: Math.abs(speed) }];
  let first = modelFrame(clock, frame, reverse, starts);
  let j = (reverse ? bisectLeft : bisectRight)(starts, first) - 1;
  let crossed = false;
  while (j >= 0 && j < pieces.length) {
    const { start, end, a, b, c } = pieces[j]!;
    if (first < start - 1e-8 || first > end + 1e-8) break;
    const last = reverse ? start : end;
    const previous = path[path.length - 1]!;
    const velocity = (t: number) => sign * direction * (b[i]! + 2 * c[i]! * t) * 1000 / unit;
    if (Math.abs(velocity((first - start) / unit) - previous.speed) > 1e-6) break;
    const t = (last - start) / unit;
    const position = a[i]! + t * (b[i]! + c[i]! * t);
    const v = velocity(t);
    if (v < -tolerance) break;
    const time = previous.time + Math.abs(last - first) / 1000;
    const distance = previous.distance + (previous.speed + v) * (time - previous.time) / 2;
    if (time <= previous.time ||
        Math.abs(axisDelta(position - state.position[i]! - sign * distance, periods[i])) > 1e-6) break;
    path.push({ time, distance, speed: Math.max(0, v) });
    if (v <= tolerance) return path;
    j += direction;
    first = last;
    if (j < 0 || j >= pieces.length) {
      const seam = frame + direction * time * 1000;
      if (crossed || seam <= clock.begin + 1e-8 || seam >= clock.end - 1e-8) break;
      crossed = true;
      first = reverse ? clock.last : clock.first;
      j = reverse ? pieces.length - 1 : 0;
    }
  }
  return null;
};
