import { isUncertainTurn, turnCommand, turnCommandTravel } from "../rotary-travel";
import type { MoveDirection } from "@shared/csocket/move-direction";
import { pythonMod, type AlgorithmModel, type HoistStages } from "./algorithm-params";
import { axisDelta } from "./entry-model";
import { MATCH_VELOCITY, type Context, type FollowPath, type State, type Track } from "./nonforced-curve";

/** dir 只有带方向下发的转动轴才有，这时 pos 带圈数（见 turnCommand） */
export type EntryMove = { pos: number; dir?: MoveDirection; vel: number; accVel: number; decVel: number };
export type Stages = { points: number[]; ratio: number };
type Profile = { accelerated: number; braking: number; stop: number; peak: number };
type Motion = { profile: Profile; shift: number; done: number; startSpeed: number };

/** 原表和准备 Move 共用协议精度，速度及加减速度均为 0.1 单位的无符号 16 位数。 */
export const MAX_MOVE_RATE = 6553.5;
export const quantize = (x: number): number => Math.sign(x) * Math.floor(Math.abs(x) * 10 + 0.5 + 1e-10) / 10;
const limit = (x: number): number => Math.min(MAX_MOVE_RATE, Math.floor(x * 10 + 1e-10) / 10);

/** 单次 Move 从起始速度加速、匀速、减速到停车的实际时间。 */
const moveProfile = (length: number, cap: number, acc: number, dec: number, startSpeed = 0): Profile | null => {
  if (length < startSpeed ** 2 / (2 * dec) - 1e-9 || startSpeed > cap + 1e-9) return null;
  const peak = Math.min(cap, Math.sqrt((2 * acc * dec * length + dec * startSpeed ** 2) / (acc + dec)));
  const accelerated = Math.max(0, (peak - startSpeed) / acc);
  const cruise = Math.max(0, length - (startSpeed + peak) * accelerated / 2 - peak ** 2 / (2 * dec));
  const braking = accelerated + (peak ? cruise / peak : 0);
  return { accelerated, braking, stop: braking + peak / dec, peak };
};

const moveState = (
  { accelerated, braking, stop, peak }: Profile, length: number, acc: number, dec: number, t: number, v = 0,
): [distance: number, speed: number] => {
  if (t < accelerated) return [(v + acc * t / 2) * t, v + acc * t];
  if (t < braking) return [(v + peak) * accelerated / 2 + peak * (t - accelerated), peak];
  const left = Math.max(0, stop - t);
  return [length - dec * left * left / 2, dec * left];
};

export const stagesOf = (model: AlgorithmModel): Stages | undefined => {
  if (model.model_type !== 3) return undefined;
  const setting = <K extends keyof HoistStages>(key: K): HoistStages[K] => {
    const a = model[key];
    const b = model.geometry?.[key];
    if (a !== undefined && b !== undefined && JSON.stringify(a) !== JSON.stringify(b)) {
      throw new Error(`多级升降${key}配置冲突`);
    }
    return a ?? b;
  };
  const points = setting("AdjustDistance");
  const rows = setting("adjustDistanceList")?.map((p) => p.adjustDistance);
  if (points && rows && (points.length !== rows.length || points.some((x, i) => x !== rows[i]))) {
    throw new Error("多级升降两种段点配置不一致");
  }
  const all = points ?? rows ?? [];
  const count = setting("nSections") ?? all.length;
  if (!Number.isInteger(count) || count < 0 || count > Math.min(10, all.length)) throw new Error("多级升降内部段点数量无效");
  if (!count) return undefined;
  const used = all.slice(0, count);
  if (used.some((x, i) => !(model.min_position_HPY![0] < x && x < model.max_position_HPY![0]) ||
      (i > 0 && used[i - 1]! >= x))) throw new Error("多级升降内部段点必须在行程内严格递增");
  const alternate = setting("decelerationRatio");
  const ratio = setting("deceleration_ratio") ?? alternate;
  if (alternate !== undefined && ratio !== alternate) throw new Error("多级升降两种过点速度比例不一致");
  if (ratio === undefined || !Number.isFinite(ratio) || ratio < 0 || ratio > 100) {
    throw new Error("多级升降过点速度比例必须为0到100");
  }
  return { points: used, ratio };
};

