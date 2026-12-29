/**
 * 一组模型在舞台平面上的位置，和按位置算的几件事：行列、对称、隔一个、谁先谁后。
 * u 向右、w 向下（台口在下），和 3D 顶视图看到的一致；单位 mm。
 */
export type StagePoint = { id: number; u: number; w: number };
export type StageAxis = "u" | "w";

/** 场景坐标换到舞台平面：从台口看，屏幕右边是场景 −X */
export const stagePointOf = (id: number, position: { x: number; z: number }): StagePoint => ({
  id,
  u: -position.x,
  w: position.z,
});

/** 归成一行（列）的容差、算同一批的容差，都按间距的几成 */
const LINE_TOLERANCE = 0.4;
const SIDE_TOLERANCE = 0.2;
const BATCH_TOLERANCE = 0.15;
/** 格子里至少这么多成有模型，才算排成了行列 */
const GRID_FILL = 0.75;

const spanOf = (values: readonly number[]) => {
  const min = Math.min(...values);
  return { min, size: Math.max(...values) - min };
};
const middleOf = (points: readonly StagePoint[], axis: StageAxis): number => {
  const { min, size } = spanOf(points.map((point) => point[axis]));
  return min + size / 2;
};

/** 大致的间距：每台到最近一台的距离，取中间值 */
export const stageSpacing = (points: readonly StagePoint[]): number => {
  const nearest = points
    .map((a) => Math.min(...points.map((b) => (b === a ? Infinity : Math.hypot(a.u - b.u, a.w - b.w)))))
    .filter((distance) => Number.isFinite(distance) && distance > 0)
    .sort((a, b) => a - b);
  return nearest[Math.floor(nearest.length / 2)] ?? 1;
};

/** 沿一根轴靠得近的归成一行（列），按位置从小到大 */
const linesOf = (points: readonly StagePoint[], axis: StageAxis, spacing: number): number[][] => {
  const lines: { last: number; ids: number[] }[] = [];
  for (const point of [...points].sort((a, b) => a[axis] - b[axis])) {
    const line = lines.at(-1);
    if (line && point[axis] - line.last < spacing * LINE_TOLERANCE) {
      line.ids.push(point.id);
      line.last = point[axis];
    } else {
      lines.push({ last: point[axis], ids: [point.id] });
    }
  }
  return lines.map((line) => line.ids);
};

export type StageGrid = {
  /** 从左到右 */
  columns: number[][];
  /** 从后到前（屏幕上从上到下） */
  rows: number[][];
  /** 每台在第几列、第几行 */
  cellOf: ReadonlyMap<number, readonly [column: number, row: number]>;
  /** 排成了横平竖直的行列；围成一圈这类不算 */
  regular: boolean;
};

export const stageGrid = (points: readonly StagePoint[]): StageGrid => {
  const spacing = stageSpacing(points);
  const columns = linesOf(points, "u", spacing);
  const rows = linesOf(points, "w", spacing);
  const rowOf = new Map(rows.flatMap((ids, row) => ids.map((id) => [id, row] as const)));
  const cellOf = new Map(
    columns.flatMap((ids, column) => ids.map((id) => [id, [column, rowOf.get(id)!] as const] as const)),
  );
  const taken = new Set([...cellOf.values()].map(([column, row]) => `${column}:${row}`));
  return {
    columns,
    rows,
    cellOf,
    regular: taken.size === points.length && points.length >= columns.length * rows.length * GRID_FILL,
  };
};

/** 左右（u）或前后（w）对着的那台；正中的对着自己，对面空着的没有 */
export const mirrorPartners = (points: readonly StagePoint[], axis: StageAxis): Map<number, number> => {
  if (points.length === 0) return new Map();
  const middle = middleOf(points, axis);
  const near = stageSpacing(points) * LINE_TOLERANCE;
  return new Map(
    points.flatMap((point) => {
      const target = { ...point, [axis]: 2 * middle - point[axis] };
      const partner = points.find((item) => Math.hypot(item.u - target.u, item.w - target.w) <= near);
      return partner ? [[point.id, partner.id] as const] : [];
    }),
  );
};

