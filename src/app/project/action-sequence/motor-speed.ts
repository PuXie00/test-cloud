import { COEFFICIENT_NAMES, type AlgorithmModel, type CoefficientPiece, type Hpy } from "./algorithm-params";
import { BinaryHeap, comb, interval as I, nextUp, SpeedInterval } from "./speed-interval";

/** adjust_speed.py 的 7/9 型实轴峰速。两种平台共用吊点凸包、偏移、区间投影和细分队列。 */
type Range = SpeedInterval;
type Edge = { x: number; y: number; dx: Range; dy: Range; cross: Range; denominator: Range };
type Geometry = {
  points: Hpy[];
  edges: Edge[];
  minRadius: number;
  maxRadius: number;
  base1: number;
  base2: number;
  height: number;
  beta: number;
  xy: boolean;
};
type Offset = [Range, Range, Range, Range];
type Bounds = [lower: number, upper: number];
type Curves = Range[][];
const ZERO = I(0);
const RADIANS = I(3.1415926, Math.PI).div(180);
const HALF_PI_PLC = 1.5707963;

const prepareGeometry = (model: AlgorithmModel): Geometry => {
  const { Baseheight1: base1, Baseheight2: base2, maxheight: height, betainit: beta = 0 } = model;
  if (base1 === undefined || base2 === undefined || height === undefined ||
      ![base1, base2, height, beta].every(Number.isFinite) || height <= 0) throw new Error("高度或初始角度无效");
  if (!((base1 > 0 && base2 === 0) || (base1 === 0 && base2 > 0))) throw new Error("两个基准高度应一个为正数，另一个为零");
  const xy = model.model_type === 9;
  const input = model.point_init_pos;
  if (!input || input.length < (xy ? 2 : 3)) throw new Error(xy ? "XY多点摆至少需要2个吊点" : "多点摆至少需要3个吊点");
  if (model.motor_num !== input.length) throw new Error("motor_num须与吊点数量一致");
  const points = input.map((p): Hpy => {
    if (![2, 3].includes(p.length) || !p.every(Number.isFinite)) throw new Error("吊点坐标无效");
    return [p[0], p[1], p[2] ?? 0];
  });
  const geometry: Geometry = { points, edges: [], minRadius: Infinity, maxRadius: 0, base1, base2, height, beta, xy };
  if (points.length === 2) {
    const [x1, y1, z1] = points[0]!;
    const [x2, y2, z2] = points[1]!;
    const onX = !y1 && !y2 && x1 !== x2 && Math.min(x1, x2) <= 0 && Math.max(x1, x2) >= 0;
    const onY = !x1 && !x2 && y1 !== y2 && Math.min(y1, y2) <= 0 && Math.max(y1, y2) >= 0;
    if (z1 || z2 || !(onX || onY)) throw new Error("XY双吊点必须位于同一坐标轴上且线段包含原点");
    return geometry;
  }

  const ordered = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1])
    .filter(([x, y], i, all) => !i || x !== all[i - 1]![0] || y !== all[i - 1]![1]);
  const hull: Hpy[] = [];
  for (const sequence of [ordered, [...ordered].reverse()]) {
    const chain: Hpy[] = [];
    for (const point of sequence) {
      const [x, y] = point;
      while (chain.length >= 2) {
        const [x1, y1] = chain[chain.length - 2]!;
        const [x2, y2] = chain[chain.length - 1]!;
        if ((x2 - x1) * (y - y1) > (y2 - y1) * (x - x1)) break;
        chain.pop();
      }
      chain.push(point);
    }
    hull.push(...chain.slice(0, -1));
  }
  if (hull.length < 3) throw new Error("吊点不能全部共线");
  for (const [j, [x, y]] of hull.entries()) {
    const [u, v] = hull[(j + 1) % hull.length]!;
    if (x * v - y * u <= 0) throw new Error("模型中心必须严格位于吊点凸包内");
    const dx = I(u).sub(x);
    const dy = I(v).sub(y);
    const cross = I(x).mul(v).sub(I(y).mul(u));
    if (cross.lo <= 0) throw new Error("凸包边与模型中心过近");
    const min = cross.div(dx.square().add(dy.square()).sqrt()).lo;
    const max = Math.max(I(x).square().add(I(y).square()).sqrt().hi, I(u).square().add(I(v).square()).sqrt().hi);
    geometry.minRadius = Math.min(geometry.minRadius, min);
    geometry.maxRadius = Math.max(geometry.maxRadius, max);
    geometry.edges.push({ x, y, dx, dy, cross, denominator: cross.div(I(min, max)) });
  }
  return geometry;
};

