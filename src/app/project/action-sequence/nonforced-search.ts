import { pythonRound, ulp } from "./algorithm-params";
import { axisDelta } from "./entry-model";
import { MATCH_VELOCITY, checkFrame, followPath, type Candidate, type Context } from "./nonforced-curve";
import { candidateGrids, searchRanges, trimAcceleration, trimGrid, type Grid } from "./nonforced-grid";
import { prepareAxisMove } from "./nonforced-move";
import { BinaryHeap } from "./speed-interval";

type Bounds = [number, number] | null;

/** 匀速段首帧回放失败后，按 0.1 加速度档位筛掉无法共用准备时间的区间。 */
function* cruiseRanges(ctx: Context, grid: Grid, candidate: Candidate): Generator<Grid> {
  const slack = ctx.positionTolerance + (MATCH_VELOCITY + 1e-9) ** 2 / 0.2 + 1e-8;
  const axes: { offset: number; factor: number; half: number; cap: number }[] = [];
  let preferred = -Infinity;
  let lastMove = true;
  for (const [n, track] of ctx.tracks.entries()) {
    const { model, clock, periods } = track;
    const state = candidate.states[n]!;
    const left = (ctx.reverse ? grid.first - clock.begin : clock.end - grid.first) / 1000;
    for (const i of track.active) {
      const speed = Math.abs(state.velocity[i]!);
      const current = track.current[i]!;
      const period = periods[i]!;
      const distance = Math.abs(axisDelta(state.position[i]! - current, period));
      if (!speed) {
        if (distance || current !== pythonRound(current, 1)) lastMove = false;
        continue;
      }
      const path = followPath(track, grid.first, i, state, ctx.tolerance);
      if (!path || speed <= ctx.tolerance) {
        yield grid.slice(1);
        return;
      }
      const dec = (speed - path[1]!.speed) / path[1]!.time;
      const limit = (model.max_deceleration_HPY ?? model.max_acceleration_HPY)[i]!;
      if (dec < 0 || dec > limit + 1e-10) {
        yield grid.slice(1);
        return;
      }
      if (model.model_type === 3) {
        lastMove = false;
        continue;
      }
      if (!dec && speed === pythonRound(speed, 1) && path.every((p) => p.speed <= speed + 1e-9)) {
        const cap = Math.min(65535, Math.floor(model.max_acceleration_HPY[i]! * 10 + 1e-10));
        if (cap < 1) return;
        axes.push({ offset: distance / speed, factor: 5 * speed, half: slack / speed, cap });
      } else lastMove = false;
      const last = path[path.length - 1]!;
      if (period || left > last.time + 1e-10 || last.speed > 1e-9) lastMove = false;
      if (lastMove) {
        const goal = state.position[i]! + Math.sign(state.velocity[i]!) * last.distance;
        const previous = path[path.length - 2]!;
        const brake = previous.speed / (last.time - previous.time);
        if ([goal, brake].some((value) => Math.abs(Math.abs((value * 10) % 1) - 0.5) < 1e-6)) {
          lastMove = false;
          continue;
        }
        const move = prepareAxisMove(ctx, track, i, state, path, left);
        if (!move || move.hint <= 0) lastMove = false;
        else preferred = Math.max(preferred, move.hint);
      }
    }
  }
  if (axes.length < 2) {
    yield grid.slice(1);
    return;
  }

  const guard = 0.001 + 1e-8;
  const possible = (a: number, b: number): boolean => {
    let lo = a - guard;
    const hi = b + guard;
    for (let j = 0; j < 128; j++) {
      let advanced = false;
      for (const { offset, factor, half, cap } of axes) {
        const gap = lo - offset - half;
        const n = gap > 0 ? Math.min(cap, Math.floor(factor / gap + 1e-8)) : cap;
        if (n <= 0) return false;
        const earliest = offset + factor / n - half;
        if (earliest > hi) return false;
        if (earliest > lo + 1e-10) {
          lo = earliest;
          advanced = true;
          break;
        }
      }
      if (!advanced) return true;
    }
    return true;
  };
  const bounds = (index: number): Bounds => {
    const frame = grid.at(index);
    const row = checkFrame(ctx, frame);
    if (!row) return null;
    const offset = Math.abs(frame - grid.first) / 1000;
    return [row.low / 1000 - offset, row.high / 1000 - offset];
  };
  const preferredOk = lastMove && possible(preferred, preferred);
  function* visit(first: number, last: number, start: Bounds, end: Bounds): Generator<Grid> {
    if (!start || !end) {
      yield grid.slice(first, last + 1);
      return;
    }
    const [a, b] = start;
    const [c, d] = end;
    if (!possible(c, d)) return;
    if (lastMove) {
      if (preferredOk && a <= preferred && preferred <= b) {
        yield grid.slice(first, last + 1);
        return;
      }
      if (!((preferredOk && c - guard <= preferred && preferred <= d + guard) ||
          possible(c, a) || possible(b, d) || possible((a + b) / 2, (c + d) / 2))) return;
    } else if (possible(a, b)) {
      yield grid.slice(first, last + 1);
      return;
    }
    if (last - first < 8) {
      yield grid.slice(first, last + 1);
      return;
    }
    const middle = Math.floor((first + last) / 2);
    const center = bounds(middle);
    yield* visit(first, middle, start, center);
    yield* visit(middle + 1, last, center, end);
  }
  yield* visit(1, grid.count - 1, [candidate.low / 1000, candidate.high / 1000], bounds(grid.count - 1));
}