/** 模拟多级升降内部过点。仍只下发最终目标，求解与预览共用相同的过点时间、距离及速度。 */
const stageTail = (
  { points, ratio }: Stages, current: number, goal: number, cap: number, acc: number, dec: number,
  previewTime?: number,
): { shift: number; done: number; startSpeed: number; previewDistance?: number } | null => {
  const length = Math.abs(goal - current);
  const sign = Math.sign(goal - current);
  const crossed = points.filter((p) => Math.min(current, goal) + 1e-6 < p && p < Math.max(current, goal) - 1e-6)
    .map((p) => sign * (p - current)).sort((a, b) => a - b);
  const goals = [length];
  for (const x of crossed) {
    const speed = Math.min(cap * ratio / 100, Math.sqrt(2 * acc * x), Math.sqrt(2 * dec * (length - x)));
    goals.push(Math.min(length, x + speed * speed / (2 * dec)));
  }
  let shift = 0;
  let done = 0;
  let startSpeed = 0;
  for (const boundary of crossed) {
    const target = Math.min(...goals.filter((x) => x >= boundary - 1e-6));
    if (length < 1 || target >= length - 1e-6) break;
    const x = Math.min(boundary, length - 1);
    const profile = moveProfile(target - done, cap, acc, dec, startSpeed);
    if (!profile || x > target + 1e-9 || x < done) return null;
    const { accelerated, peak, stop } = profile;
    const accelerationDistance = (startSpeed + peak) * accelerated / 2;
    const previousTime = shift;
    let speed: number;
    if (x - done <= accelerationDistance) {
      speed = Math.sqrt(startSpeed * startSpeed + 2 * acc * (x - done));
      shift += (speed - startSpeed) / acc;
    } else if (target - x <= peak * peak / (2 * dec)) {
      speed = Math.sqrt(Math.max(0, 2 * dec * (target - x)));
      shift += stop - speed / dec;
    } else {
      speed = peak;
      shift += accelerated + (x - done - accelerationDistance) / peak;
    }
    if (previewTime !== undefined && previewTime < shift) {
      const [distance] = moveState(profile, target - done, acc, dec, previewTime - previousTime, startSpeed);
      return { shift, done, startSpeed, previewDistance: done + distance };
    }
    done = x;
    startSpeed = speed;
    if (x >= length - 1) break;
  }
  return { shift, done, startSpeed };
};

export const entryMovePositionAt = (
  from: number, move: EntryMove, seconds: number, period?: number, stages?: Stages,
): number => {
  const { pos, vel, accVel: acc, decVel: dec } = move;
  if (seconds <= 0 || !vel || !acc || !dec) return from;
  const delta = move.dir === undefined ? axisDelta(pos - from, period)
    : turnCommandTravel(from, { direction: move.dir, position: pos });
  const sign = Math.sign(delta);
  const tail = stages ? stageTail(stages, from, pos, vel, acc, dec, seconds) : undefined;
  if (tail?.previewDistance !== undefined) return from + sign * tail.previewDistance;
  const { done = 0, startSpeed = 0, shift = 0 } = tail ?? {};
  const length = Math.abs(delta) - done;
  const profile = moveProfile(length, vel, acc, dec, startSpeed);
  if (!profile) return from;
  const [distance] = moveState(profile, length, acc, dec, seconds - shift, startSpeed);
  return from + sign * (done + distance);
};

/** 按量化后的 Move 回放到下次停车，核对分段端点、变速点及两条速度曲线的交点。 */
const followError = (
  path: FollowPath, distance: number, { profile, shift, done, startSpeed }: Motion,
  length: number, acc: number, dec: number, seconds: number, tolerance: number,
): number => {
  if (seconds - shift < -1e-10) return Infinity;
  const elapsed = Math.max(0, seconds - shift);
  const changes = [profile.accelerated - elapsed, profile.braking - elapsed, profile.stop - elapsed];
  let worst = 0;
  for (let j = 1; j < path.length; j++) {
    const prev = path[j - 1]!;
    const next = path[j]!;
    const a = (next.speed - prev.speed) / (next.time - prev.time);
    let last = prev.time;
    let error = 0;
    let slope = 0;
    for (const t of [prev.time, ...changes.filter((s) => prev.time < s && s < next.time), next.time]) {
      const [q, v] = moveState(profile, length - done, acc, dec, elapsed + t, startSpeed);
      const dt = t - prev.time;
      const dq = q - (distance - done) - prev.distance - dt * (prev.speed + a * dt / 2);
      const dv = v - prev.speed - a * dt;
      if (Math.abs(dq) > tolerance + 1e-9 || Math.abs(dv) > MATCH_VELOCITY + 1e-9) return Infinity;
      worst = Math.max(worst, Math.abs(dq), Math.abs(dv));
      if (slope * dv < 0) {
        const peak = Math.abs(error + (t - last) * slope ** 2 / (2 * (slope - dv)));
        if (peak > tolerance + 1e-9) return Infinity;
        worst = Math.max(worst, peak);
      }
      last = t;
      error = dq;
      slope = dv;
    }
  }
  return worst;
};

