import { describe, expect, it } from "vitest";
import { motorSpread, resolveObjectHeight } from "./object-height";

const stroke = (minAngle: number, maxAngle: number) =>
  ({ motionParams: { h: { minAngle, maxAngle } } }) as unknown as Pick<Parameters<typeof resolveObjectHeight>[0], "motionParams">;
const lift = (modelRunDirection: 1 | 2, range: Partial<ReturnType<typeof stroke>> = stroke(0, 1000)) =>
  ({ controlType: "dualTiltFourPointSwing", modelRunDirection, ...range }) as const;

describe("监控卡片的高低尺", () => {
  it("已耦合按行程算当前高度：运行方向 1 是放绳长度，越大越低", () => {
    expect(resolveObjectHeight(lift(1), 250, null)).toEqual({ kind: "whole", level: 0.75 });
    expect(resolveObjectHeight(lift(2), 250, null)).toEqual({ kind: "whole", level: 0.25 });
    expect(resolveObjectHeight(lift(2), undefined, null)).toEqual({ kind: "whole", level: null });
  });

  it("未耦合给每台电机各自的高度，超出行程的停在两头", () => {
    expect(resolveObjectHeight(lift(2), 500, [0, 400, 1200, -50])).toEqual({ kind: "split", levels: [0, 0.4, 1, 0] });
    expect(resolveObjectHeight(lift(1), undefined, [])).toEqual({ kind: "split", levels: [] });
  });

  it("行程没设上限或没填时：已耦合只剩颜色，未耦合的电机之间互相比，一样高的落在正中", () => {
    for (const range of [stroke(0, 4294967295), stroke(500, 500), {}]) {
      expect(resolveObjectHeight(lift(2, range), 800, null)).toEqual({ kind: "none", uncoupled: false });
      const compared = resolveObjectHeight(lift(2, range), undefined, [100, 200, 300]);
      expect(compared).toEqual({ kind: "split", levels: [1 / 6, 0.5, 5 / 6] });
      expect(resolveObjectHeight(lift(2, range), undefined, [80, 80])).toEqual({ kind: "split", levels: [0.5, 0.5] });
      expect(resolveObjectHeight(lift(2, range), undefined, [])).toEqual({ kind: "split", levels: [] });
    }
  });

  it("转台没有高低，只分整条和断开", () => {
    const turntable = { controlType: "singlePointRotation", modelRunDirection: 1, ...stroke(0, 360) } as const;
    expect(resolveObjectHeight(turntable, 90, null)).toEqual({ kind: "none", uncoupled: false });
    expect(resolveObjectHeight(turntable, undefined, [90])).toEqual({ kind: "none", uncoupled: true });
  });

  it("高低差要有两台以上的读数", () => {
    expect(motorSpread([120, 80, 95])).toBe(40);
    expect(motorSpread([120])).toBeNull();
    expect(motorSpread([])).toBeNull();
  });
});
