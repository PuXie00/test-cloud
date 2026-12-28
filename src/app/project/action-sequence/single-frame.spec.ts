import { describe, expect, it } from "vitest";
import { toReadyPrepareItem, toActionSyncPrepareHead, toActionSyncPrepareParams } from "@shared/csocket/action-sync-prepare";
import { toSyncMoveStartPlan } from "@shared/csocket/sync-move-start-plan";
import { MOTION_DEFAULTS } from "../configuration-rules";
import type { ControlledObjectConfig } from "../project-document-types";
import { sequenceValidationContextFromSetup } from "../project-motion-readiness";
import { maxVadFor } from "./algorithm-models";
import { compilePlcAction } from "./compile-plc-action";
import { evaluateResolvedSequence } from "./evaluate-sequence";
import { planStartTransition } from "./initial-pose-gate";
import { multiPointFixture, singlePointFixture } from "./nearest-start.fixture";
import { toActionDataSaveItems } from "./plc-action-payload";
import { resolveActionSequence } from "./resolve-sequence";
import { planSingleFrame, singleFrameContext, withMoveRates, type SingleFrameRun } from "./single-frame";
import { departsSeparately, isSingleFrame } from "./single-frame-shape";
import type { ActionSequenceConfig, KeyframePose, PoseBlock, TimelineBlock } from "./types";
import { validateActionSequence } from "./validate-sequence";

const second = (): ControlledObjectConfig => ({ ...singlePointFixture(), id: 2, name: "单点2" });
const turntable = (): ControlledObjectConfig => ({
  ...singlePointFixture(), id: 5, name: "转台", controlType: 4,
  motionParams: { h: { ...MOTION_DEFAULTS.rotation } },
});
const objects = [singlePointFixture(), second(), multiPointFixture(), turntable()];
const validation = sequenceValidationContextFromSetup({ setup: { controlledObjects: objects, motors: [] } } as never);

const target = (id: string, objectId: number, atMs: number, pose: KeyframePose, more: Partial<PoseBlock> = {}): PoseBlock =>
  ({ id, kind: "pose", objectId, atMs, pose, ...more });
const sequenceOf = (blocks: TimelineBlock[], trajectoryMode = false): ActionSequenceConfig =>
  ({ id: 7, name: "景片就位", trajectoryMode, blocks, segments: [] });
const example = (trajectoryMode = false) => sequenceOf([
  target("a", 1, 0, { v1: 3000 }),
  target("b", 2, 100_000, { v1: 2000 }),
], trajectoryMode);

const plan = (sequence: ActionSequenceConfig, live: Record<number, KeyframePose>, scene = objects) =>
  planSingleFrame({
    sequence, objects: scene, motors: [],
    livePoses: new Map(Object.entries(live).map(([id, pose]) => [Number(id), pose])),
    validation: scene === objects ? validation
      : sequenceValidationContextFromSetup({ setup: { controlledObjects: scene, motors: [] } } as never),
  });
const ready = (...args: Parameters<typeof plan>): SingleFrameRun => {
  const result = plan(...args);
  if (result.status !== "ready") throw new Error(JSON.stringify(result));
  return result.run;
};
const compile = (run: SingleFrameRun) =>
  compilePlcAction(run.sequence, { ...singleFrameContext(validation, run.moveTargets), moveTargetByObjectId: run.moveTargets });
const heightAt = (run: SingleFrameRun, id: number, ms: number) =>
  evaluateResolvedSequence(resolveActionSequence(run.sequence), ms).get(id)!.v1;