/** 每条可相交的边都参与，顶点处同时覆盖两侧的偏移速度。null 表示区间过宽，需要细分。 */
function* edgeMotion(
  edges: Edge[], sy: Range, cy: Range, dbeta: Range, p: Range, dp: Range, distance: Range, speed: Range,
): Generator<[Range, Range] | null> {
  for (const { x, y, dx, dy, cross, denominator } of edges) {
    const raw = sy.mul(dy).sub(cy.mul(dx));
    const lo = Math.max(raw.lo, denominator.lo);
    const hi = Math.min(raw.hi, denominator.hi);
    if (lo > hi) continue;
    const den = I(lo, hi);
    const u = cy.mul(x).sub(sy.mul(y)).div(den);
    if (u.hi < 0 || u.lo > 1) continue;
    const radius = cross.div(den);
    const dr = radius.square().div(cross).neg().mul(cy.mul(dy).add(sy.mul(dx))).mul(dbeta);
    const sign = p.lo < 0 && p.hi > 0 ? I(-1, 1) : I(p.hi <= 0 ? -1 : 1);
    const ratio = I(p.minAbs(), p.maxAbs()).div(HALF_PI_PLC);
    if (ratio.lo >= 1) {
      yield [sign.mul(radius), sign.mul(dr)];
      continue;
    }
    const rawPower = I(1.73).add(distance.div(radius).mul(0.52));
    if (rawPower.hi <= 1) throw new Error("参考高度异常，无法确定水平偏移速度上界");
    if (rawPower.lo <= 1) {
      yield null;
      return;
    }
    const n = I(Math.min(100, rawPower.lo), Math.min(100, rawPower.hi));
    let dn = speed.div(radius).sub(distance.mul(dr).div(radius.square())).mul(0.52);
    if (rawPower.lo >= 100) dn = ZERO;
    else if (rawPower.hi >= 100) dn = I(Math.min(0, dn.lo), Math.max(0, dn.hi));

    const rho = I(Math.max(0, ratio.lo), Math.min(1, ratio.hi));
    const weight = rho.power(n);
    // rho^n log(rho) 在 0 处极限为 0，极小值在 exp(-1/n)。
    const ends = [rho.lo, rho.hi];
    const logPower = (r: number, power: number) => r ? r ** power * Math.log(r) : 0;
    let minimum = Math.min(...ends.map((r) => logPower(r, n.lo)));
    const maximum = Math.max(...ends.map((r) => logPower(r, n.hi)));
    const critical = Math.exp(-1 / n.lo);
    if (rho.lo <= critical && critical <= rho.hi) minimum = Math.min(minimum, -1 / (Math.E * n.lo));
    const weightLog = I(minimum, maximum).widen(16);
    const offset = sign.mul(radius).mul(weight);
    let velocity = sign.mul(dr.mul(weight).add(radius.mul(weightLog).mul(dn)))
      .add(radius.mul(n).mul(rho.power(n.sub(1))).mul(dp.div(HALF_PI_PLC)));
    if (ratio.hi >= 1) {
      const saturated = sign.mul(dr);
      velocity = I(Math.min(velocity.lo, saturated.lo), Math.max(velocity.hi, saturated.hi));
    }
    yield [offset, velocity];
  }
}

