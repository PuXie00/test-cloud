import { describe, expect, it } from "vitest";
import { isRotaryAxis, rotaryDistance, rotaryTravel, shortestTurn, splitTravel, wrapTurn } from "./rotary-travel";

describe("rotary travel", () => {
  it.each([
    [30, 90, { direction: 1 }, 60],
    [30, 90, { direction: -1 }, -300],
    [30, 90, { direction: 1, turns: 2 }, 780],
    [30, 90, { direction: -1, turns: 2 }, -1020],
    [350, 10, undefined, 20],
    [10, 350, undefined, -20],
    [0, 270, undefined, -90],
    [10, 350, { direction: 0, turns: 1 }, -380],
    [0, 0, { direction: 1, turns: 1 }, 360],
    [0, 0, undefined, 0],
  ] as const)("%s → %s %o 转 %s°", (from, to, approach, travel) => {
    expect(rotaryTravel(from, to, approach)).toBe(travel);
  });

  it("正好半圈往数值增大的一边，浮点尾数不影响", () => {
    expect(shortestTurn(0, 180)).toBe(180);
    expect(shortestTurn(180, 0)).toBe(180);
    expect(shortestTurn(10.1, 190.1)).toBe(180);
    expect(shortestTurn(0.3, 180.3)).toBe(180);
  });

  it("起点差一点时，转整圈仍是一圈，不会多转", () => {
    expect(rotaryTravel(90.05, 90, { direction: 1, turns: 1 })).toBeCloseTo(359.95, 6);
    expect(rotaryTravel(89.95, 90, { direction: 1, turns: 1 })).toBeCloseTo(360.05, 6);
    expect(rotaryTravel(89.95, 90, { direction: -1, turns: 1 })).toBeCloseTo(-359.95, 6);
    expect(rotaryTravel(90.05, 90, { direction: 1 })).toBeCloseTo(-0.05, 6);
  });

  it("起点可以是累计角度", () => {
    expect(rotaryTravel(810, 90)).toBe(0);
    expect(rotaryTravel(-10, 20, { direction: 1, turns: 1 })).toBe(390);
  });

  it("换成 0–360 的同一朝向", () => {
    expect([360, 720, -90, 810, -0, 359.9999999].map(wrapTurn)).toEqual([0, 0, 270, 90, 0, 0]);
    expect(rotaryDistance(359.6, 0)).toBeCloseTo(0.4, 6);
    expect(rotaryDistance(370, 10)).toBe(0);
  });

  it("只有无极旋转的 v1 和多点摆的 v3 是转动轴", () => {
    expect(isRotaryAxis("continuousRotation", "v1")).toBe(true);
    expect(isRotaryAxis("multiPointSwing", "v3")).toBe(true);
    expect(isRotaryAxis("multiPointSwing", "v1")).toBe(false);
    expect(isRotaryAxis("singlePointRotation", "v1")).toBe(false);
    expect(isRotaryAxis("dualTiltFourPointSwing", "v3")).toBe(false);
  });

  it("总转角拆开再合上不变", () => {
    for (const from of [0, 30, 359.9]) {
      for (const travel of [0, 0.5, -0.5, 90, -90, 179.9, 180, -180, 270, -300, 359, 359.5, -359.5, 360, 540, 780, -1020, 1079.7]) {
        const { target, approach } = splitTravel(from, travel);
        expect(rotaryTravel(from, target, approach)).toBeCloseTo(travel, 5);
      }
    }
    expect(splitTravel(30, 780)).toEqual({ target: 90, approach: { direction: 1, turns: 2 } });
    expect(splitTravel(30, -40)).toEqual({ target: 350, approach: { direction: 0 } });
    expect(splitTravel(30, 270)).toEqual({ target: 300, approach: { direction: 1 } });
  });
});
