import { bisectLeft, bisectRight, ulp } from "./algorithm-params";
import { axisDelta } from "./entry-model";
import { axisEntryTime, modelFrame, stateAt, MATCH_VELOCITY, type Context } from "./nonforced-curve";

/** 只记录等距帧的起点、步长和数量，长动作不按毫秒分配数组。 */
export class Grid {
  constructor(readonly first: number, readonly step: number, readonly count = 1) {}
  at(index: number) { return this.first + this.step * index; }
  get last() { return this.at(this.count - 1); }
  slice(start: number, end = this.count) {
    return new Grid(this.at(start), this.step, Math.max(0, end - start));
  }
}

/** 只沿运行方向逐段回退。公共动作段按原始关键帧划分，系数阶段不改变停止段归属。 */
export function* searchRanges(
  ctx: Context, stopped: number, maxSkip: number | null,
): Generator<[number, number]> {
  const { begin, end, reverse, tracks, step } = ctx;
  if (!Number.isFinite(stopped)) throw new Error("上次停止时间必须为有效数值");
  if (maxSkip !== null && (!Number.isFinite(maxSkip) || maxSkip < 0)) {
    throw new Error("最大跳过时间必须为非负有限数值或空值");
  }
  const reference = Math.min(end, Math.max(begin, stopped));
  const active = tracks.filter(({ active, pieces }) => pieces.some((p) => active.some((i) => p.b[i] || p.c[i])))
    .map(({ clock, model }) => {
      const nodes = new Set(model.segments.flatMap((s) => [s.start_frame, s.end_frame]));
      return { clock, nodes: [...nodes].sort((a, b) => a - b) };
    });
  if (!active.length) {
    yield [reference, reference];
    return;
  }
  let lower = begin;
  let upper = end;
  if (maxSkip !== null) {
    if (reverse) lower = Math.max(begin, Math.ceil((reference - maxSkip) / step) * step);
    else upper = Math.min(end, Math.floor((reference + maxSkip) / step) * step);
  }
  // 主控只接受 0 到单轮公共末帧之间的接入帧，无限循环也无需展开此范围之外的轮次。
  const last = Math.max(...tracks.map((track) => track.clock.last));
  let cursor = reference;
  while (true) {
    let left = begin;
    let right = end;
    const takeLeft = cursor === end || (reverse && cursor !== begin);
    for (const { clock, nodes } of active) {
      if (cursor < clock.begin || (takeLeft && cursor === clock.begin)) right = Math.min(right, clock.begin);
      else if (cursor > clock.end || (!takeLeft && cursor === clock.end)) left = Math.max(left, clock.end);
      else {
        const local = modelFrame(clock, cursor, takeLeft, nodes);
        const j = (takeLeft ? bisectLeft : bisectRight)(nodes, local);
        const offset = cursor - local;
        left = Math.max(left, offset + nodes[j - 1]!);
        right = Math.min(right, offset + nodes[j]!);
      }
    }
    const a = Math.max(left, lower);
    const b = Math.min(right, upper);
    if (a <= b && a <= last && b >= 0) yield [a, b];
    if (reverse ? left <= Math.max(lower, 0) : right >= Math.min(upper, last)) return;
    const next = reverse ? left : right;
    if (next === cursor) return;
    cursor = next;
  }
}

/** 循环接缝、非整步长边界单独计算，区间内部使用对齐到绝对毫秒的整步网格。 */
export function* candidateGrids(ctx: Context, start: number, end: number): Generator<Grid> {
  const { reverse, step } = ctx;
  const boundaries = new Set([start, end]);
  for (const { clock, pieces } of ctx.tracks) {
    const left = Math.max(start, clock.begin);
    const right = Math.min(end, clock.end);
    if (left > right) continue;
    const period = clock.last - clock.first;
    const nodes = new Set(pieces.flatMap((p) => [p.start, p.end]));
    nodes.add(clock.first);
    nodes.delete(clock.last);
    if (start < clock.end && clock.end < end) boundaries.add(clock.end);
    for (const node of nodes) {
      const last = Math.floor((right - node) / period);
      for (let k = Math.ceil((left - node) / period); k <= last; k++) {
        const point = node + k * period;
        if (start < point && point < end && point >= clock.begin && point < clock.end) boundaries.add(point);
      }
    }
  }
  const dir = reverse ? -1 : 1;
  const points = [...boundaries].sort((a, b) => dir * (a - b));
  for (const [j, point] of points.entries()) {
    yield new Grid(point, dir * step);
    if (j + 1 === points.length) return;
    const next = points[j + 1]!;
    const first = (Math.floor(dir * point / step) + 1) * step;
    const count = Math.ceil((Math.ceil(dir * next) - first) / step);
    if (count > 0) yield new Grid(dir * first, dir * step, count);
  }
}

type Trimmed = { grid: Grid; monotone: boolean; constant: boolean };