function* xyOffsets(
  geometry: Geometry, sp: Range, cp: Range, sr: Range, cr: Range,
  dp: Range, dr: Range, distance: Range, speed: Range,
): Generator<Offset | null> {
  const { points, edges, minRadius, maxRadius } = geometry;
  if (points.length === 2) {
    yield [ZERO, ZERO, ZERO, ZERO];
    return;
  }
  const nx = sr.neg().mul(cp);
  const ny = sp;
  const dnx = cr.neg().mul(dr).mul(cp).add(sr.mul(sp).mul(dp));
  const dny = cp.mul(dp);
  const sine = nx.square().add(ny.square()).sqrt();
  const cosine = cp.mul(cr);
  const tilt = SpeedInterval.outward(Math.atan2(sine.lo, cosine.hi), Math.atan2(sine.hi, cosine.lo));
  if (tilt.lo <= 1e-8) {
    yield [ZERO, ZERO, ZERO, ZERO];
    if (tilt.hi <= 1e-8) return;
  }
  if (sine.lo <= 0) {
    // 可能经过水平位姿，直接包围水平偏移及其速度，避免方向角导数除以零。
    const n = I(1.73).add(distance.div(I(minRadius, maxRadius)).mul(0.52));
    if (n.lo <= 1 || cosine.lo <= 0) {
      yield null;
      return;
    }
    const n0 = Math.min(100, n.lo);
    const n1 = Math.min(100, n.hi);
    const rho = Math.min(1, tilt.hi / HALF_PI_PLC);
    const slope = maxRadius ** 2 / minRadius;
    const w = Math.hypot(dnx.maxAbs(), dny.maxAbs());
    const scale = Math.PI / (2 * HALF_PI_PLC);
    const logPeak = (power: number) => {
      const t = Math.min(rho, Math.exp(-1 / power));
      return t > 0 ? -(t ** power) * Math.log(t) : 1 / (Math.E * power);
    };
    let pos = maxRadius * rho ** n0;
    let vel = (slope + maxRadius) * w * scale * rho ** (n0 - 1);
    vel += 0.52 * (speed.maxAbs() * logPeak(n0) + distance.maxAbs() * slope * w * scale * logPeak(n0 - 1) / minRadius);
    vel += maxRadius * n1 * rho ** (n0 - 1) * w / (cosine.lo * HALF_PI_PLC);
    for (let j = 0; j < 32; j++) {
      pos = nextUp(pos);
      vel = nextUp(vel);
    }
    yield [I(-pos, pos), I(-pos, pos), I(-vel, vel), I(-vel, vel)];
    return;
  }
  const sy = nx.div(sine);
  const cy = ny.div(sine);
  const dbeta = ny.mul(dnx).sub(nx.mul(dny)).div(sine.square());
  const dtilt = sp.mul(cr).mul(dp).add(cp.mul(sr).mul(dr)).div(sine);
  for (const motion of edgeMotion(edges, sy, cy, dbeta, tilt, dtilt, distance, speed)) {
    if (!motion) {
      yield null;
      return;
    }
    const [offset, derivative] = motion;
    yield [
      sy.mul(offset), cy.mul(offset),
      cy.mul(dbeta).mul(offset).add(sy.mul(derivative)),
      sy.neg().mul(dbeta).mul(offset).add(cy.mul(derivative)),
    ];
  }
}

/** 绳长变化率是绳向量导数在绳方向上的投影，选离零最远的分量作分母。 */
const projection = (x: Range, y: Range, z: Range, dx: Range, dy: Range, dz: Range): Bounds => {
  const norm = nextUp(Math.hypot(dx.maxAbs(), dy.maxAbs(), dz.maxAbs()));
  if (x.minAbs() > z.minAbs()) [x, z, dx, dz] = [z, x, dz, dx];
  if (y.minAbs() > z.minAbs()) [y, z, dy, dz] = [z, y, dz, dy];
  if (z.minAbs() === 0) return [0, norm];
  const rx = x.div(z);
  const ry = y.div(z);
  const projected = dz.add(rx.mul(dx)).add(ry.mul(dy)).div(I(1).add(rx.square()).add(ry.square()).sqrt());
  return [projected.minAbs(), Math.min(projected.maxAbs(), norm)];
};