type MoveSolution = { move: EntryMove | null; error: number; adjusted?: number };
export type SolveMove = (seconds: number, retry?: number[]) => MoveSolution;
type PreparedAxis = { wait: number; hint: number } & ({ solve: SolveMove } | { move: EntryMove });

/** 停车目标与交接位置分开。带速轴用公共时长反解一条可直接续跑到停车的 Move。 */
export const prepareAxisMove = (
  ctx: Context, track: Track, i: number, state: State, path: FollowPath | null, timeLeft: number,
): PreparedAxis | null => {
  const { model } = track;
  const current = track.current[i]!;
  const target = state.position[i]!;
  const velocity = state.velocity[i]!;
  const period = track.periods[i]!;
  const lower = track.lower[i]!;
  const upper = track.upper[i]!;
  const delta = axisDelta(target - current, period);
  const sign = delta < 0 ? -1 : 1;
  const distance = Math.abs(delta);
  const speed = Math.abs(velocity) > ctx.tolerance ? Math.abs(velocity) : 0;
  const tolerance = ctx.positionTolerance;
  if (!period && !(lower <= current && current <= upper && lower <= target && target <= upper)) return null;
  if (speed && (!path || delta * velocity <= 0)) return null;
  let V = limit(model.max_velocity_HPY[i]!);
  if (i === 0 && [2, 3, 4].includes(model.model_type) && model.max_motor_velocity !== undefined) {
    if (!Number.isFinite(model.max_motor_velocity) || model.max_motor_velocity <= 0) throw new Error("实轴速度上限必须大于0");
    V = Math.min(V, limit(model.max_motor_velocity));
  }
  const A = limit(model.max_acceleration_HPY[i]!);
  const D = limit((model.max_deceleration_HPY ?? model.max_acceleration_HPY)[i]!);
  const last = path?.[path.length - 1];
  const ideal = distance + (last?.distance ?? 0);
  const turning = ctx.turns && period > 0;
  let goal = quantize(current + sign * ideal);
  const direct = sign * (goal - current);
  if (period) goal = quantize(lower + pythonMod(goal - lower, period));
  // 接入点走短弧，后面剩下的转角照曲线走完，一条 Move 可以超过半圈
  const length = turning ? direct : sign * axisDelta(goal - current, period);
  if (turning && isUncertainTurn(length)) return null;
  const turn = turning ? turnCommand(current, sign * length) : undefined;
  const goalMove: Pick<EntryMove, "pos" | "dir"> = turn ? { pos: turn.position, dir: turn.direction } : { pos: goal };
  if (goal < lower || goal > upper || Math.abs(length - ideal) > tolerance + 1e-9) return null;
  const nextMove = timeLeft > (last?.time ?? 0) + 1e-9;
  if (nextMove && Math.abs(length - ideal) > 1e-7) return null;
  if (!speed && Math.abs(length) < 1e-12) {
    return { move: { ...goalMove, vel: V || 0.1, accVel: A || 0.1, decVel: D || 0.1 }, wait: 0, hint: 0 };
  }
  if (!(Math.min(V, A, D) > 0) || speed > V + 1e-9 || length < 0) return null;

  const stages = i === 0 ? stagesOf(model) : undefined;
  const motion = (cap: number, acc: number, dec: number): Motion | null => {
    const tail = stages ? stageTail(stages, current, goal, cap, acc, dec) : { shift: 0, done: 0, startSpeed: 0 };
    if (!tail) return null;
    const profile = moveProfile(length - tail.done, cap, acc, dec, tail.startSpeed);
    return profile && { profile, ...tail };
  };
  if (!path || !last) {
    const actual = motion(V, A, D);
    if (!actual) return null;
    const wait = actual.shift + actual.profile.stop;
    return { move: { ...goalMove, vel: V, accVel: A, decVel: D }, wait, hint: wait };
  }

  const remain = last.time;
  const beforeStop = path[path.length - 2]!;
  const dec = quantize(beforeStop.speed / (remain - beforeStop.time));
  if (!(dec > 0 && dec <= D)) return null;
  let peak = speed;
  let originalAcc = -Infinity;
  for (let j = 1; j < path.length; j++) {
    const a = path[j - 1]!;
    const b = path[j]!;
    peak = Math.max(peak, b.speed);
    originalAcc = Math.max(originalAcc, (b.speed - a.speed) / (b.time - a.time));
  }
  const rising = peak > speed + 1e-9;
  const braking = path[1]!.speed < speed - 1e-9;
  const cap = braking ? V : Math.min(V, quantize(peak));
  const acc = rising ? Math.min(A, quantize(originalAcc)) : A;
  if (Math.min(cap, acc) <= 0) return null;
  const seed = motion(cap, acc, dec);
  if (!seed || seed.done > distance + tolerance + 1e-9) return null;
  const hint = rising && !seed.done ? speed / originalAcc : seed.shift + seed.profile.stop - remain;

  // 明显增速时接入点仍须处于加速段，用 v²=2ax 先排除不可能的候选。
  const margin = 2 * MATCH_VELOCITY + 1e-8;
  const gain = path[1]!.speed - speed;
  if (!seed.done && gain > margin) {
    const a = gain / path[1]!.time;
    const h = (gain - margin) / a;
    const lo = Math.max(0, speed - MATCH_VELOCITY - 1e-9);
    const hi = speed + MATCH_VELOCITY + 1e-9;
    if (2 * (distance + tolerance + 1e-9) * (a + margin / h) < lo * lo ||
        2 * (distance - tolerance - 1e-9) * (a - margin / h) > hi * hi) return null;
  }

  function* options(seconds: number): Generator<[number, number, number]> {
    if (rising || seed!.done || Math.abs(hint - seconds) < 1e-6) yield [cap, acc, dec];
    const cruise = seconds >= distance / speed + speed / (2 * A) - 1e-12 && speed * seconds > distance;
    const cruiseAcc = cruise ? Math.min(A, speed * speed / (2 * (speed * seconds - distance))) : 0;
    if (cruise) {
      yield [speed, cruiseAcc, dec];
      if (nextMove && quantize(cruiseAcc) < cruiseAcc) yield [speed, quantize(cruiseAcc) + 0.1, dec];
    }
    if (rising && peak - speed > margin) return;
    const total = seconds + remain;
    const disc = total * total - 2 * length * (1 / A + 1 / dec);
    const u = disc > 0 ? Math.min(V, Math.max(speed, 2 * length / (total + Math.sqrt(disc)))) : V;
    if (braking) yield [u, A, dec];
    const rounded = quantize(u);
    for (const v of braking ? [rounded, rounded + 0.1] : [quantize(speed)]) {
      const denom = 2 * (total * v - length) - v * v / dec;
      if (v > 0 && v <= V && denom > 0) {
        const required = Math.min(A, v * v / denom);
        yield [v, required, dec];
        if (nextMove && quantize(required) < required) yield [v, quantize(required) + 0.1, dec];
      }
    }
    if (dec !== D && !braking && cruise) yield [speed, cruiseAcc, D];
  }

  const solve: SolveMove = (seconds, retry) => {
    let best: EntryMove | null = null;
    let error = Infinity;
    let adjusted: number | undefined;
    let brake: [number, number, number, number] | undefined;
    const seen = new Set<string>();
    for (const [v, a, d] of options(seconds)) {
      const vel = quantize(v);
      const up = quantize(a);
      const key = `${vel},${up},${d}`;
      if (seen.has(key) || !(vel > 0 && vel <= V && up > 0 && up <= A)) continue;
      seen.add(key);
      const actual = vel === cap && up === acc && d === dec ? seed : motion(vel, up, d);
      if (!actual) continue;
      const stop = actual.shift + actual.profile.stop;
      if (retry && braking && !brake) brake = [stop - remain, vel, up, d];
      const err = followError(path, distance, actual, length, up, d, seconds, tolerance);
      if (Number.isFinite(err) && nextMove && stop > seconds + remain + 1e-10) {
        if (!best) adjusted = stop - remain;
        continue;
      }
      if (err < error) {
        best = { ...goalMove, vel, accVel: up, decVel: d };
        error = err;
        adjusted = stop - remain;
        if (error < 1e-5) break;
      }
    }
    if (!best && retry && brake) {
      let [lead, vel, up, d] = brake;
      if (lead < seconds && up > 0.1) {
        const slower = motion(vel, quantize(up - 0.1), d);
        if (slower) lead = slower.shift + slower.profile.stop - remain;
      }
      retry.push(lead * 1000);
    }
    return { move: best, error, adjusted };
  };
  return { solve, hint, wait: 0 };
};
