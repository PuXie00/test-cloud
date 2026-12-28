import { describe, expect, it } from "vitest";
import { evaluateResolvedSequence } from "@/app/project/action-sequence/evaluate-sequence";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import { buildSequenceRefBlock, refreshSequenceRefs } from "@/app/project/action-sequence/sequence-ref";
import { expandStaggeredRefs } from "@/app/project/action-sequence/single-frame-references";
import { singlePointFixture } from "@/app/project/action-sequence/nearest-start.fixture";
import { composePairTransition, createPairTransitionDraft } from "./channel-transition-draft";
import type { ActionSequenceConfig, MotionSegmentConfig, PoseBlock, TimelineBlock } from "@/app/project/action-sequence/types";
import { explodeSequenceRefs, insertSequenceRef, retimeSegmentCurves } from "./sequence-ops";
import { lookupSequenceSelection, segmentSelection } from "./sequence-selection";
import type { ControlledObject } from "./timeline/timeline-data";

const pose = (id: string, objectId: number, atMs: number, v1: number): PoseBlock => ({
  id,
  kind: "pose",
  objectId,
  atMs,
  pose: { v1 },
});

const ramp = (fromRef: string, toRef: string): MotionSegmentConfig => ({
  fromRef,
  toRef,
  settings: {
    profiles: {
      v1: { kind: "trapezoid", params: { accelMs: 300, decelMs: 300 } },
      v2: { kind: "idle" },
      v3: { kind: "idle" },
    },
  },
});

const sequenceOf = (id: number, blocks: TimelineBlock[], segments: MotionSegmentConfig[] = []): ActionSequenceConfig => ({
  id,
  name: `序列 ${id}`,
  trajectoryMode: false,
  blocks,
  segments,
});

// 速度上限 1000、加速度上限 2000，默认加速度 1000（最快 = 950 速度、1900 加速度）
const objectOf = (id: number): ControlledObject => ({
  id,
  name: `升降-${id}`,
  currentPosition: 0,
  unit: "mm",
  axisLabel: "H",
  enabled: true,
  enabledAxes: ["v1"],
  maxSpeedByAxis: { v1: 1000 },
  minAccelTimeByAxis: { v1: 0.5 },
  defaultSpeedByAxis: { v1: 500 },
  defaultAccelByAxis: { v1: 1000 },
});

// 被引用：物体 1 一秒从 100 走到 300
const source = sequenceOf(2, [pose("s0", 1, 0, 100), pose("s1", 1, 1000, 300)], [ramp("s0", "s1")]);

