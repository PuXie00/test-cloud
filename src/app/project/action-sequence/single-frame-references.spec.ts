import { describe, expect, it } from "vitest";
import { MOTION_DEFAULTS } from "../configuration-rules";
import { sequenceValidationContextFromSetup } from "../project-motion-readiness";
import { compilePlcAction } from "./compile-plc-action";
import { evaluateResolvedSequence } from "./evaluate-sequence";
import { evaluateStartGate } from "./initial-pose-gate";
import { multiPointFixture, singlePointFixture } from "./nearest-start.fixture";
import { resolveActionSequence } from "./resolve-sequence";
import { rotaryAxesOfSetup, withRotaryApproaches } from "./rotary-approach";
import { buildSequenceRefBlock } from "./sequence-ref";
import { evaluateSequenceSpeedRange } from "./sequence-speed-range";
import { expandStaggeredRefs, hasStaggeredRefs } from "./single-frame-references";
import type { ActionSequenceConfig, KeyframePose, PoseBlock, TimelineBlock } from "./types";

const objects = [
  singlePointFixture(), { ...singlePointFixture(), id: 2, name: "后景" }, multiPointFixture(),
  { ...singlePointFixture(), id: 5, name: "转台", controlType: 4 as const, motionParams: { h: { ...MOTION_DEFAULTS.rotation } } },
];
const validation = sequenceValidationContextFromSetup({ setup: { controlledObjects: objects, motors: [] } } as never);
const live = new Map<number, KeyframePose>([[1, { v1: 0 }], [2, { v1: 500 }], [4, { v1: 1000, v2: 0, v3: 0 }]]);
const pose = (id: string, objectId: number, atMs: number, v1: number): PoseBlock =>
  ({ id, objectId, atMs, kind: "pose", pose: { v1 } });
const sequence = (blocks: TimelineBlock[], id = 1): ActionSequenceConfig =>
  ({ id, name: `动作${id}`, trajectoryMode: false, blocks, segments: [] });
const child = sequence([pose("a", 1, 0, 3000), pose("b", 2, 100_000, 2000)], 2);
const ref = (atMs: number, source = child, id = "r") => buildSequenceRefBlock(source, { id, atMs });
const rotaryAxes = rotaryAxesOfSetup({ controlledObjects: objects });
const expand = (source: ActionSequenceConfig, livePoses = live) =>
  expandStaggeredRefs({ sequence: withRotaryApproaches(source, rotaryAxes), objects, motors: [], livePoses });
const ready = (source: ActionSequenceConfig, livePoses = live) => {
  const result = expand(source, livePoses);
  if (result.status === "error") throw new Error(result.message);
  return result.sequence;
};