const controlRange = (row: Range[]) => I(Math.min(...row.map((v) => v.lo)), Math.max(...row.map((v) => v.hi)));

const forward = (geometry: Geometry, curves: Curves): Bounds => {
  const { points, edges, base1, base2, height, beta, xy } = geometry;
  const [h, pitch, roll, dh, dPitch, dRoll] = curves.map(controlRange) as [Range, Range, Range, Range, Range, Range];
  const distance = base1 ? h.add(base1) : I(base2).add(height).sub(h);
  const speed = base1 ? dh : dh.neg();
  const p = pitch.neg().mul(RADIANS);
  const dp = dPitch.neg().mul(RADIANS);
  const r = roll.add(beta).neg().mul(RADIANS);
  const dr = dRoll.neg().mul(RADIANS);
  if (xy && Math.max(p.maxAbs(), r.maxAbs()) >= Math.PI / 2) {
    if (Math.max(p.minAbs(), r.minAbs()) >= Math.PI / 2) throw new Error("XY 多点摆的两个倾角都须在 (-90°, 90°) 内");
    return [0, Infinity];
  }
  const sp = p.trig();
  const cp = p.trig(true);
  const sr = r.trig();
  const cr = r.trig(true);
  let lower = Infinity;
  let upper = 0;
  if (xy) {
    // XY 多点摆先绕 X，再绕 Y，叠加水平偏移。
    for (const motion of xyOffsets(geometry, sp, cp, sr, cr, dp, dr, distance, speed)) {
      if (!motion) return [0, Infinity];
      const [ox, oy, dox, doy] = motion;
      let edgeLower = 0;
      for (const [x, y, z] of points) {
        const y1 = cp.mul(y).sub(sp.mul(z));
        const z1 = sp.mul(y).add(cp.mul(z));
        const [low, high] = projection(
          cr.mul(x).add(sr.mul(z1)).sub(x).add(ox),
          y1.sub(y).add(oy),
          sr.neg().mul(x).add(cr.mul(z1)).sub(z).sub(distance),
          sr.neg().mul(x).add(cr.mul(z1)).mul(dr).add(sr.mul(y1).mul(dp)).add(dox),
          z1.neg().mul(dp).add(doy),
          cr.neg().mul(x).sub(sr.mul(z1)).mul(dr).add(cr.mul(y1).mul(dp)).sub(speed),
        );
        edgeLower = Math.max(edgeLower, low);
        upper = Math.max(upper, high);
      }
      lower = Math.min(lower, edgeLower);
    }
  } else {
    // 普通多点摆的 Y 为倾斜方向角，沿该方向投影只需水平与垂直两个分量。
    for (const motion of edgeMotion(edges, sr, cr, dr, p, dp, distance, speed)) {
      if (!motion) return [0, Infinity];
      const [offset, derivative] = motion;
      let edgeLower = 0;
      for (const [x, y, z] of points) {
        const t = sr.mul(x).add(cr.mul(y));
        const dt = cr.mul(x).sub(sr.mul(y)).mul(dr);
        const [low, high] = projection(
          cp.sub(1).mul(t).sub(sp.mul(z)).add(offset), ZERO,
          sp.mul(t).add(cp.sub(1).mul(z)).sub(distance),
          sp.neg().mul(dp).mul(t).add(cp.sub(1).mul(dt)).sub(cp.mul(dp).mul(z)).add(derivative), ZERO,
          cp.mul(dp).mul(t).add(sp.mul(dt)).sub(sp.mul(dp).mul(z)).sub(speed),
        );
        edgeLower = Math.max(edgeLower, low);
        upper = Math.max(upper, high);
      }
      lower = Math.min(lower, edgeLower);
    }
  }
  if (!Number.isFinite(lower)) throw new Error("当前方向找不到凸包交点");
  return [lower, upper];
};