describe("错峰引用", () => {
  const staggered = sequenceOf(3, [pose("a", 1, 0, 3000), pose("b", 2, 100_000, 2000)]);
  const objects = [1, 2].map(id => ({ ...singlePointFixture(), id }));
  const estimateRefs = (sequence: ActionSequenceConfig, selected?: ReadonlySet<string>) => {
    const estimate = expandStaggeredRefs({
      sequence, objects, motors: [], livePoses: new Map([[1, { v1: 0 }], [2, { v1: 500 }]]),
    }, selected);
    if (estimate.status === "error") throw new Error(estimate.message);
    return estimate.sequence;
  };

  it("同刻父位姿直接作为起点，插入时给最后一台留出行程，不写入临时运动", () => {
    const parent = sequenceOf(1, [pose("here", 1, 1000, 100), pose("later", 2, 11_000, 2100)]);
    const result = insertSequenceRef(parent, { source: staggered, atMs: 1000, objectOf }, { estimateRefs });
    if (!result.ok) throw new Error(result.reason);
    expect(result.transitionMs).toBe(0);
    expect(result.shiftedMs).toBe(132_000);
    expect(result.sequence.blocks).toMatchObject([
      { id: "here", atMs: 1000 },
      { id: "later", atMs: 143_000 },
      { kind: "sequence-ref", atMs: 1000, durationMs: 100_000, content: { blocks: staggered.blocks } },
    ]);
    const detached = explodeSequenceRefs(result.sequence, [result.blockId], { estimateRefs });
    if (!detached.ok) throw new Error(detached.reason);
    const resolved = resolveActionSequence(detached.sequence);
    expect(evaluateResolvedSequence(resolved, 1000).get(1)?.v1).toBe(100);
    expect(evaluateResolvedSequence(resolved, 101_000).get(2)?.v1).toBe(500);
    expect(evaluateResolvedSequence(resolved, 133_000).get(2)?.v1).toBe(2000);
  });

  it("只拆后一条时，前一条仍保留原引用、同刻父位姿和动态到位时间", () => {
    const start = pose("here", 1, 0, 100);
    const retained = buildSequenceRefBlock(staggered, { id: "first", atMs: 0 });
    const selected = buildSequenceRefBlock(staggered, { id: "second", atMs: 150_000 });
    const parent = sequenceOf(1, [start, retained, selected]);
    const detached = explodeSequenceRefs(parent, ["second"], { estimateRefs });
    if (!detached.ok) throw new Error(detached.reason);
    expect(detached.sequence.blocks).toContainEqual(start);
    expect(detached.sequence.blocks.filter(block => block.kind === "sequence-ref")).toEqual([retained]);
    const resolved = resolveActionSequence(estimateRefs(detached.sequence));
    expect(evaluateResolvedSequence(resolved, 0).get(1)?.v1).toBe(100);
    expect(evaluateResolvedSequence(resolved, 100_000).get(2)?.v1).toBe(500);
  });

  it("双选拼接到错峰单帧，不提前过渡到目标；从错峰单帧拼接则先等最后一台到位", () => {
    const shape = sequenceOf(2, [pose("p1", 1, 0, 100), pose("p2", 2, 0, 500)]);
    const into = createPairTransitionDraft(shape, staggered, objectOf);
    expect(into.intervals[0]).toMatchObject({ durationMs: 0, toSingleFrame: true });
    const first = composePairTransition(into, sequenceOf(4, []), objectOf, { estimateRefs });
    if (!first.ok) throw new Error(first.reason);
    expect(first.transitionMs).toBe(0);
    expect(first.sequence.blocks[1]).toMatchObject({ atMs: 0, durationMs: 100_000 });
    expect(evaluateResolvedSequence(resolveActionSequence(estimateRefs(first.sequence)), 100_000).get(2)?.v1).toBe(500);
    const out = createPairTransitionDraft(staggered, shape, objectOf);
    const second = composePairTransition(out, sequenceOf(5, []), objectOf, { estimateRefs });
    if (!second.ok) throw new Error(second.reason);
    expect(second.sequence.blocks).toHaveLength(2);
    expect(second.sequence.segments).toHaveLength(2);
    expect(second.sequence.blocks.find(block => block.id === second.blockId))
      .toMatchObject({ atMs: 132_000 + second.transitionMs });
    const resolved = resolveActionSequence(estimateRefs(second.sequence));
    expect(evaluateResolvedSequence(resolved, 132_000).get(2)?.v1).toBe(2000);
    expect(evaluateResolvedSequence(resolved, resolved.totalMs).get(2)?.v1).toBe(500);
  });
});

describe("explodeSequenceRefs", () => {
  it("turns a reference into ordinary blocks that move the same way", () => {
    const parent = sequenceOf(1, [pose("p0", 1, 0, 0), buildSequenceRefBlock(source, { id: "ref", atMs: 2000 })]);
    const result = explodeSequenceRefs(parent, ["ref"]);
    if (!result.ok) throw new Error(result.reason);
    expect(result.sequence.blocks.map((block) => [block.id, block.kind])).toEqual([
      ["p0", "pose"],
      ["ref~s0", "pose"],
      ["ref~s1", "pose"],
    ]);
    const before = resolveActionSequence(parent);
    const after = resolveActionSequence(result.sequence);
    expect(after.poses.every((point) => point.editable)).toBe(true);
    for (const atMs of [1000, 2300, 2700]) {
      expect(evaluateResolvedSequence(after, atMs).get(1)?.v1).toBeCloseTo(evaluateResolvedSequence(before, atMs).get(1)!.v1);
    }
  });
});

