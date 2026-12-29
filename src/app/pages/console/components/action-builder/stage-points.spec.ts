import { describe, expect, it } from "vitest";
import {
  alternatePicks, batchCount, detectOrder, mirrorPartners, orderShares, ringFromMiddle, stageGrid, stagePointOf, stageShares, stageSides,
  sweepDirection, type StageOrder, type StagePoint,
} from "./stage-points";

/** 6 列 4 排，1 号在左后，按排数；列距 1600、排距 1500 */
const grid: StagePoint[] = Array.from({ length: 24 }, (_, i) => ({ id: i + 1, u: (i % 6) * 1600, w: Math.floor(i / 6) * 1500 }));
const line: StagePoint[] = Array.from({ length: 5 }, (_, i) => ({ id: i + 1, u: i * 1900, w: 30 }));
const ring: StagePoint[] = Array.from({ length: 12 }, (_, i) => ({
  id: i + 1, u: 4000 * Math.cos((i * Math.PI) / 6), w: 4000 * Math.sin((i * Math.PI) / 6),
}));
const rows = (values: ReadonlyMap<number, number>) =>
  Array.from({ length: 4 }, (_, r) => Array.from({ length: 6 }, (_, c) => Number(values.get(r * 6 + c + 1)!.toFixed(2))));

describe("行列", () => {
  it("场景 −X 在右，台口（+Z）在下，和 3D 顶视图一致", () => {
    expect(stagePointOf(7, { x: -4000, z: 2300 })).toEqual({ id: 7, u: 4000, w: 2300 });
  });

  it("横平竖直的排成行列，差一点也归在一行", () => {
    const shaken = grid.map((point) => ({ ...point, u: point.u + (point.id % 3) * 60 - 60, w: point.w - (point.id % 2) * 80 }));
    const { columns, rows: lines, cellOf, regular } = stageGrid(shaken);
    expect([columns.length, lines.length, regular]).toEqual([6, 4, true]);
    expect([...columns[1]!].sort((a, b) => a - b)).toEqual([2, 8, 14, 20]);
    expect(cellOf.get(24)).toEqual([5, 3]);
  });

  it("一条线也算；围成一圈不算", () => {
    expect(stageGrid(line)).toMatchObject({ regular: true, rows: [[1, 2, 3, 4, 5]] });
    expect(stageGrid(ring).regular).toBe(false);
  });
});

describe("对称和隔一个", () => {
  it("左右、前后对着的那台；对面空着的没有，正中的对着自己", () => {
    const across = mirrorPartners(grid, "u");
    expect([across.get(1), across.get(8), across.get(24)]).toEqual([6, 11, 19]);
    expect(mirrorPartners(grid, "w").get(1)).toBe(19);
    expect(mirrorPartners(line, "u").get(3)).toBe(3);
    expect(mirrorPartners([...grid.slice(0, 5), ...grid.slice(6)], "u").has(1)).toBe(false);
  });

  it("在中线哪边、沿一个方向归到 0–1", () => {
    expect([1, 3, 5].map((id) => stageSides(line, "u").get(id))).toEqual([-1, 0, 1]);
    expect([1, 7, 24].map((id) => stageShares(grid, "w").get(id))).toEqual([0, 1 / 3, 1]);
    expect(stageShares(line, "w").get(1)).toBe(0.5);
  });

  it("一条线先单数后双数；成片的隔列、隔排、棋盘格", () => {
    expect(alternatePicks(line)).toEqual([[1, 3, 5], [2, 4]]);
    const [columns, lines, board] = alternatePicks(grid);
    expect(columns!.slice(0, 6)).toEqual([1, 3, 5, 7, 9, 11]);
    expect(lines).toEqual([1, 2, 3, 4, 5, 6, 13, 14, 15, 16, 17, 18]);
    expect(board!.slice(0, 6)).toEqual([1, 3, 5, 8, 10, 12]);
  });
});

