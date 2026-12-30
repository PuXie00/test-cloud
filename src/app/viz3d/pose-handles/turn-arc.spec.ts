import { describe, expect, it } from "vitest";
import { clockwiseSign } from "@/app/project/rotary-travel";
import type { Pt } from "./pose-handle-math";
import { testObject, TOP_VIEW } from "./pose-handle-test-utils";
import { layoutTurnArc, type TurnArc } from "./turn-arc";

const { projector } = TOP_VIEW();
const table = (runDirection: 1 | 2) => testObject("continuousRotation", { runDirection });
const arc = (travel: number, more: Partial<TurnArc> = {}): TurnArc =>
  ({ objectId: "co-1", kind: "yaw", values: { v1: 0 }, travel, ...more });

/** 屏幕上绕中心转过的角度。测试相机的右手方向和场景相反，画面是镜像的 */
const sweep = (points: Pt[], center: Pt): number => {
  let total = 0;
  for (let index = 1; index < points.length; index += 1) {
    const [a, b] = [points[index - 1]!, points[index]!].map((p) => Math.atan2(p.y - center.y, p.x - center.x));
    let step = b! - a!;
    step -= Math.round(step / (2 * Math.PI)) * 2 * Math.PI;
    total += step;
  }
  return (total * 180) / Math.PI;
};
const centerOf = (config: ReturnType<typeof table>) => projector.project(config.position)!;

describe("转动弧线", () => {
  it("画过的角度就是要转的角度，箭头留在尖上", () => {
    const config = table(1);
    const layout = layoutTurnArc(arc(270), config, null, projector)!;
    expect(Math.abs(sweep(layout.strokes[0]!, centerOf(config)))).toBeGreaterThan(255);
    expect(Math.abs(sweep([...layout.strokes[0]!, layout.head![0]!], centerOf(config)))).toBeCloseTo(270, 0);
  });

  it("多圈往外绕开，圈数太多时只画 4 圈，朝向不变", () => {
    const config = table(1);
    const radii = (travel: number) => {
      const points = layoutTurnArc(arc(travel), config, null, projector)!.strokes[0]!;
      const center = centerOf(config);
      return [points[0]!, points.at(-1)!].map((point) => Math.hypot(point.x - center.x, point.y - center.y));
    };
    const [start, end] = radii(810);
    expect(end!).toBeGreaterThan(start! * 1.1);
    const many = layoutTurnArc(arc(3690), config, null, projector)!;
    expect(Math.abs(sweep([...many.strokes[0]!, many.head![0]!], centerOf(config)))).toBeCloseTo(1170, 0);
  });

  it("数值换成顺、逆时针和 3D 里真正转的方向一致", () => {
    const direction = (config: ReturnType<typeof table>, kind: "yaw" | "heading", values = { v1: 0, v2: 0, v3: 0 }) =>
      Math.sign(sweep(layoutTurnArc(arc(90, { kind, values }), config, null, projector)!.strokes[0]!, centerOf(config)));
    const reference = direction(table(1), "yaw");
    expect(reference).not.toBe(0);
    const swing = (runDirection: 1 | 2) => testObject("multiPointSwing", { runDirection, maxHeight: 3000 });
    const cases = [
      [direction(table(1), "yaw"), clockwiseSign("continuousRotation", 1)],
      [direction(table(2), "yaw"), clockwiseSign("continuousRotation", 2)],
      [direction(swing(1), "heading", { v1: 1000, v2: 0, v3: 0 }), clockwiseSign("multiPointSwing", 1)],
      [direction(swing(2), "heading", { v1: 1000, v2: 0, v3: 0 }), clockwiseSign("multiPointSwing", 2)],
    ];
    for (const [screen, sign] of cases) expect(screen).toBe(reference * sign!);
  });

  it("不转就不画", () => {
    expect(layoutTurnArc(arc(0), table(1), null, projector)).toBeNull();
  });
});