describe("insertSequenceRef", () => {
  it("adds a fastest transition and makes room after the playhead", () => {
    const parent = sequenceOf(1, [
      pose("a0", 1, 0, 0),
      pose("a2", 1, 2000, 500),
      pose("b3", 2, 3000, 0),
    ]);
    parent.markers = [{ id: "m", atMs: 2500, name: "灯" }];
    const result = insertSequenceRef(parent, { source, atMs: 2000, objectOf });
    if (!result.ok) throw new Error(result.reason);
    // 游标处在 500，引用从 100 开始：先按最快走过去
    expect(result.transitionMs).toBeGreaterThan(0);
    const ref = result.sequence.blocks.find((block) => block.id === result.blockId);
    expect(ref?.kind === "sequence-ref" ? ref.atMs : null).toBe(2000 + result.transitionMs);
    expect(result.shiftedMs).toBe(result.transitionMs + 1000);
    // 后面的块、标记往后让
    const later = result.sequence.blocks.find((block) => block.id === "b3") as PoseBlock;
    expect(later.atMs).toBe(3000 + result.shiftedMs);
    expect(result.sequence.markers?.[0]?.atMs).toBe(2500 + result.shiftedMs);
    // 游标处已有位姿，不另加；过渡那段用的是算好的曲线
    expect(result.sequence.blocks.filter((block) => block.kind === "pose" && block.objectId === 1)).toHaveLength(2);
    const transition = result.sequence.segments.find((config) => config.fromRef === "a2");
    expect(transition?.toRef).toBe(`${result.blockId}~s0`);
  });

  it("starts the transition at the playhead with a hold pose", () => {
    const parent = sequenceOf(1, [pose("a0", 1, 0, 500)]);
    const result = insertSequenceRef(parent, { source, atMs: 1500, objectOf });
    if (!result.ok) throw new Error(result.reason);
    const holds = result.sequence.blocks.filter((block) => block.kind === "pose" && block.atMs === 1500);
    expect(holds).toHaveLength(1);
    expect((holds[0] as PoseBlock).pose).toEqual({ v1: 500 });
    expect(result.shiftedMs).toBe(0);
  });

  it("needs no transition when the objects are already where the reference starts", () => {
    const parent = sequenceOf(1, [pose("a0", 1, 0, 100)]);
    const result = insertSequenceRef(parent, { source, atMs: 1000, objectOf });
    if (!result.ok) throw new Error(result.reason);
    expect(result.transitionMs).toBe(0);
    const ref = result.sequence.blocks.find((block) => block.id === result.blockId);
    expect(ref?.kind === "sequence-ref" ? ref.atMs : null).toBe(1000);
  });

  it("does not insert in the middle of another reference", () => {
    const parent = sequenceOf(1, [buildSequenceRefBlock(source, { id: "ref", atMs: 0 })]);
    expect(insertSequenceRef(parent, { source, atMs: 500, objectOf })).toMatchObject({
      ok: false,
      reason: "straddles-block",
      atMs: 0,
    });
  });
});