describe("谁先谁后", () => {
  it.each<[string, StageOrder, number[]]>([
    ["从左往右", { kind: "sweep", deg: 0 }, [0, 0.2, 0.4, 0.6, 0.8, 1]],
    ["从右往左", { kind: "sweep", deg: 180 }, [1, 0.8, 0.6, 0.4, 0.2, 0]],
    ["中间往两边", ringFromMiddle(grid, { flat: true }), [1, 0.5, 0, 0, 0.5, 1]],
    ["两边往中间", ringFromMiddle(grid, { flat: true, inward: true }), [0, 0.5, 1, 1, 0.5, 0]],
  ])("%s：同一列一起", (_name, order, first) => {
    const shares = orderShares(grid, order);
    expect(rows(shares)).toEqual([first, first, first, first]);
    expect(batchCount(shares)).toBe(new Set(first).size);
  });

  it("从前往后：前排（下面）先", () => {
    expect(rows(orderShares(grid, { kind: "sweep", deg: 270 })).map((row) => row[0])).toEqual([1, 0.67, 0.33, 0]);
  });

  it("从角上那台往外散，越远越晚；围成一圈时两边一起走", () => {
    const shares = orderShares(grid, { kind: "ring", u: 0, w: 4500 });
    expect(shares.get(19)).toBe(0);
    expect(shares.get(6)).toBe(1);
    const around = orderShares(ring, { kind: "ring", u: 4000, w: 0 });
    expect(around.get(2)).toBeCloseTo(around.get(12)!);
    expect(around.get(7)).toBe(1);
  });

  it("斜着扫时同一条斜线上的算一批", () => {
    expect(batchCount(orderShares(grid, { kind: "sweep", deg: 45 }))).toBe(9);
  });

  it("打乱：种子一样结果一样，每台各占一格", () => {
    const shares = orderShares(grid, { kind: "random", seed: 7 });
    expect(shares).toEqual(orderShares(grid, { kind: "random", seed: 7 }));
    expect(shares).not.toEqual(orderShares(grid, { kind: "random", seed: 8 }));
    expect(batchCount(shares)).toBe(24);
  });
});

describe("认出现在是朝哪边扫的", () => {
  const timed = (points: readonly StagePoint[], order: StageOrder, spanMs = 1500) =>
    new Map([...orderShares(points, order)].map(([id, share]) => [id, 16000 + Math.round((share * spanMs) / 100) * 100]));

  it.each([0, 45, 90, -90, 180, -135])("%i°", (deg) => {
    const found = sweepDirection(grid, timed(grid, { kind: "sweep", deg }))!;
    expect(Math.abs((((found - deg) % 360) + 540) % 360 - 180)).toBeLessThanOrEqual(4);
  });

  it("一条线只有两个方向", () => {
    expect(sweepDirection(line, timed(line, { kind: "sweep", deg: 0 }))).toBe(0);
    expect(Math.abs(sweepDirection(line, timed(line, { kind: "sweep", deg: 180 }))!)).toBe(180);
  });

  it("从中间散开、打乱、一起到都不是朝一个方向", () => {
    expect(sweepDirection(grid, timed(grid, ringFromMiddle(grid)))).toBeNull();
    expect(sweepDirection(grid, timed(grid, { kind: "random", seed: 3 }))).toBeNull();
    expect(sweepDirection(grid, new Map(grid.map((point) => [point.id, 16000])))).toBeNull();
  });
});

describe("认出现在的先后", () => {
  const timed = (order: StageOrder, spanMs = 1500) =>
    new Map([...orderShares(grid, order)].map(([id, share]) => [id, 16000 + Math.round((share * spanMs) / 100) * 100]));

  it("扫过去、中间往两边、两边往中间、往外散都认得", () => {
    for (const order of [
      { kind: "sweep", deg: 0 } as const, { kind: "sweep", deg: -90 } as const,
      ringFromMiddle(grid, { flat: true }), ringFromMiddle(grid, { flat: true, inward: true }), ringFromMiddle(grid),
    ]) {
      expect(detectOrder(grid, timed(order), null)).toEqual(order);
    }
  });

  it("打乱的靠记着的认；排过以后又改了时刻就不算", () => {
    const random: StageOrder = { kind: "random", seed: 7 };
    expect(detectOrder(grid, timed(random), random)).toEqual(random);
    expect(detectOrder(grid, timed(random), null)).toBeNull();
    expect(detectOrder(grid, timed({ kind: "sweep", deg: 90 }), random)).toEqual({ kind: "sweep", deg: 90 });
  });

  it("一起到的没有先后", () => {
    expect(detectOrder(grid, new Map(grid.map((point) => [point.id, 16000])), { kind: "sweep", deg: 0 })).toBeNull();
  });
});