const controls = (coefficients: Range[], powers: Range[]): Range[] => {
  while (coefficients.length > 1 && coefficients[coefficients.length - 1]!.isZero()) coefficients.pop();
  const degree = coefficients.length - 1;
  for (let k = 1; k <= degree; k++) coefficients[k] = coefficients[k]!.mul(powers[k]!);
  return coefficients.map((_, i) => {
    let value = ZERO;
    for (let k = 0; k <= i; k++) value = value.add(coefficients[k]!.mul(I(comb(i, k)).div(comb(degree, k))));
    return value;
  });
};

const split = (row: Range[]): [Range[], Range[]] => {
  const left = [row[0]!];
  const right = [row[row.length - 1]!];
  while (row.length > 1) {
    row = row.slice(0, -1).map((v, i) => v.add(row[i + 1]!).mul(0.5));
    left.push(row[0]!);
    right.push(row[row.length - 1]!);
  }
  return [left, right.reverse()];
};

type Interval = { upper: number; order: number; curves: Curves };

/** 每个模型的全部阶段共用 4096 次细分预算，达到 0.01% 或用完预算都取保守上界。 */
export const motorSpeedPeak = (model: AlgorithmModel, pieces: CoefficientPiece[], peaks: Hpy, unit: number): number => {
  const geometry = prepareGeometry(model);
  const { xy, points, beta } = geometry;
  const [vh, vp, vy] = peaks;
  if (!vh && !vp && !vy) return 0;
  const level = !vp && pieces.every((p) => !p.a[1]);
  const rollZero = !vy && pieces.every((p) => p.a[2] + beta === 0);
  if (level && (!xy || rollZero)) return vh;
  if (points.length === 2 && ((points.every((p) => !p[1]) && rollZero) || (points.every((p) => !p[0]) && level))) return vh;

  const queue = new BinaryHeap<Interval>((a, b) => b.upper - a.upper || a.order - b.order);
  const rate = I(1000).div(unit);
  let best = 0;
  let order = 0;
  const enqueue = (curves: Curves, parent: number) => {
    const [low, high] = forward(geometry, curves);
    best = Math.max(best, low);
    queue.push({ upper: Math.min(parent, high), order: order++, curves });
  };
  for (const piece of pieces) {
    const duration = I(piece.end_frame).sub(piece.start_frame).div(unit);
    const powers = [I(1)];
    for (let k = 0; k < 5; k++) powers.push(powers[k]!.mul(duration));
    const positions: Curves = [];
    const velocities: Curves = [];
    for (let i = 0; i < 3; i++) {
      const coeffs = COEFFICIENT_NAMES.map((name) => I(piece[name][i]!));
      const derivative = coeffs.slice(1).map((v, index) => v.mul(index + 1).mul(rate));
      positions.push(controls(coeffs, powers));
      velocities.push(controls(derivative, powers));
    }
    enqueue([...positions, ...velocities], Infinity);
  }
  for (let iteration = 0; iteration < 4096; iteration++) {
    const { upper, curves } = queue.peek()!;
    if (upper - best <= Math.max(1e-9, best * 1e-4)) break;
    queue.pop();
    const halves = curves.map(split);
    enqueue(halves.map((pair) => pair[0]), upper);
    enqueue(halves.map((pair) => pair[1]), upper);
  }
  const result = Math.max(best, queue.peek()!.upper);
  if (!Number.isFinite(result)) throw new Error("无法确定有限的实轴速度上界，请检查参考高度及轨迹系数");
  return result;
};