describe("相邻引用的运动区间", () => {
  // 模型 1 提前结束、延后启动，模型 2 走满两条序列。
  const a = sequenceOf(2, [pose("a0", 1, 0, 50), pose("a1", 1, 1000, 100), pose("a2", 2, 2000, 300)]);
  const b = sequenceOf(3, [pose("b0", 1, 500, 400), pose("b1", 1, 1500, 600), pose("b2", 2, 0, 200)]);
  const append = (sequence: ActionSequenceConfig, source: ActionSequenceConfig) => {
    const result = insertSequenceRef(sequence, { source, atMs: resolveActionSequence(sequence).totalMs, objectOf });
    if (!result.ok) throw new Error(result.reason);
    return result;
  };
  const pair = () => append(append(sequenceOf(1, []), a).sequence, b);

  it("老工程直接连接实际首末帧的区间保留原时刻和曲线，改时长仍能移动后一个引用", () => {
    const configured = ramp("left~a1", "right~b0");
    const sequence = sequenceOf(1, [
      buildSequenceRefBlock(a, { id: "left", atMs: 0 }),
      buildSequenceRefBlock(b, { id: "right", atMs: 4000 }),
    ], [configured]);
    const join = resolveActionSequence(sequence).segments.find((s) => s.configurable && s.objectId === 1);
    expect(join).toMatchObject({ ...configured, startMs: 1000, endMs: 4500 });
    const result = retimeSegmentCurves(sequence, [{
      ...configured, objectId: 1, axis: "v1", profile: configured.settings.profiles.v1, durationMs: 4000,
    }]);
    if (!result.ok) throw new Error(result.reason);
    expect(result.sequence.blocks[1]).toMatchObject({ atMs: 4500 });
    expect(resolveActionSequence(result.sequence).segments.find((s) => s.configurable && s.objectId === 1))
      .toMatchObject({ ...configured, startMs: 1000, endMs: 5000 });
  });

  it("只保存两个引用，在引用之间显示可选区间，等待不挤占过渡时间", () => {
    const { sequence, transitionMs } = pair();
    expect(sequence.blocks.map((block) => block.kind)).toEqual(["sequence-ref", "sequence-ref"]);
    const loaded = JSON.parse(JSON.stringify(sequence)) as ActionSequenceConfig;
    const resolved = resolveActionSequence(loaded);
    const joins = resolved.segments.filter((segment) => segment.configurable);
    expect(joins.map(({ objectId, startMs, durationMs }) => [objectId, startMs, durationMs]))
      .toEqual([[1, 2000, transitionMs], [2, 2000, transitionMs]]);
    expect(loaded.segments.map(({ fromRef, toRef }) => [fromRef, toRef]))
      .toEqual(joins.map(({ fromRef, toRef }) => [fromRef, toRef]));
    expect(evaluateResolvedSequence(resolved, 1800).get(1)?.v1).toBe(100);
    expect(evaluateResolvedSequence(resolved, 2200 + transitionMs).get(1)?.v1).toBe(400);
    const selected = lookupSequenceSelection(loaded, segmentSelection(resolved, joins[0]!), resolved);
    expect(selected).toMatchObject({ kind: "multi-block", segments: expect.arrayContaining([joins[0]]) });
    expect(resolveActionSequence({ ...loaded, segments: [] }).poses.map((p) => p.atMs))
      .toEqual(resolved.poses.map((p) => p.atMs));
  });

  it("改任一模型区间时长，后一个引用整体移动，保留其内部时间及曲线", () => {
    const { sequence } = pair();
    const joins = resolveActionSequence(sequence).segments.filter((segment) => segment.configurable);
    const write = (index: number, durationMs: number) => ({
      ...joins[index]!, axis: "v1" as const, profile: ramp("x", "y").settings.profiles.v1, durationMs,
    });
    const result = retimeSegmentCurves(sequence, [write(0, 3000)]);
    if (!result.ok) throw new Error(result.reason);
    expect(result.sequence.blocks[0]).toEqual(sequence.blocks[0]);
    expect(result.sequence.blocks[1]).toEqual({ ...sequence.blocks[1], atMs: 5000 });
    expect(resolveActionSequence(result.sequence).segments.filter((s) => s.configurable).map((s) => s.durationMs))
      .toEqual([3000, 3000]);
    expect(retimeSegmentCurves(sequence, [write(0, 3000), write(1, 2000)])).toMatchObject({ ok: false });
  });

  it("增加第三条引用或无关模型、更新源序列，原接缝仍按各自边界算", () => {
    const { sequence, transitionMs } = pair();
    const longer = append(sequence, a).sequence;
    longer.blocks.push(pose("other", 7, 2200, 20));
    const changed = { ...b, blocks: [pose("b0", 1, 500, 500), ...b.blocks.slice(1)] };
    const [refreshed] = refreshSequenceRefs([longer], new Map([[changed.id, changed]]));
    const resolved = resolveActionSequence(refreshed!);
    const joins = resolved.segments.filter((s) => s.objectId === 1 && s.configurable);
    expect(joins).toHaveLength(2);
    expect(joins[0]).toMatchObject({ startMs: 2000, durationMs: transitionMs, toPose: { v1: 500 } });
    expect(joins[1]?.startMs).toBe(3500 + transitionMs);
  });

  it.each([[0], [1], [0, 1]])("拆解引用 %i 时保留接缝两侧的等待和轨迹", (...indices) => {
    const { sequence } = pair();
    const result = explodeSequenceRefs(sequence, indices.map((i) => sequence.blocks[i]!.id));
    if (!result.ok) throw new Error(result.reason);
    const before = resolveActionSequence(sequence);
    const after = resolveActionSequence(result.sequence);
    for (let atMs = 0; atMs <= before.totalMs; atMs += 100) {
      expect(evaluateResolvedSequence(after, atMs)).toEqual(evaluateResolvedSequence(before, atMs));
    }
  });
});
