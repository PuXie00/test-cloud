import { describe, expect, it } from "vitest";
import type { StagePoint } from "../stage-points";
import {
  HEAD_PX, heightRangeOf, MAP_WIDTH, profileHeightAt, profileOf, sideLayout, topLayout, TOUCH_HEAD_PX,
} from "./stage-map-layout";

/** 6 列 4 排 */
const grid: StagePoint[] = Array.from({ length: 24 }, (_, i) => ({ id: i + 1, u: (i % 6) * 1600, w: Math.floor(i / 6) * 1500 }));
const ring: StagePoint[] = Array.from({ length: 12 }, (_, i) => ({
  id: i + 1, u: Math.cos((i * Math.PI) / 6) * 4000, w: Math.sin((i * Math.PI) / 6) * 4000,
}));

describe("小图顶视", () => {
  it("排得整齐的按格子画：左边的在左、后排在上，换过去再换回来不变", () => {
    const layout = topLayout(grid, HEAD_PX);
    const [backLeft, frontRight] = [layout.toMap(grid[0]!), layout.toMap(grid[23]!)];
    expect(backLeft.x).toBeLessThan(frontRight.x);
    expect(backLeft.y).toBeLessThan(frontRight.y);
    for (const point of grid) {
      const back = layout.toStage(layout.toMap(point));
      expect([Math.round(back.u), Math.round(back.w)]).toEqual([point.u, point.w]);
    }
    expect([layout.headLeft, layout.headTop]).toEqual([HEAD_PX, HEAD_PX]);
  });

  it("高度平时不变，排数多才长高；触屏的行列头加宽", () => {
    const rows = (count: number) => Array.from({ length: count * 3 }, (_, i) => ({ id: i, u: (i % 3) * 1000, w: Math.floor(i / 3) * 1000 }));
    expect([rows(1), rows(4), rows(5), rows(8), rows(20)].map((points) => topLayout(points, HEAD_PX).height)).toEqual([150, 150, 150, 207, 264]);
    expect(topLayout(grid, TOUCH_HEAD_PX)).toMatchObject({ height: 178, headLeft: 26 });
  });

  it("只有一排时没有行头；围成一圈的按真实位置画，点不叠在一起", () => {
    expect(topLayout(grid.slice(0, 6), HEAD_PX)).toMatchObject({ headLeft: 0, headTop: HEAD_PX });
    const layout = topLayout(ring, HEAD_PX);
    expect(layout.grid.regular).toBe(false);
    const places = ring.map(layout.toMap);
    const gaps = places.flatMap((a, i) => places.slice(i + 1).map((b) => Math.hypot(a.x - b.x, a.y - b.y)));
    expect(Math.min(...gaps)).toBeGreaterThan(layout.dot * 2);
    expect(places.every(({ x, y }) => x > 0 && x < MAP_WIDTH && y > 0 && y < layout.height)).toBe(true);
  });
});

describe("小图前视", () => {
  it("高的在上，拖多少像素对应多少毫米", () => {
    const layout = sideLayout([0, 8000], { min: 2000, max: 6000 }, 150);
    expect(layout.toY(5000)).toBeLessThan(layout.toY(3000));
    expect((layout.toY(3000) - layout.toY(5000)) * layout.mmPerPx).toBeCloseTo(2000);
    expect(heightRangeOf([3000, 3000])).toEqual({ min: 2600, max: 3400 });
  });

  it("同一列的取平均，连成一条线", () => {
    const profile = profileOf([{ share: 1, height: 100 }, { share: 0, height: 200 }, { share: 0, height: 400 }, { share: 0.5, height: 500 }]);
    expect(profile).toEqual([{ share: 0, height: 300 }, { share: 0.5, height: 500 }, { share: 1, height: 100 }]);
    expect([0, 0.25, 0.5, 0.75, 1].map((share) => profileHeightAt(profile, share))).toEqual([300, 400, 500, 300, 100]);
    expect(profileHeightAt([{ share: 0.5, height: 7 }], 0)).toBe(7);
  });
});