describe("出发表", () => {
  it("模型 1 在 0 s 走，模型 2 等到 100 s 才走", () => {
    const run = ready(example(), { 1: { v1: 0 }, 2: { v1: 500 } });
    expect(run.departures).toMatchObject([
      { objectId: 1, departMs: 0, arriveMs: 62_000, from: { v1: 0 }, to: { v1: 3000 }, inPlace: false },
      { objectId: 2, departMs: 100_000, arriveMs: 132_000, from: { v1: 500 }, to: { v1: 2000 }, inPlace: false },
    ]);
    expect(run.totalMs).toBe(132_000);
    expect(heightAt(run, 2, 99_900)).toBe(500);
    expect(heightAt(run, 2, 110_000)).toBeCloseTo(950, 6);
  });

  it("停在 40 s 后重新准备：模型 1 接着走剩下的，模型 2 仍等 100 s", () => {
    const run = ready(example(), { 1: { v1: 1950 }, 2: { v1: 500 } });
    expect(run.departures.map(({ departMs, arriveMs }) => [departMs, arriveMs])).toEqual([[0, 23_000], [100_000, 132_000]]);
  });

  it("用目标上填的速度，超过设备上限按上限", () => {
    const at = (speed: number, acceleration: number) => ready(sequenceOf([
      target("a", 1, 0, { v1: 3000 }, { moveRates: { v1: { speed, acceleration } } }),
    ]), { 1: { v1: 0 } });
    expect(at(100, 50).totalMs).toBe(32_000);
    const [maxSpeed, maxAcceleration] = maxVadFor(singlePointFixture(), [], "v1");
    const frame = compile(at(9999, 9999)).models[0]!.timeBlockList.at(-1)!.virtualAxis[0]!;
    expect(frame.vel).toBeGreaterThan(maxSpeed * 0.9);
    expect(frame.vel).toBeLessThanOrEqual(maxSpeed);
    expect(frame.accVel).toBeLessThanOrEqual(maxAcceleration);
  });

  it("一台有几根轴时同时出发、同时到位", () => {
    const run = ready(sequenceOf([target("a", 4, 2000, { v1: 1800, v2: 6, v3: -10 })]), { 4: { v1: 1000, v2: 0, v3: 0 } });
    const [row] = run.departures;
    expect(row!.departMs).toBe(2000);
    expect(row!.to).toEqual({ v1: 1800, v2: 6, v3: -10 });
    expect(new Set(run.sequence.blocks.map((block) => (block as PoseBlock).atMs))).toEqual(new Set([0, 2000, row!.arriveMs]));
  });

  it("到位复核保留所有指定轴的原目标，包括无需移动的轴和转台的周期", () => {
    const run = ready(sequenceOf([
      target("a", 4, 0, { v1: 1800, v2: 6, v3: -10 }), target("b", 5, 1000, { v1: 10 }),
    ]), { 4: { v1: 1000, v2: 6.05, v3: -10 }, 5: { v1: 350 } });
    expect(run.departures[0]?.to).toEqual({ v1: 1800, v2: 6, v3: -10 });
    expect(run.departures[1]).toMatchObject({ to: { v1: 10 }, periods: [360, 0, 0], controlType: 4 });
  });

  it("静态预设整组同一时刻出发，预设不管的轴不动", () => {
    const run = ready(sequenceOf([{
      id: "p", kind: "static-preset", presetId: "static-flat", atMs: 5000, orderedObjectIds: [1, 4], params: { v1: 1500 },
    }]), { 1: { v1: 0 }, 4: { v1: 1000, v2: 3, v3: 20 } });
    expect(run.departures.map(({ objectId, departMs, to }) => [objectId, departMs, to])).toEqual([
      [1, 5000, { v1: 1500 }], [4, 5000, { v1: 1500 }],
    ]);
  });

  it("1 mm / 0.1° 以内算已在位，不下发；不为它多等", () => {
    const run = ready(example(), { 1: { v1: 0 }, 2: { v1: 1999.4 } });
    expect(run.departures[1]).toMatchObject({ objectId: 2, inPlace: true, to: { v1: 2000 } });
    expect(run.totalMs).toBe(62_000);
    const frames = compile(run).models.find((model) => model.deviceId === 2)!.timeBlockList;
    expect(frames.every((frame) => frame.virtualAxis.every((axis) => axis.vel === 0))).toBe(true);
    expect(plan(example(), { 1: { v1: 3000 }, 2: { v1: 2000 } })).toMatchObject({ status: "in-place" });
    // 转台差 0.8° 是看得出来的，不能按 1 mm 的容差放过
    expect(ready(sequenceOf([target("a", 5, 0, { v1: 90 })]), { 5: { v1: 89.2 } }).departures[0]!.inPlace).toBe(false);
  });
});