/** 在中线的哪边：−1 左（后），1 右（前），0 正中 */
export const stageSides = (points: readonly StagePoint[], axis: StageAxis): Map<number, -1 | 0 | 1> => {
  if (points.length === 0) return new Map();
  const middle = middleOf(points, axis);
  const near = stageSpacing(points) * SIDE_TOLERANCE;
  return new Map(
    points.map((point) => [
      point.id,
      Math.abs(point[axis] - middle) <= near ? 0 : point[axis] < middle ? -1 : 1,
    ]),
  );
};

/** 沿左右或前后归到 0–1；都在一处时取中间 */
export const stageShares = (points: readonly StagePoint[], axis: StageAxis): Map<number, number> => {
  if (points.length === 0) return new Map();
  const { min, size } = spanOf(points.map((point) => point[axis]));
  return new Map(points.map((point) => [point.id, size > 0 ? (point[axis] - min) / size : 0.5]));
};

/** 隔一个的几种挑法：排成一条线的先单数后双数；成片的先隔列，再隔排、棋盘格 */
export const alternatePicks = (points: readonly StagePoint[]): number[][] => {
  const { columns, rows, cellOf } = stageGrid(points);
  if (columns.length < 2 || rows.length < 2) {
    const line = [...points].sort((a, b) => a.u - b.u || a.w - b.w).map((point) => point.id);
    return [line.filter((_, i) => i % 2 === 0), line.filter((_, i) => i % 2 === 1)];
  }
  const pick = (test: (column: number, row: number) => boolean) =>
    points.flatMap((point) => (test(...cellOf.get(point.id)!) ? [point.id] : []));
  return [
    pick((column) => column % 2 === 0),
    pick((_column, row) => row % 2 === 0),
    pick((column, row) => (column + row) % 2 === 0),
  ];
};

/** 谁先谁后 */
export type StageOrder =
  /** 朝一个方向扫过去：角度按屏幕算，0° 向右、90° 向下（从后往前） */
  | { kind: "sweep"; deg: number }
  /** 从一点往外散；inward 是往里收；flat 只看离中线的左右距离 */
  | { kind: "ring"; u: number; w: number; inward?: boolean; flat?: boolean }
  | { kind: "random"; seed: number };

export const ringFromMiddle = (
  points: readonly StagePoint[],
  { inward = false, flat = false }: { inward?: boolean; flat?: boolean } = {},
): StageOrder => ({ kind: "ring", u: middleOf(points, "u"), w: middleOf(points, "w"), inward, flat });

/** 同一个种子每次打乱成一样的，照样再改和撤销重做才对得上 */
const shuffled = (ids: readonly number[], seed: number): number[] => {
  const modulus = 2147483647;
  let state = Math.abs(Math.trunc(seed)) % modulus || 1;
  const random = () => (state = (state * 48271) % modulus) / modulus;
  const list = [...ids];
  for (let i = list.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [list[i], list[j]] = [list[j]!, list[i]!];
  }
  return list;
};

/** 每台排在先后的哪里：0 最先、1 最后，中间按距离，扫过去的快慢才均匀。离得差不多的算同一批 */
export const orderShares = (points: readonly StagePoint[], order: StageOrder): Map<number, number> => {
  if (order.kind === "random") {
    const list = shuffled(points.map((point) => point.id), order.seed);
    return new Map(list.map((id, i) => [id, list.length > 1 ? i / (list.length - 1) : 0]));
  }
  const reach = (point: StagePoint): number => {
    if (order.kind === "sweep") {
      const rad = (order.deg * Math.PI) / 180;
      return point.u * Math.cos(rad) + point.w * Math.sin(rad);
    }
    const distance = order.flat ? Math.abs(point.u - order.u) : Math.hypot(point.u - order.u, point.w - order.w);
    return order.inward ? -distance : distance;
  };
  const near = stageSpacing(points) * BATCH_TOLERANCE;
  const sorted = points.map((point) => ({ id: point.id, at: reach(point) })).sort((a, b) => a.at - b.at);
  let batchAt = sorted[0]?.at ?? 0;
  for (const item of sorted) {
    if (item.at - batchAt < near) item.at = batchAt;
    else batchAt = item.at;
  }
  const { min, size } = spanOf(sorted.map((item) => item.at));
  return new Map(sorted.map(({ id, at }) => [id, size > 0 ? (at - min) / size : 0]));
};