/** 用最短加速距离和各轴可行时间窗裁掉无解前缀。换向和最短路径切换处保留逐帧判断。 */
export const trimGrid = (ctx: Context, grid: Grid): Trimmed => {
  const original = { grid, monotone: false, constant: false };
  if (grid.count < 2) return original;
  const span = Math.abs(grid.last - grid.first) / 1000;
  let earliest = 0;
  let waiting = 0;
  let timeGuard = 1e-8;
  let constant = true;
  const rolling: { c: number; speed: number; cap: number; factor: number; dec: number }[] = [];
  for (const track of ctx.tracks) {
    const { model, current, periods } = track;
    const { position, velocity } = stateAt(track, grid.first);
    const final = stateAt(track, grid.last);
    for (const i of track.active) {
      const speed = Math.abs(velocity[i]!);
      const lastSpeed = Math.abs(final.velocity[i]!);
      const period = periods[i]!;
      const delta = axisDelta(position[i]! - current[i]!, period);
      const cap = model.max_velocity_HPY[i]!;
      const acc = model.max_acceleration_HPY[i]!;
      const dec = (model.max_deceleration_HPY ?? model.max_acceleration_HPY)[i]!;
      if (!speed && !lastSpeed) {
        if (constant && delta) {
          const window = axisEntryTime(delta, 0, cap, acc, dec, ctx.tolerance);
          if (!window) return original;
          waiting = Math.max(waiting, window[0] / 1000);
        }
        continue;
      }
      if (Math.min(speed, lastSpeed) <= ctx.tolerance || velocity[i]! * final.velocity[i]! < 0 || acc <= 0) return original;
      const travel = (speed + lastSpeed) * span / 2;
      const signed = Math.sign(velocity[i]!) * delta;
      if (period && Math.max(Math.abs(delta), Math.abs(signed + travel)) >= period / 2 - 1e-9) return original;
      const needed = Math.min(speed, lastSpeed) ** 2 / (2 * acc);
      const guard = Math.max(1e-12, needed * 1e-12, 8 * ulp(Math.max(Math.abs(position[i]!), Math.abs(current[i]!), travel)));
      earliest = Math.max(earliest, (needed - guard - signed) / Math.max(speed, lastSpeed));
      constant = constant && speed === lastSpeed && speed <= cap && dec > 0;
      if (constant) {
        rolling.push({ c: 2 * signed / speed, speed, cap, factor: 1 / acc + 1 / dec, dec });
        timeGuard = Math.max(timeGuard, 2 * guard / speed);
      }
    }
  }
  if (constant && rolling.length) {
    const h = Math.min(...rolling.map((r) => r.c));
    for (const { c, speed, cap, factor, dec } of rolling) {
      const gap = c - h;
      const b = speed * factor;
      let z = (b + Math.sqrt(b * b + 4 * b * gap)) / 2;
      if (z > cap * factor) z = (speed * gap + cap * cap * factor) / (2 * cap - speed);
      waiting = Math.max(waiting, z - speed / dec);
    }
    timeGuard = Math.max(timeGuard, 1e-11 * Math.max(Math.abs(h), waiting, span));
    earliest = Math.max(earliest, (waiting - h) / 2 - timeGuard);
  }
  return { grid: grid.slice(Math.ceil(earliest * 1000 / Math.abs(grid.step))), monotone: true, constant };
};

/** 同向恒加速区间，先按可用加速距离、再按后续增速所需余量排除不可能接续的帧。 */
export const trimAcceleration = (ctx: Context, grid: Grid): Grid => {
  if (grid.count < 3) return grid;
  const span = Math.abs(grid.last - grid.first) / 1000;
  const posTol = ctx.positionTolerance + 1e-9;
  const velTol = MATCH_VELOCITY + 1e-9;
  const margin = 2 * MATCH_VELOCITY + 1e-8;
  let skip = 0;
  for (const track of ctx.tracks) {
    const { model, current, periods } = track;
    const { position, velocity } = stateAt(track, grid.first);
    const final = stateAt(track, grid.last);
    for (const i of track.active) {
      if (velocity[i] === final.velocity[i]) continue;
      const v0 = Math.abs(velocity[i]!);
      const v1 = Math.abs(final.velocity[i]!);
      const acc = (v1 - v0) / span;
      const limit = model.max_acceleration_HPY[i]!;
      const d0 = Math.sign(velocity[i]!) * axisDelta(position[i]! - current[i]!, periods[i]);
      const travel = (v0 + v1) * span / 2;
      const missing = v0 * v0 / (2 * limit) - d0;
      const guard = 1e-9 * Math.max(1, Math.abs(d0), travel, Math.abs(missing)) + 32 * ulp(position[i]!);
      if (missing > guard) {
        if (limit <= acc || (1 - acc / limit) * travel < missing - guard) return grid.slice(0, 0);
        const x = (missing - guard) / (1 - acc / limit);
        skip = Math.max(skip, 2 * x / (v0 + Math.sqrt(Math.max(0, v0 * v0 + 2 * acc * x))));
      }
      if (v1 - v0 <= margin || model.model_type === 3) continue;
      const distance = Math.max(0, d0 + travel) + posTol + guard;
      let gap = Math.abs(2 * acc * d0 - v0 * v0) - 2 * acc * (posTol + guard) - velTol * (2 * v1 + velTol);
      gap -= 1e-9 * Math.max(1, v1 * v1, 2 * acc * distance);
      if (gap > 0) skip = Math.max(skip, span - margin / acc - 2 * distance * margin / gap);
    }
  }
  return grid.slice(Math.max(0, Math.floor(skip * 1000 / Math.abs(grid.step))));
};