describe("下发", () => {
  it("非强制：模型 2 的 Move 写在 100 s 之后的那一帧，C++ 到 100 s 才下发", () => {
    const { models } = compile(ready(example(), { 1: { v1: 0 }, 2: { v1: 500 } }));
    const rows = models.map((model) => model.timeBlockList.map((frame) => [frame.time, frame.virtualAxis[0]!.pos, frame.virtualAxis[0]!.vel]));
    expect(rows).toEqual([
      [[0, 0, 0], [62_000, 3000, 50]],
      [[0, 500, 0], [100_000, 500, 0], [132_000, 2000, 50]],
    ]);
  });

  it("强制：曲线从实机位置开始，模型 2 保持到 100 s；1006 不带准备运动", () => {
    const run = ready(example(true), { 1: { v1: 0 }, 2: { v1: 512.3 } });
    const compiled = compile(run);
    const rows = compiled.timelines.find((timeline) => timeline.modelId === 2)!.segments;
    expect(rows[0]).toMatchObject({ startTime: 0, position: 512.3, b: 0, c: 0 });
    expect(rows[1]!.startTime).toBe(100_000);
    expect(rows[1]!.c).toBeGreaterThan(0);
    expect(rows.at(-1)).toMatchObject({ startTime: run.totalMs, position: 2000, b: 0, c: 0 });

    const [saved] = toActionDataSaveItems(compiled, 7, true, 1);
    const prepare = toReadyPrepareItem({ ...saved!, startPlan: run.startPlan, deviceId: [1, 2], loopCount: 1, speedScale: 1 });
    expect(toActionSyncPrepareHead(prepare)).toEqual({
      actionId: 7, runDirection: 1, speedScale: 100, loopCount: 1, selectedCurveTimeMs: 0, deviceCount: 2, prepareTimeMs: 0,
    });
    expect(toActionSyncPrepareParams(prepare).every((device) => device.velocityH === 0 && device.accelerationH === 0)).toBe(true);
  });

  it.each([false, true])("和就近算法的结论一致：已在起点、接入帧 0、准备 0 ms（强制 %s）", (forced) => {
    const live = { 1: { v1: 0 }, 2: { v1: 500 }, 4: { v1: 1000, v2: 1.5, v3: 20 } };
    const run = ready(sequenceOf([
      ...example().blocks,
      target("c", 4, 3000, { v1: 1800, v2: 6 }),
    ], forced), live);
    const algorithm = planStartTransition({
      sequence: run.sequence, resolved: resolveActionSequence(run.sequence), objects, motors: [], nearest: false, reverse: false,
      telemetryByObjectId: new Map(Object.entries(live).map(([id, pose]) =>
        [Number(id), { h: pose.v1, p: "v2" in pose ? pose.v2 : 0, y: "v3" in pose ? pose.v3 : 0 }])),
    });
    expect(algorithm.startMode).toBe("at-start");
    expect(toSyncMoveStartPlan(run.startPlan)).toEqual(toSyncMoveStartPlan(algorithm));
    expect(run.startPlan).toMatchObject({
      forced, startMode: "at-start", targetFrameMs: 0, prepareTimeMs: algorithm.prepareTimeMs, loopCount: algorithm.loopCount,
    });
  });
});

describe("准备不了的情况", () => {
  const message = (...args: Parameters<typeof plan>) => {
    const result = plan(...args);
    return result.status === "error" ? result.message : result.status;
  };

  it("缺实时位置时不准备，不按 0 处理", () => {
    expect(message(example(), { 1: { v1: 0 } })).toBe("「单点2」没有实时位置，无法准备");
    expect(message(sequenceOf([target("a", 4, 0, { v1: 1800 })]), { 4: { v1: 1000, v2: 0 } })).toBe("「多点」没有实时位置，无法准备");
  });

  it("目标或当前位置超出行程", () => {
    expect(message(sequenceOf([target("a", 1, 0, { v1: 9000 })]), { 1: { v1: 0 } })).toBe("「单点」目标 9000 mm 超出行程");
    expect(message(sequenceOf([target("a", 1, 0, { v1: 500 })]), { 1: { v1: -30 } })).toBe("「单点」当前位置 -30 mm 超出行程");
  });

  it("停在 0 位读数差一点仍能准备，强制时让 PLC 先补上这点差", () => {
    const blocks = [target("a", 1, 0, { v1: 500 })];
    expect(ready(sequenceOf(blocks), { 1: { v1: -0.3 } }).departures[0]!.from).toEqual({ v1: 0 });
    const { startPlan } = ready(sequenceOf(blocks, true), { 1: { v1: -0.3 } });
    expect(startPlan.members[0]!.axes).toMatchObject([{ axis: "v1", from: -0.3, to: 0, velocity: 50 }]);
    expect(startPlan.prepareTimeMs).toBeGreaterThan(0);
  });

  it("不是单帧的不按单帧算", () => {
    expect(message(sequenceOf([target("a", 1, 0, { v1: 1 }), target("b", 1, 5000, { v1: 2 })]), { 1: { v1: 0 } })).toBe("不是单帧动作");
  });

  it("角度保护按没设定的轴的实际倾角算，停在行程端点的读数误差不拦", () => {
    const swing = { ...multiPointFixture(), safetyRadius: 2000 };
    const lift = sequenceOf([target("a", 4, 0, { v1: 100 })]);
    expect(message(lift, { 4: { v1: 0, v2: 0.05, v3: 0 } }, [swing])).toBe("ready");
    expect(message(lift, { 4: { v1: 1000, v2: 10, v3: 0 } }, [swing])).toContain("「多点」当前高度");
  });
});