/** 只在匀速段二分理论时间窗。协议取整后是否能接续，仍逐帧回放。 */
function* candidates(ctx: Context, grid: Grid, constant: boolean, filterTimes: boolean): Generator<Candidate> {
  for (let j = 0; j < grid.count; j++) {
    const candidate = checkFrame(ctx, grid.at(j));
    if (candidate) {
      yield candidate;
      if (filterTimes && grid.count - j >= 32) {
        for (const group of cruiseRanges(ctx, grid.slice(j), candidate)) yield* candidates(ctx, group, false, false);
        return;
      }
    } else if (constant && j === 0 && grid.count > 2) {
      let left = 0;
      let right = grid.count - 1;
      if (!checkFrame(ctx, grid.last)) return;
      while (right - left > 1) {
        const mid = Math.floor((left + right) / 2);
        if (checkFrame(ctx, grid.at(mid))) right = mid;
        else left = mid;
      }
      j = right - 1;
    }
  }
}

const compare = (a: Candidate, b: Candidate, reverse: boolean) =>
  a.peak - b.peak || a.sum - b.sum || (reverse ? b.frame - a.frame : a.frame - b.frame);

const atTerminal = (ctx: Context, frame: number): boolean => {
  const terminal = ctx.reverse ? ctx.begin : ctx.end;
  return Number.isFinite(terminal) &&
    (ctx.reverse ? frame <= terminal + 8 * ulp(terminal) : frame >= terminal - 8 * ulp(terminal));
};

type Verify<T> = (candidate: Candidate) => T | null;

const searchWindow = <T>(ctx: Context, start: number, end: number, verify: Verify<T>): T | null => {
  let best: Candidate | undefined;
  let result: T | null = null;
  for (const frames of candidateGrids(ctx, start, end)) {
    const { grid, monotone, constant } = trimGrid(ctx, frames);
    for (const row of candidates(ctx, grid, constant, false)) {
      if (atTerminal(ctx, row.frame)) return result;
      if (best && compare(row, best, ctx.reverse) >= 0) {
        if (monotone) break;
        continue;
      }
      const plan = verify(row);
      if (plan === null) continue;
      best = row;
      result = plan;
      if (!row.peak) return result;
      if (monotone) break;
    }
  }
  return result;
};

/** 无停止参考时全动作搜索。每个单调区间只保留一个候选，按距离合并后再试单次 Move。 */
const searchWhole = <T>(ctx: Context, verify: Verify<T>): T | null => {
  type Stream = { row: Candidate; source: Generator<Candidate> };
  const queue = new BinaryHeap<Stream>((a, b) => compare(a.row, b.row, ctx.reverse));
  const advance = (source: Generator<Candidate>) => {
    const next = source.next();
    if (!next.done) queue.push({ row: next.value, source });
  };
  const sections = (frames: Grid) => {
    let { grid, monotone, constant } = trimGrid(ctx, frames);
    if (!grid.count) return;
    if (grid.count > 1 && !monotone) {
      const middle = Math.floor(grid.count / 2);
      sections(grid.slice(0, middle));
      sections(grid.slice(middle));
      return;
    }
    if (!constant) grid = trimAcceleration(ctx, grid);
    if (grid.count) advance(candidates(ctx, grid, constant, true));
  };

  const grids = candidateGrids(ctx, ctx.first, ctx.last);
  const origin = ctx.reverse ? ctx.last : ctx.first;
  const first = checkFrame(ctx, origin);
  if (first && !first.peak) {
    const plan = verify(first);
    if (plan !== null) return plan;
  }
  const initial = grids.next();
  if (!initial.done && first?.peak) advance(candidates(ctx, initial.value, false, false));
  for (const grid of grids) {
    if (atTerminal(ctx, grid.first)) break;
    sections(grid.count > 1 && atTerminal(ctx, grid.last) ? grid.slice(0, grid.count - 1) : grid);
  }
  while (queue.size) {
    const { row, source } = queue.pop()!;
    const plan = verify(row);
    if (plan !== null) return plan;
    advance(source);
  }
  return null;
};

export const searchNonforced = <T>(
  ctx: Context, stopped: number | null | undefined, maxSkip: number | null, verify: Verify<T>,
): T | null => {
  if (stopped == null) return searchWhole(ctx, verify);
  for (const [start, end] of searchRanges(ctx, stopped, maxSkip)) {
    const plan = searchWindow(ctx, start, end, verify);
    if (plan !== null) return plan;
  }
  return null;
};
