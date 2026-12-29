import { stageGrid, type StageGrid, type StagePoint } from "../stage-points";

/** 小图的画布宽度；高度固定，换组时下面的按钮不跟着跳 */
export const MAP_WIDTH = 280;
const MIN_HEIGHT = 150;
const MAX_HEIGHT = 264;
/** 排数多时长高，每排至少这么高 */
const MIN_ROW_HEIGHT = 24;
const MAX_ROW_HEIGHT = 40;
/** 行头、列头多宽；触屏加宽到手指按得准 */
export const HEAD_PX = 15;
export const TOUCH_HEAD_PX = 26;

const MAX_DOT = 11;
const MIN_DOT = 4;
const FREE_MARGIN = 18;
const SIDE_MARGIN = 22;
const EDGE_MARGIN = 8;

type Place = { x: number; y: number };

/** 分段对应：marks 上的位置换成 places 上的，两头照最近一段延长；只有一个时都落在它上面 */
const alongMarks = (value: number, marks: readonly number[], places: readonly number[]): number => {
  if (marks.length === 1) return places[0]!;
  const above = marks.findIndex((mark) => value < mark);
  const i = above === -1 ? marks.length - 1 : Math.max(1, above);
  const share = (value - marks[i - 1]!) / (marks[i]! - marks[i - 1]!);
  return places[i - 1]! + share * (places[i]! - places[i - 1]!);
};

const average = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

type TopLayout = {
  grid: StageGrid;
  height: number;
  /** 行头占的宽、列头占的高；只有一排（列）或不成行列时没有 */
  headLeft: number;
  headTop: number;
  columnWidth: number;
  rowHeight: number;
  /** 第一排从哪开始 */
  rowsTop: number;
  /** 点的半径 */
  dot: number;
  toMap: (point: Pick<StagePoint, "u" | "w">) => Place;
  toStage: (place: Place) => Pick<StagePoint, "u" | "w">;
};

/** 顶视：排得整齐的按格子画，好点；围成一圈这类按真实位置画 */
export const topLayout = (points: readonly StagePoint[], headPx: number): TopLayout => {
  const grid = stageGrid(points);
  const { columns, rows, regular } = grid;
  const height = Math.min(
    MAX_HEIGHT,
    Math.max(headPx > HEAD_PX ? MIN_HEIGHT + 28 : MIN_HEIGHT, regular ? rows.length * MIN_ROW_HEIGHT + headPx : 0),
  );
  const headLeft = regular && rows.length > 1 ? headPx : 0;
  const headTop = regular && columns.length > 1 ? headPx : 0;
  const columnWidth = (MAP_WIDTH - headLeft) / columns.length;
  const rowHeight = Math.min(MAX_ROW_HEIGHT, (height - headTop) / rows.length);
  const rowsTop = headTop + (height - headTop - rowHeight * rows.length) / 2;

  if (regular) {
    const byId = new Map(points.map((point) => [point.id, point]));
    const columnU = columns.map((ids) => average(ids.map((id) => byId.get(id)!.u)));
    const rowW = rows.map((ids) => average(ids.map((id) => byId.get(id)!.w)));
    const columnX = columns.map((_, column) => headLeft + columnWidth * (column + 0.5));
    const rowY = rows.map((_, row) => rowsTop + rowHeight * (row + 0.5));
    return {
      grid, height, headLeft, headTop, columnWidth, rowHeight, rowsTop,
      dot: Math.min(MAX_DOT, columnWidth * 0.36, rowHeight * 0.36),
      toMap: ({ u, w }) => ({ x: alongMarks(u, columnU, columnX), y: alongMarks(w, rowW, rowY) }),
      toStage: ({ x, y }) => ({ u: alongMarks(x, columnX, columnU), w: alongMarks(y, rowY, rowW) }),
    };
  }

  const us = points.map((point) => point.u);
  const ws = points.map((point) => point.w);
  const [minU, maxU, minW, maxW] = [Math.min(...us), Math.max(...us), Math.min(...ws), Math.max(...ws)];
  const scale = Math.min(
    (MAP_WIDTH - FREE_MARGIN * 2) / Math.max(1, maxU - minU),
    (height - FREE_MARGIN * 2) / Math.max(1, maxW - minW),
  );
  const [middleU, middleW] = [(minU + maxU) / 2, (minW + maxW) / 2];
  // 按离得最近的两台定大小，不叠在一起
  const nearest = Math.min(
    ...points.flatMap((a, i) => points.slice(i + 1).map((b) => Math.hypot(a.u - b.u, a.w - b.w) * scale)).filter((gap) => gap > 0.5),
  );
  return {
    grid, height, headLeft, headTop, columnWidth, rowHeight, rowsTop,
    dot: Math.min(MAX_DOT, Math.max(MIN_DOT, nearest * 0.47)),
    toMap: ({ u, w }) => ({ x: MAP_WIDTH / 2 + (u - middleU) * scale, y: height / 2 + (w - middleW) * scale }),
    toStage: ({ x, y }) => ({ u: (x - MAP_WIDTH / 2) / scale + middleU, w: (y - height / 2) / scale + middleW }),
  };
};

export type HeightRange = { min: number; max: number };

/** 前视、侧视上下各留一截，往上往下都有地方拉 */
export const heightRangeOf = (heights: readonly number[]): HeightRange => {
  const [low, high] = [Math.min(...heights), Math.max(...heights)];
  const margin = Math.max(400, (high - low) * 0.3);
  return { min: low - margin, max: high + margin };
};

type SideLayout = {
  toX: (position: number) => number;
  toY: (height: number) => number;
  /** 拖这么多像素是高低差多少毫米 */
  mmPerPx: number;
};

/** 前视、侧视：横着是左右（前后），竖着是离台多高 */
export const sideLayout = (positions: readonly number[], range: HeightRange, height: number): SideLayout => {
  const low = Math.min(...positions);
  const size = Math.max(1, Math.max(...positions) - low);
  const mmPerPx = (range.max - range.min) / (height - EDGE_MARGIN * 2);
  return {
    toX: (position) => SIDE_MARGIN + ((position - low) / size) * (MAP_WIDTH - SIDE_MARGIN * 2),
    toY: (value) => height - EDGE_MARGIN - (value - range.min) / mmPerPx,
    mmPerPx,
  };
};

type ProfilePoint = { share: number; height: number };

/** 选中的那几台沿左右（前后）的平均高低：share 相近的取平均，从小到大 */
export const profileOf = (items: readonly ProfilePoint[]): ProfilePoint[] => {
  const byShare = new Map<number, number[]>();
  for (const { share, height } of items) {
    const key = Math.round(share * 50) / 50;
    byShare.set(key, [...(byShare.get(key) ?? []), height]);
  }
  return [...byShare].sort(([a], [b]) => a - b).map(([share, heights]) => ({ share, height: average(heights) }));
};

export const profileHeightAt = (profile: readonly ProfilePoint[], share: number): number => {
  if (profile.length === 0) return 0;
  const shares = profile.map((point) => point.share);
  const clamped = Math.min(shares.at(-1)!, Math.max(shares[0]!, share));
  return alongMarks(clamped, shares, profile.map((point) => point.height));
};
