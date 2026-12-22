import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { jogRefusalReason, modelJogClearance } from "./jog-clearance";
import { forgetJogCoast, noteJogReleased } from "./jog-start-throttle";

let now = 100_000;
const lift = (modelStatus: number | null, id = 5) => ({ id, name: `升降台-0${id}`, modelStatus });

beforeEach(() => {
  now += 60_000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
});
afterEach(() => {
  forgetJogCoast("model", [5, 6]);
  vi.restoreAllMocks();
});

describe("按键板点动前的检查", () => {
  it("都静止时放行，没有原因可说", () => {
    expect(modelJogClearance([lift(16), lift(16, 6)], 0)).toEqual({ state: "ready" });
    expect(jogRefusalReason([lift(16)], 0)).toBeUndefined();
  });

  it("同一根轴刚松开还在减速：按住等停稳，停稳后放行", () => {
    noteJogReleased("model", 0, [5]);
    now += 1000;
    // 17 运动、19 正在停都可能出现在减速段
    for (const status of [17, 19]) {
      expect(modelJogClearance([lift(status)], 0)).toEqual({ state: "wait", notice: "虚轴 1 正在减速，停稳后接着动" });
    }
    expect(modelJogClearance([lift(16)], 0)).toEqual({ state: "ready" });
    expect(jogRefusalReason([lift(17)], 0)).toBe("虚轴 1 正在减速，停稳后再操作");
  });

  it("刚松开时报的静止可能是上一帧的，等过一帧遥测再放行", () => {
    noteJogReleased("model", 1, [5]);
    now += 100;
    expect(modelJogClearance([lift(16)], 1)).toMatchObject({ state: "wait" });
    // 换一根轴也一样，不用松开重按
    expect(modelJogClearance([lift(16)], 0)).toEqual({ state: "wait", notice: "虚轴 2 正在减速，停稳后接着动" });
    now += 500;
    expect(modelJogClearance([lift(16)], 1)).toEqual({ state: "ready" });
  });

  it("别的轴在减速：说出是哪根轴，停稳后再操作", () => {
    noteJogReleased("model", 0, [5]);
    now += 1000;
    expect(modelJogClearance([lift(17)], 1)).toEqual({ state: "blocked", notice: "虚轴 1 正在减速，停稳后再操作" });
  });

  it("不是本次点动引起的运动不能接着动：节目、别处的指令，或过了很久才动的", () => {
    const moving = { state: "blocked", notice: "升降台-05 正在运动，停稳后再操作" };
    expect(modelJogClearance([lift(17)], 0)).toEqual(moving);
    noteJogReleased("model", 0, [5]);
    now += 11_000;
    expect(modelJogClearance([lift(17)], 0)).toEqual(moving);
    noteJogReleased("model", 0, [5]);
    // 本台下发回原或 GO 之后，运动就不再是点动的减速
    forgetJogCoast("model", [5]);
    expect(modelJogClearance([lift(17)], 0)).toEqual(moving);
    noteJogReleased("motor", 0, [5]);
    expect(modelJogClearance([lift(17)], 0)).toEqual(moving);
  });

  it.each([
    [2, "升降台-05 未耦合，先耦合再点动"],
    [3, "升降台-05 耦合中，完成后再操作"],
    [18, "升降台-05 正在执行不可打断的动作，结束后再操作"],
    [19, "升降台-05 正在停止，停稳后再操作"],
    [51, "升降台-05 限位开关·上限，处理后再点动"],
    [171, "升降台-05 报警（超行程），先复位"],
    [255, "升降台-05 未使能，先使能再点动"],
    [null, "升降台-05 没有状态数据，暂不能点动"],
  ])("状态 %s 说明原因和怎么办", (status, notice) => {
    expect(modelJogClearance([lift(16, 6), lift(status)], 0)).toEqual({ state: "blocked", notice });
  });

  it("减速中出现报警不再等，直接说明", () => {
    noteJogReleased("model", 0, [5]);
    expect(modelJogClearance([lift(161)], 0)).toMatchObject({ state: "blocked", notice: "升降台-05 报警（实轴errorstop），先复位" });
  });
});