describe("父动作的错峰单帧引用", () => {
  it("不处理直接单帧、同刻造型及普通多帧引用", () => {
    const ordinary = sequence([ref(0, sequence([pose("a", 1, 0, 0), pose("b", 1, 1000, 100)]))]);
    const shape = sequence([ref(0, sequence([pose("a", 1, 0, 0), pose("b", 2, 0, 100)]))]);
    for (const input of [ordinary, shape, child]) {
      expect(hasStaggeredRefs(input)).toBe(false);
      expect(ready(input)).toBe(input);
    }
  });

  it.each([false, true])("父时间 30 s 引用，首用从实位保持到 30 / 130 s（父强制 %s）", (forced) => {
    const source = { ...sequence([ref(30_000, { ...child, trajectoryMode: !forced })]), trajectoryMode: forced };
    const snapshot = structuredClone(source);
    const actual = ready(source);
    expect(source).toEqual(snapshot);
    expect(hasStaggeredRefs(actual)).toBe(false);
    expect(actual.blocks.find(block => block.id === "r")).toMatchObject({ kind: "sequence-ref", durationMs: 132_000 });
    const compiled = compilePlcAction(actual, validation);
    expect(compiled.totalDuration).toBe(162_000);
    for (const [id, start, from, to] of [[1, 30_000, 0, 3000], [2, 130_000, 500, 2000]]) {
      const frames = compiled.models.find(model => model.deviceId === id)!.timeBlockList;
      expect(frames[0]).toMatchObject({ time: 0, virtualAxis: [{ pos: from, vel: 0 }] });
      expect(frames.flatMap((row, i) => row.virtualAxis[0]!.vel > 0 ? [[frames[i - 1]!.time, row.virtualAxis[0]!.pos]] : []))
        .toEqual([[start, to]]);
      const rows = compiled.timelines.find(timeline => timeline.modelId === id)!.segments;
      expect(rows[0]).toMatchObject({ startTime: 0, position: from, b: 0, c: 0 });
      expect(rows.find(row => row.c !== 0)?.startTime).toBe(start);
    }
  });

  it("未展开的错峰引用不能直接编译下发", () => {
    expect(() => compilePlcAction(sequence([ref(30_000)]), validation)).toThrow("尚未按起点展开");
  });

  it.each([false, true])("先到的模型保持到整段结束，父动作后续位姿不能提前牵引（强制 %s）", forced => {
    const actual = ready({ ...sequence([ref(30_000), pose("after", 1, 200_000, 2000)]), trajectoryMode: forced });
    const path = resolveActionSequence(actual);
    expect(evaluateResolvedSequence(path, 140_000).get(1)?.v1).toBe(3000);
    expect(evaluateResolvedSequence(path, 162_000).get(1)?.v1).toBe(3000);
    expect(evaluateResolvedSequence(path, 190_000).get(1)?.v1).toBeLessThan(3000);
    expect(compilePlcAction(actual, validation).totalDuration).toBe(200_000);
  });

  it.each([10_000, 30_000])("使用父动作前位姿 %i ms，引用之前保持静止，同刻不重复", (atMs) => {
    const before = pose("before", 2, atMs, 1000);
    const parent = sequence([ref(30_000), before, pose("next", 2, 180_000, 2500)]);
    const actual = ready(parent, new Map([[1, { v1: 0 }]]));
    const resolved = resolveActionSequence(actual);
    expect(evaluateResolvedSequence(resolved, 129_999).get(2)?.v1).toBe(1000);
    expect(evaluateResolvedSequence(resolved, 152_000).get(2)?.v1).toBe(2000);
    expect(resolved.posesByObject.get(2)?.filter(point => point.atMs === 30_000)).toHaveLength(1);
    expect(compilePlcAction(actual, validation).totalDuration).toBe(180_000);
  });

  it.each([false, true])("父动作仍可从保持区间就近接入和计算调速范围（强制 %s）", forced => {
    const actual = ready({ ...sequence([ref(30_000)]), trajectoryMode: forced });
    // 92 s 第一台已到位，130 s 第二台才出发。停止于 105 s 时按普通多帧的公共段查找。
    const input = {
      objects, motors: [], telemetryByObjectId: new Map([
        [1, { h: 3000, p: 0, y: 0 }], [2, { h: 500, p: 0, y: 0 }],
      ]),
    };
    const gate = evaluateStartGate({
      ...input, sequence: actual, nearest: true, reverse: false, referenceFrameMs: 105_000,
    });
    expect(gate).toMatchObject({
      status: "at-start", midCurve: true,
      plan: { nearest: true, direction: 1, targetFrameMs: 92_000, transitionSec: 0 },
    });
    const range = evaluateSequenceSpeedRange({ ...input, resolved: resolveActionSequence(actual), forced });
    expect(range.maxPercent).toBeGreaterThan(100);
  });

  it("父动作反向编译时把 Move 放在原出发帧，保持段没有额外运动", () => {
    const actual = ready(sequence([ref(30_000)]));
    const compiled = compilePlcAction(actual, validation, true);
    expect(compiled.models.map(model => model.timeBlockList.map(row =>
      [row.time, row.virtualAxis[0]!.pos, row.virtualAxis[0]!.vel]))).toEqual([
      [[0, 0, 0], [30_000, 0, 50], [92_000, 3000, 0], [162_000, 3000, 0]],
      [[0, 500, 0], [30_000, 500, 0], [130_000, 500, 50], [162_000, 2000, 0]],
    ]);
  });

  it("嵌套引用累计父时刻并继承外层最后设定值，更新每层运行时长度", () => {
    const outer = sequence([ref(20_000, sequence([ref(10_000)], 3), "outer"), pose("p", 2, 0, 1000)]);
    expect(hasStaggeredRefs(outer)).toBe(true);
    const actual = ready(outer);
    expect(actual.blocks.find(block => block.id === "outer")).toMatchObject({ durationMs: 132_000 });
    const compiled = compilePlcAction(actual, validation);
    expect(compiled.totalDuration).toBe(152_000);
    expect(compiled.models[1]!.timeBlockList.at(-2)).toMatchObject({ time: 130_000, virtualAxis: [{ pos: 1000 }] });
  });

  it("外层父位姿与嵌套错峰引用恰好同刻时，只保留一个出发起点", () => {
    const parent = sequence([pose("p", 2, 0, 1000), ref(0, sequence([ref(0)], 3), "outer")]);
    const frames = compilePlcAction(ready(parent), validation).models[1]!.timeBlockList;
    expect(frames.map(row => [row.time, row.virtualAxis[0]!.pos]))
      .toEqual([[0, 1000], [100_000, 1000], [122_000, 2000]]);
  });

  it("只拆解选中引用时，沿用未选引用末位姿，保留原引用及其同刻父位姿", () => {
    const before = pose("before", 1, 0, 1000);
    const untouched = ref(0, child, "keep");
    const selected = ref(200_000, sequence([ref(0)], 3), "selected");
    const parent = sequence([before, untouched, selected]);
    const snapshot = structuredClone(parent);
    const result = expandStaggeredRefs({
      sequence: parent, objects, motors: [], livePoses: new Map(),
    }, new Set(["selected"]));
    expect(parent).toEqual(snapshot);
    expect(result.status).toBe("ready");
    if (result.status !== "ready") return;
    expect(result.sequence.blocks).toContainEqual(before);
    expect(result.sequence.blocks).toContainEqual(untouched);
    const changed = result.sequence.blocks.find(block => block.id === selected.id);
    expect(changed).toMatchObject({ kind: "sequence-ref", durationMs: 100_000 });
    if (changed?.kind === "sequence-ref") expect(hasStaggeredRefs(changed.content)).toBe(false);
  });

  it("同模型的后一位姿早于实际到位，拦截并指出模型；其它模型可并行", () => {
    expect(expand(sequence([ref(30_000), pose("late", 2, 150_000, 100)]))).toMatchObject({
      status: "error", message: expect.stringContaining("后景"),
    });
    expect(expand(sequence([ref(30_000), pose("parallel", 4, 150_000, 100)]))).toMatchObject({ status: "ready" });
  });

  it("缺少首用实位不能把目标或零填成起点", () => {
    expect(expand(sequence([ref(0)]), new Map([[1, { v1: 0 }]]))).toMatchObject({
      status: "error", message: expect.stringContaining("后景"),
    });
  });

  const turn = (angle: number) => ref(30_000, sequence([
    pose("a", 1, 0, 3000), pose("turn", 5, 100_000, angle),
  ], 2));

  it.each([false, true])("转台 350°→10° 走短弧 20°，正反向保留各段目标（强制 %s）", forced => {
    const parent = { ...sequence([turn(10), pose("after", 5, 200_000, 240)]), trajectoryMode: forced };
    const actual = ready(parent, new Map(live).set(5, { v1: 350 }));
    const path = resolveActionSequence(actual);
    const arrive = path.posesByObject.get(5)!.find(point => point.pose.v1 === 370)!.atMs;
    // 30°/s、15°/s²，20° 到不了匀速，约 2.3 s
    expect(arrive - 130_000).toBeLessThan(3000);
    expect(evaluateResolvedSequence(path, 130_000).get(5)?.v1).toBe(350);
    expect(evaluateResolvedSequence(path, (130_000 + arrive) / 2).get(5)?.v1).toBeCloseTo(0);
    expect(evaluateResolvedSequence(path, arrive).get(5)?.v1).toBe(10);
    const moves = (reverse: boolean) => compilePlcAction(actual, validation, reverse).models
      .find(model => model.deviceId === 5)!.timeBlockList
      .filter(frame => frame.virtualAxis[0]!.vel > 0)
      .map(frame => [frame.time, frame.virtualAxis[0]!.pos]);
    expect(moves(false)).toEqual([[arrive, 10], [200_000, 240]]);
    expect(moves(true)).toEqual([[130_000, 350], [arrive, 10]]);
  });

  it.each([1, -1] as const)("0°→0° 写了多转一圈就转整圈（方向 %i），没写就不动", (direction) => {
    const once = turn(0);
    once.content.blocks = once.content.blocks.map(block =>
      block.kind === "pose" && block.objectId === 5 ? { ...block, approach: { v1: { direction, turns: 1 } } } : block);
    const path = resolveActionSequence(ready(sequence([pose("start", 5, 0, 0), once])));
    expect(path.totalMs).toBe(144_000);
    expect(evaluateResolvedSequence(path, 130_000).get(5)?.v1).toBe(0);
    expect(evaluateResolvedSequence(path, 137_000).get(5)?.v1).toBeCloseTo(180);
    expect(evaluateResolvedSequence(path, 144_000).get(5)?.v1).toBe(0);
    expect(path.posesByObject.get(5)!.at(-1)!.pose.v1).toBe(direction > 0 ? 360 : 0);
    expect(resolveActionSequence(ready(sequence([pose("start", 5, 0, 0), turn(0)]))).totalMs).toBe(130_000);
  });

  it("多点摆偏转轴 19°→−19° 按原角度走 38°", () => {
    const swing = sequence([
      pose("a", 1, 0, 3000), { ...pose("swing", 4, 100_000, 0), pose: { v3: -19 } },
    ], 2);
    const measured = new Map(live).set(4, { v1: 1000, v2: 0, v3: 19 });
    const path = resolveActionSequence(ready(sequence([ref(0, swing)]), measured));
    // 默认 2°/s、0.7°/s²，38° 用时向上取到 21.9 s。
    expect(path.totalMs).toBe(121_900);
    expect(evaluateResolvedSequence(path, 110_950).get(4)?.v3).toBeCloseTo(0);
  });

  it.each([[360, 0], [725, 5]])("首次引用用实位 %i° 起步，换成 0–360° 的同一朝向", (value, start) => {
    const measured = new Map(live).set(5, { v1: value });
    const path = resolveActionSequence(ready(sequence([turn(10)]), measured));
    expect(evaluateResolvedSequence(path, 130_000).get(5)?.v1).toBe(start);
  });

  it("写成 370° 的位姿按 10° 算，不会变成多转一圈", () => {
    const path = resolveActionSequence(ready(sequence([turn(370)]), new Map(live).set(5, { v1: 350 })));
    expect(path.posesByObject.get(5)!.map(point => point.pose.v1)).toEqual([350, 350, 350, 370]);
  });

  it("前一条造型引用和错峰引用同刻拼接，沿用前一条的实位，保留子动作的速度", () => {
    const shape = sequence([pose("p", 1, 0, 1000), pose("q", 2, 0, 1000)], 3);
    const faster = { ...child, transitionDefaultsByObject: { 1: { speed: 100, acceleration: 50 } } };
    const actual = ready(sequence([ref(0, shape, "shape"), ref(0, faster)]));
    const [first, second] = compilePlcAction(actual, validation).models;
    expect(first!.timeBlockList.map(point => [point.time, point.virtualAxis[0]!.pos, point.virtualAxis[0]!.vel]))
      .toEqual([[0, 1000, 0], [22_000, 3000, 100], [122_000, 3000, 0]]);
    expect(second!.timeBlockList.map(point => [point.time, point.virtualAxis[0]!.pos, point.virtualAxis[0]!.vel]))
      .toEqual([[0, 1000, 0], [100_000, 1000, 0], [122_000, 2000, 50]]);
  });

  it("同刻引用接续时，晚出发模型已经在位也保留等待，展开结果仍然是普通多帧", () => {
    const shape = sequence([pose("p", 1, 0, 1000), pose("q", 2, 0, 2000)], 3);
    const actual = ready(sequence([ref(0, shape, "shape"), ref(0)]));
    expect(hasStaggeredRefs(actual)).toBe(false);
    const compiled = compilePlcAction(actual, validation);
    expect(compiled.totalDuration).toBe(100_000);
    expect(compiled.models[1]!.timeBlockList.every(row => row.virtualAxis[0]!.vel === 0)).toBe(true);
  });

  it("父动作旧区间映射到新的首末端点，入口不提前走，出口保留编排的加减速", () => {
    const parent = sequence([pose("before", 2, 0, 1000), ref(30_000), pose("after", 2, 180_000, 2500)]);
    const settings = { profiles: {
      v1: { kind: "trapezoid", params: { accelMs: 1100, decelMs: 700 } },
      v2: { kind: "idle" }, v3: { kind: "idle" },
    } } as const;
    parent.segments = [
      { fromRef: "before", toRef: "r~b", settings },
      { fromRef: "r~b", toRef: "after", settings },
    ];
    const actual = ready(parent);
    const rows = compilePlcAction(actual, validation).models[1]!.timeBlockList;
    expect(rows.filter(row => row.time <= 130_000).every(row => row.virtualAxis[0]!.vel === 0)).toBe(true);
    expect(resolveActionSequence(actual).segments.find(segment => segment.toRef === "after")!.settings.profiles.v1)
      .toEqual(settings.profiles.v1);
  });

  it("已在位的错峰引用保留等待，不会为容差内的差值产生运动", () => {
    const actual = ready(sequence([ref(30_000)]), new Map([[1, { v1: 3000 }], [2, { v1: 1999.5 }]]));
    const compiled = compilePlcAction(actual, validation);
    expect(compiled.totalDuration).toBe(130_000);
    expect(compiled.models.every(model => model.timeBlockList.every(row => row.virtualAxis[0]!.vel === 0))).toBe(true);
  });

  it("逐轴取前面最后设定的值，其余读实位，不能借用后面的目标", () => {
    const multi = sequence([pose("a", 1, 0, 0),
      { ...pose("swing", 4, 100_000, 1800), pose: { v1: 1800, v2: 4, v3: 3 } }], 2);
    const parent = sequence([pose("p", 4, 0, 1200), { ...pose("q", 4, 2000, 0), pose: { v2: 2 } }, ref(5000, multi)]);
    const actual = ready(parent, new Map([[1, { v1: 0 }], [4, { v1: 999, v2: 0, v3: 1 }]]));
    expect(evaluateResolvedSequence(resolveActionSequence(actual), 104_999).get(4)).toEqual({ v1: 1200, v2: 2, v3: 1 });
  });

  it("前一引用只设高度，共用的起点仍保留另一轴的实位", () => {
    const shape = sequence([pose("lift", 4, 0, 1000)], 3);
    const swing = sequence([pose("later", 1, 100_000, 100),
      { ...pose("swing", 4, 0, 1000), pose: { v2: 4 } }], 2);
    const parent = sequence([ref(0, shape, "shape"), ref(0, swing)]);
    const snapshot = structuredClone(parent);
    const actual = ready(parent);
    expect(parent).toEqual(snapshot);
    expect(evaluateResolvedSequence(resolveActionSequence(actual), 0).get(4)?.v2).toBe(0);
    expect(compilePlcAction(actual, validation).models[1]!.timeBlockList[1]!.virtualAxis[1]!.vel).toBeGreaterThan(0);
  });

  it("相邻引用的旧等待端点映射到新起点", () => {
    const shape = sequence([pose("p", 2, 0, 1000)], 3);
    const parent = sequence([ref(0, shape, "shape"), ref(30_000)]);
    const idle = { kind: "idle" } as const;
    parent.segments.push({
      fromRef: "shape~p", toRef: "r~hold-start:2", settings: { profiles: { v1: idle, v2: idle, v3: idle } },
    });
    const actual = ready(parent);
    expect(compilePlcAction(actual, validation).totalDuration).toBe(152_000);
  });
});