/** 分几批到 */
export const batchCount = (shares: ReadonlyMap<number, number>): number =>
  new Set([...shares.values()].map((share) => share.toFixed(4))).size;

/** 时刻和位置对得上几成才算朝一个方向扫 */
const SWEEP_FIT = 0.96;

/** 现在的先后是不是朝一个方向扫过去：时刻对位置做线性拟合，合得上给出方向（度），合不上为 null */
export const sweepDirection = (
  points: readonly StagePoint[],
  atMsOf: ReadonlyMap<number, number>,
): number | null => {
  const items = points.flatMap((point) => {
    const atMs = atMsOf.get(point.id);
    return atMs === undefined ? [] : [{ u: point.u, w: point.w, t: atMs }];
  });
  if (items.length < 3) return null;
  const mean = (key: "u" | "w" | "t") => items.reduce((sum, item) => sum + item[key], 0) / items.length;
  const center = { u: mean("u"), w: mean("w"), t: mean("t") };
  const product = (a: "u" | "w" | "t", b: "u" | "w" | "t") =>
    items.reduce((sum, item) => sum + (item[a] - center[a]) * (item[b] - center[b]), 0);
  const [uu, ww, uw, ut, wt, tt] = [
    product("u", "u"), product("w", "w"), product("u", "w"), product("u", "t"), product("w", "t"), product("t", "t"),
  ];
  if (tt === 0 || uu + ww === 0) return null;
  const determinant = uu * ww - uw * uw;
  let slope: { u: number; w: number };
  if (determinant > 1e-6 * (uu + ww) ** 2) {
    slope = { u: (ut * ww - wt * uw) / determinant, w: (wt * uu - ut * uw) / determinant };
  } else {
    // 排成一条线：只能沿着这条线扫
    const line = uu >= ww ? { u: 1, w: uw / uu } : { u: uw / ww, w: 1 };
    const along = (line.u * ut + line.w * wt) / ((line.u * line.u + line.w * line.w) * (uu + ww));
    slope = { u: line.u * along, w: line.w * along };
  }
  const explained = (slope.u * ut + slope.w * wt) / tt;
  if (explained < SWEEP_FIT) return null;
  return Math.round((Math.atan2(slope.w, slope.u) * 180) / Math.PI);
};

/** 时刻落在 0.1 秒的格子上，差不到这么多算对得上 */
const ORDER_FIT_MS = 100;

/**
 * 现在是哪种先后。记着的那种还对得上就是它（排过以后又撤销、又拖过的就不算了），
 * 再看是不是朝一个方向扫，再试中间往两边、两边往中间、往外散；一起到的、没有规律的为 null
 */
export const detectOrder = (
  points: readonly StagePoint[],
  atMsOf: ReadonlyMap<number, number>,
  remembered: StageOrder | null,
): StageOrder | null => {
  const times = points.map((point) => atMsOf.get(point.id));
  if (points.length < 2 || !times.every((atMs) => atMs !== undefined)) return null;
  const { min, size } = spanOf(times);
  if (size === 0) return null;
  const fits = (order: StageOrder): boolean => {
    const shares = orderShares(points, order);
    return points.every((point) => Math.abs(atMsOf.get(point.id)! - min - shares.get(point.id)! * size) <= ORDER_FIT_MS);
  };
  if (remembered && fits(remembered)) return remembered;
  const deg = sweepDirection(points, atMsOf);
  if (deg !== null) return { kind: "sweep", deg };
  if (points.length < 3) return null;
  const candidates = [
    ringFromMiddle(points, { flat: true }),
    ringFromMiddle(points, { flat: true, inward: true }),
    ringFromMiddle(points),
  ];
  return candidates.find(fits) ?? null;
};