describe("转台走短弧", () => {
  const turn = (v1: number, forced = false) => sequenceOf([target("a", 5, 0, { v1 })], forced);

  it.each([[350, 10, 370], [10, 350, -10]])("%i°→%i° 两种模式的曲线都连续到 %i°，Move 保留原目标", (from, to, end) => {
    const runs = [false, true].map(forced => ready(turn(to, forced), { 5: { v1: from } }));
    for (const run of runs) {
      expect(run.departures[0]).toMatchObject({ from: { v1: from }, to: { v1: to }, periods: [360, 0, 0] });
      expect(run.totalMs).toBe(2400);
      expect(run.startPlan.prepareTimeMs).toBe(0);
      expect(heightAt(run, 5, 1200)).toBeCloseTo((from + end) / 2);
      expect(heightAt(run, 5, 2400)).toBeCloseTo(end);
      const compiled = compile(run);
      expect(compiled.models[0]!.timeBlockList.at(-1)!.virtualAxis[0]!.pos).toBe(to);
      const rows = compiled.timelines[0]!.segments;
      expect(rows[0]).toMatchObject({ startTime: 0, position: from });
      expect(rows.at(-1)).toMatchObject({ startTime: 2400, position: end, a: end, b: 0, c: 0 });
      for (let i = 1; i < rows.length; i++) {
        const prev = rows[i - 1]!;
        const t = (rows[i]!.startTime - prev.startTime) / 100;
        expect(prev.a + prev.b * t + prev.c * t * t).toBeCloseTo(rows[i]!.position, 6);
      }
    }
    expect(compile(runs[0]!)).toEqual(compile(runs[1]!));
  });

  it("读数带圈数时按同一姿态处理", () => {
    expect(ready(turn(10), { 5: { v1: 725 } }).departures[0]).toMatchObject({ from: { v1: 5 }, to: { v1: 10 } });
  });

  it.each([false, true])("不跨端点、等价位置、半圈方向及越界目标（强制 %s）", forced => {
    const live = { 5: { v1: 350 } };
    expect(heightAt(ready(turn(300, forced), live), 5, 100_000)).toBe(300);
    expect(plan(turn(0, forced), { 5: { v1: 359.95 } })).toMatchObject({ status: "in-place" });
    expect(heightAt(ready(turn(170, forced), live), 5, 100_000)).toBe(530);
    for (const invalid of [-10, 370]) {
      expect(plan(turn(invalid, forced), live)).toMatchObject({ status: "error", message: expect.stringContaining("超出行程") });
    }
  });

  it.each([false, true])("普通旋转轴和非整圈偏转不借用无极轴的周期（强制 %s）", forced => {
    const bounded: ControlledObjectConfig = { ...turntable(), controlType: 10 };
    const run = ready(turn(10, forced), { 5: { v1: 350 } }, [bounded]);
    expect(run.moveTargets.size).toBe(0);
    expect(heightAt(run, 5, run.totalMs / 2)).toBeCloseTo(180);
    const swing = ready(sequenceOf([target("yaw", 4, 0, { v3: -19 })], forced), { 4: { v1: 1000, v2: 0, v3: 19 } });
    expect(swing.departures[0]!.periods[2]).toBe(0);
    expect(evaluateResolvedSequence(resolveActionSequence(swing.sequence), swing.totalMs / 2).get(4)?.v3).toBeCloseTo(0);
  });

  it.each([false, true])("多点摆偏转按短弧，100 s 之前保持，另两轴不随偏转折返（强制 %s）", forced => {
    const swing = multiPointFixture();
    const scene = [{ ...swing, motionParams: { ...swing.motionParams, y: { ...MOTION_DEFAULTS.yawY } } }];
    const run = ready(sequenceOf([target("b", 4, 100_000, { v1: 1100, v2: 2, v3: 10 })], forced),
      { 4: { v1: 1000, v2: 0, v3: 350 } }, scene);
    expect(run.departures[0]).toMatchObject({
      departMs: 100_000, periods: [0, 0, 360], to: { v1: 1100, v2: 2, v3: 10 },
    });
    const path = resolveActionSequence(run.sequence);
    expect(evaluateResolvedSequence(path, 100_000).get(4)).toEqual({ v1: 1000, v2: 0, v3: 350 });
    expect(evaluateResolvedSequence(path, run.totalMs).get(4)).toEqual({ v1: 1100, v2: 2, v3: 370 });
  });
});

describe("哪些序列是单帧", () => {
  const instruction: TimelineBlock = { id: "i", kind: "instruction", presetId: "set-enabled", objectId: 1, atMs: 0, instr: { enabled: true } };
  const flat: TimelineBlock = {
    id: "p", kind: "static-preset", presetId: "static-flat", atMs: 0, orderedObjectIds: [2, 4], params: { v1: 3000 },
  };

  it("每台只有起始帧就是单帧，不管各自在什么时刻；加了第二个位姿就是多帧", () => {
    expect(isSingleFrame(example())).toBe(true);
    expect(isSingleFrame(sequenceOf([target("a", 1, 0, { v1: 3000 }), flat]))).toBe(true);
    expect(isSingleFrame(sequenceOf([...example().blocks, target("c", 1, 5000, { v1: 1 })]))).toBe(false);
    expect(isSingleFrame(sequenceOf([...example().blocks, flat]))).toBe(false);
    expect(isSingleFrame(sequenceOf([...example().blocks, instruction]))).toBe(false);
    expect(isSingleFrame(sequenceOf([]))).toBe(false);
    expect(isSingleFrame(undefined)).toBe(false);
    // 展开后的动作不能再被当成单帧
    expect(isSingleFrame(ready(example(), { 1: { v1: 0 }, 2: { v1: 500 } }).sequence)).toBe(false);
  });

  it("各台先后出发才算分开走；预设参数有误也能判断，不抛错", () => {
    expect(departsSeparately(example())).toBe(true);
    expect(departsSeparately(sequenceOf([target("a", 1, 0, { v1: 1 }), flat]))).toBe(false);
    expect(departsSeparately(sequenceOf([...example().blocks, target("c", 1, 5000, { v1: 1 })]))).toBe(false);
    expect(departsSeparately(sequenceOf([target("a", 1, 500, { v1: 1 }), { ...flat, presetId: "not-a-preset" }]))).toBe(true);
  });

  it("原来设的默认过渡速度照用，位姿和预设都一样", () => {
    const rates = { speed: 100, acceleration: 50 };
    const sequence: ActionSequenceConfig = {
      ...sequenceOf([target("a", 1, 0, { v1: 3000 }), flat]), transitionDefaultsByObject: { 1: rates, 2: rates },
    };
    const run = ready(sequence, { 1: { v1: 0 }, 2: { v1: 0 }, 4: { v1: 0, v2: 0, v3: 0 } });
    expect(run.departures.map(({ objectId, arriveMs }) => [objectId, arriveMs])).toEqual([[1, 32_000], [2, 32_000], [4, 62_000]]);
  });

  it("改速度：只走虚轴 1 的就是默认过渡，加第二个位姿后还在；多轴的存在位姿上", () => {
    const rates = { speed: 100, acceleration: 50 };
    const lift = withMoveRates(example(), "a", { v1: rates });
    expect(lift.transitionDefaultsByObject).toEqual({ 1: rates });
    expect(lift.blocks[0]).not.toHaveProperty("moveRates");
    expect(ready(lift, { 1: { v1: 0 }, 2: { v1: 500 } }).departures[0]!.arriveMs).toBe(32_000);
    expect(withMoveRates(lift, "a", {})).not.toHaveProperty("transitionDefaultsByObject");

    const swing = sequenceOf([target("a", 4, 0, { v1: 1000, v2: 10, v3: 0 })]);
    // 原来的默认过渡只管虚轴 1，改过以后各轴一起存到位姿上，不留两份
    const both = withMoveRates({ ...swing, transitionDefaultsByObject: { 4: rates } }, "a", { v1: rates, v2: { speed: 2, acceleration: 1 } });
    expect(both).not.toHaveProperty("transitionDefaultsByObject");
    expect(both.blocks[0]).toMatchObject({ moveRates: { v1: rates, v2: { speed: 2, acceleration: 1 } } });
    expect(withMoveRates(both, "a", {}).blocks[0]).not.toHaveProperty("moveRates");
  });

  it("展开后的动作能通过原来的校验", () => {
    const run = ready(example(), { 1: { v1: 0 }, 2: { v1: 500 } });
    expect(validateActionSequence(run.sequence, validation).filter((issue) => issue.severity === "error")).toEqual([]);
  });
});
