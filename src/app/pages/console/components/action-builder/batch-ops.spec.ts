import { describe, expect, it } from "vitest";
import { resolvePreset } from "@/app/project/action-sequence/preset-registry";
import type { ActionSequenceConfig, KeyframePose, PoseBlock, StaticPresetBlock, TimelineBlock } from "@/app/project/action-sequence/types";
import {
  alignBlocks, applyPoseValues, bendShape, blocksToMove, liftBlocks, mirrorPoses, moveBlocks, orderBlocks, orderSpanMs, scaleAngles,
  scaleSpread, scaleTravel, shapeHandlesOf, shapeWeight, stretchBlocks, type BatchContext, type BatchResult,
} from "./batch-ops";

/** 4 台：4 号升降方向相反（虚轴 1 变大是升高），安装位在台面 1 米；其余下放绳长，安装位 7 米 */
const context: BatchContext = {
  range: (_id, axis) => (axis === "v1" ? { min: 0, max: 6000 } : { min: -30, max: 30 }),
  liftSign: (id) => (id === 4 ? 1 : -1),
  baseHeight: (id) => (id === 4 ? 1000 : 7000),
};
const pose = (id: string, objectId: number, atMs: number, value: KeyframePose): PoseBlock => ({ id, kind: "pose", objectId, atMs, pose: value });
const sequence = (blocks: TimelineBlock[], markers?: ActionSequenceConfig["markers"]): ActionSequenceConfig => ({
  id: 1, name: "Seq", trajectoryMode: false, blocks, segments: [], ...(markers ? { markers } : {}),
});
/** 每台 0 秒、错峰的花开（隔 0.5 秒）、36 秒三下，花开高度 4000、4200、4400、4600 毫米 */
const bloom = () => sequence(
  [1, 2, 3, 4].flatMap((id, i) => {
    const height = 4000 + i * 200;
    return [
      pose(`a${id}`, id, 0, { v1: 1000 }),
      pose(`b${id}`, id, 16000 + i * 500, { v1: id === 4 ? height - 1000 : 7000 - height }),
      pose(`c${id}`, id, 36000, { v1: 1000 }),
    ];
  }),
  [{ id: "m1", atMs: 16000, name: "花开" }, { id: "m2", atMs: 36000, name: "收拢" }],
);
const B = ["b1", "b2", "b3", "b4"];

const ok = (result: BatchResult) => {
  if (!result.ok) throw new Error(result.reason);
  return result;
};
const v1Of = (result: ActionSequenceConfig, ids: readonly string[] = B) =>
  ids.map((id) => (result.blocks.find((block) => block.id === id) as PoseBlock).pose.v1);
const heightsOf = (result: ActionSequenceConfig, ids: readonly string[] = B) =>
  ids.map((id) => {
    const block = result.blocks.find((item) => item.id === id) as PoseBlock;
    return context.baseHeight(block.objectId) + context.liftSign(block.objectId)! * block.pose.v1!;
  });
const timesOf = (result: ActionSequenceConfig, ids: readonly string[] = B) =>
  ids.map((id) => {
    const block = result.blocks.find((item) => item.id === id)!;
    return block.kind === "dynamic-preset" ? block.startMs : block.atMs;
  });
const arc = (extra: Partial<StaticPresetBlock> = {}): StaticPresetBlock => ({
  id: "arc", kind: "static-preset", presetId: "static-arc", atMs: 8000, orderedObjectIds: [1, 2, 3], params: { baseV1: 3000, amplitude: -900 }, ...extra,
});

describe("升降", () => {
  it("往上为正，方向逐台换算；没选的、别的时刻不动", () => {
    const before = bloom();
    const { sequence: after, clamped } = ok(liftBlocks(before, B, 300, context));
    expect(heightsOf(after)).toEqual([4300, 4500, 4700, 4900]);
    expect(v1Of(after)).toEqual([2700, 2500, 2300, 3900]);
    expect(clamped).toEqual([]);
    expect(after.blocks.filter((block, i) => block !== before.blocks[i])).toHaveLength(4);
  });

  it("行程不够的停在头上并报出来；不设定的轴仍不设定", () => {
    const blocks = [pose("x", 1, 0, { v1: 100 }), pose("y", 2, 0, { v2: 5 })];
    const { sequence: after, clamped } = ok(liftBlocks(sequence(blocks), ["x", "y"], 300, context));
    expect(v1Of(after, ["x"])).toEqual([0]);
    expect(clamped).toEqual([1]);
    expect(after.blocks[1]).toBe(blocks[1]);
  });

  it("预设整体平移", () => {
    const { sequence: after } = ok(liftBlocks(sequence([arc()]), ["arc"], 300, context));
    expect((after.blocks[0] as StaticPresetBlock).params).toEqual({ baseV1: 2700, amplitude: -900 });
  });

  it("什么都没变时返回原来的序列", () => {
    const before = bloom();
    expect(ok(liftBlocks(before, B, 0, context)).sequence).toBe(before);
  });
});

describe("幅度", () => {
  it("高低差以平均高度为中心，方向相反的混在一起也对；0 拉平，−1 上下翻", () => {
    expect(heightsOf(ok(scaleSpread(bloom(), [B], 0.5, context)).sequence)).toEqual([4150, 4250, 4350, 4450]);
    expect(heightsOf(ok(scaleSpread(bloom(), [B], 0, context)).sequence)).toEqual([4300, 4300, 4300, 4300]);
    expect(heightsOf(ok(scaleSpread(bloom(), [B], -1, context)).sequence)).toEqual([4600, 4400, 4200, 4000]);
  });

  it("选着几下时各以自己的平均高度为中心", () => {
    const { sequence: after } = ok(scaleSpread(bloom(), [["a1", "a4"], B], 0, context));
    expect(heightsOf(after, ["a1", "a4"])).toEqual([4000, 4000]);
    expect(heightsOf(after)).toEqual([4300, 4300, 4300, 4300]);
  });

  it("静态预设的平均高度也不变", () => {
    const average = (block: TimelineBlock) => {
      const points = resolvePreset(block as StaticPresetBlock);
      return points.reduce((sum, point) => sum + point.pose.v1, 0) / points.length;
    };
    const { sequence: after } = ok(scaleSpread(sequence([arc()]), [["arc"]], 0.5, context));
    expect((after.blocks[0] as StaticPresetBlock).params.amplitude).toBe(-450);
    expect(average(after.blocks[0]!)).toBeCloseTo(average(arc()), 1);
  });

  it("角度以 0° 为中心", () => {
    const blocks = [pose("x", 1, 0, { v1: 0, v2: 10, v3: -8 })];
    expect((ok(scaleAngles(sequence(blocks), ["x"], "v3", 0.5, context)).sequence.blocks[0] as PoseBlock).pose).toEqual({ v1: 0, v2: 10, v3: -4 });
  });

  it("离前一下走到七成", () => {
    const before = bloom();
    const previous = (block: PoseBlock) => (before.blocks.find((item) => item.id === `a${block.objectId}`) as PoseBlock).pose;
    // 1 号从 1000 走到 3000，七成是 2400
    expect(v1Of(ok(scaleTravel(before, B, 0.7, previous, context)).sequence, ["b1", "b4"])).toEqual([2400, 2820]);
  });
});

describe("拉造型", () => {
  const shares = new Map([[1, 0], [2, 0.5], [3, 1], [4, 0.75]]);

  it("拉中间成拱、两头不动，拱顶可以偏；拉一头成斜、另一头不动", () => {
    expect([0, 0.25, 0.5, 1].map((share) => Number(shapeWeight("middle", share).toFixed(3)))).toEqual([0, 0.707, 1, 0]);
    expect([0, 0.25, 1].map((share) => Number(shapeWeight("middle", share, 0.25).toFixed(3)))).toEqual([0, 1, 0]);
    const rise = (handle: "start" | "middle" | "end") => {
      const before = bloom();
      const after = ok(bendShape(before, B, shares, { handle, upMm: 600 }, context)).sequence;
      return heightsOf(after).map((height, i) => height - heightsOf(before)[i]!);
    };
    expect(rise("middle")).toEqual([0, 600, 0, 424]);
    expect(rise("start")).toEqual([600, 300, 0, 150]);
    expect(rise("end")).toEqual([0, 300, 600, 450]);
  });

  it("弧形拉中间改拱高；斜面拉哪头哪头动，另一头不动；别的预设不能拉", () => {
    const line = new Map([[1, 1], [2, 0.5], [3, 0]]);
    const bent = ok(bendShape(sequence([arc()]), ["arc"], line, { handle: "middle", upMm: 300 }, context)).sequence.blocks[0]!;
    expect((bent as StaticPresetBlock).params).toEqual({ baseV1: 3000, amplitude: -1200 });
    const slope = arc({ presetId: "static-slope", params: { baseV1: 2200, stepV1: 150 } });
    const pull = (handle: "start" | "end") =>
      resolvePreset(ok(bendShape(sequence([slope]), ["arc"], line, { handle, upMm: 300 }, context)).sequence.blocks[0] as StaticPresetBlock)
        .map((point) => point.pose.v1);
    // 排列从右往左：第一台在右头
    expect(pull("end")).toEqual([1900, 2200, 2500]);
    expect(pull("start")).toEqual([2200, 2200, 2200]);
    expect(shapeHandlesOf([arc()])).toEqual(["middle"]);
    expect(shapeHandlesOf([slope])).toEqual(["start", "end"]);
    expect(shapeHandlesOf([arc({ presetId: "static-wave" })])).toEqual([]);
    expect(shapeHandlesOf([arc(), pose("x", 9, 8000, { v1: 1 })])).toEqual([]);
  });
});

describe("照别处的样子", () => {
  it("只换设定了的轴，时刻不变，超出行程停在头上", () => {
    const blocks = [pose("x", 1, 500, { v1: 100, v2: 1 }), pose("y", 2, 700, { v2: 1 })];
    const { sequence: after, clamped } = ok(applyPoseValues(sequence(blocks), ["x", "y"], () => ({ v1: 9000, v2: 4 }), context));
    expect(after.blocks.map((block) => [(block as PoseBlock).pose, (block as PoseBlock).atMs])).toEqual([[{ v1: 6000, v2: 4 }, 500], [{ v2: 4 }, 700]]);
    expect(clamped).toEqual([1]);
  });

  it("照一边：只有这边的换成对面那台的值，经过照镜子的换算；对调两边都换", () => {
    const partners = new Map([[1, 3], [3, 1], [2, 2]]);
    const flip = (value: KeyframePose) => ({ v1: value.v1! + 1 });
    expect(v1Of(ok(mirrorPoses(bloom(), [B], partners, (id) => id === 3, flip, context)).sequence)).toEqual([3000, 2800, 3001, 3600]);
    expect(v1Of(ok(mirrorPoses(bloom(), [B], partners, () => true, (value) => value, context)).sequence)).toEqual([2600, 2800, 3000, 3600]);
  });
});

describe("挪时间", () => {
  it("只挪选中的；往前最多到 0 秒", () => {
    expect(timesOf(ok(moveBlocks(bloom(), B, 2000)).sequence)).toEqual([18000, 18500, 19000, 19500]);
    expect(timesOf(ok(moveBlocks(bloom(), ["b1"], -500)).sequence)).toEqual([15500, 16500, 17000, 17500]);
    expect(timesOf(ok(moveBlocks(sequence([pose("x", 1, 300, { v1: 1 })]), ["x"], -1000)).sequence, ["x"])).toEqual([0]);
  });

  it("最早的那个落在 0.1 秒的格子上，拖到吸附的时刻不差零头", () => {
    const off = sequence([pose("x", 1, 1250, { v1: 1 }), pose("y", 2, 1300, { v1: 1 })]);
    expect(timesOf(ok(moveBlocks(off, ["x", "y"], 750)).sequence, ["x", "y"])).toEqual([2000, 2050]);
  });

  it("后面跟着挪：整个时刻带上后面全部和标记，只是几台就只带它们自己后面的", () => {
    const whole = ok(moveBlocks(bloom(), B, 2000, "all")).sequence;
    expect(timesOf(whole, ["a1", "b1", "c1", "c4"])).toEqual([0, 18000, 38000, 38000]);
    expect(whole.markers!.map((marker) => marker.atMs)).toEqual([18000, 38000]);
    const some = ok(moveBlocks(bloom(), ["b2"], 1000, "own")).sequence;
    expect(timesOf(some, ["b1", "b2", "c1", "c2"])).toEqual([16000, 17500, 36000, 37000]);
    expect(some.markers!.map((marker) => marker.atMs)).toEqual([16000, 36000]);
    expect(blocksToMove(bloom(), ["b2"], "none")).toEqual({ blockIds: ["b2"], markerIds: [] });
  });

  it("挪进动态预设的范围里时不改", () => {
    const busy = sequence([
      { id: "level", kind: "dynamic-preset", presetId: "dynamic-level", startMs: 1000, endMs: 3000, orderedObjectIds: [1, 2],
        params: { startV1: 0, targetV1: 100, v2: 0, v3: 0 }, profiles: {} } as unknown as TimelineBlock,
      pose("x", 1, 4000, { v1: 1 }),
    ]);
    expect(moveBlocks(busy, ["x"], -2500)).toEqual({ ok: false, reason: "motion-overlap" });
  });

  it("挪到同一台另一个位姿的时刻上时不改", () => {
    expect(moveBlocks(bloom(), ["b1"], 20000)).toEqual({ ok: false, reason: "time-conflict" });
  });

  it("拉开错峰：第一批不动，其余按比例", () => {
    expect(timesOf(ok(stretchBlocks(bloom(), B, 3000)).sequence)).toEqual([16000, 17000, 18000, 19000]);
    expect(timesOf(ok(stretchBlocks(bloom(), B, 0)).sequence)).toEqual([16000, 16000, 16000, 16000]);
  });

  it("一起到：后面的位姿默认不动，开着时各台跟着挪同样多", () => {
    const alone = ok(alignBlocks(bloom(), B, 17500, false)).sequence;
    expect([timesOf(alone), timesOf(alone, ["c1", "c4"])]).toEqual([[17500, 17500, 17500, 17500], [36000, 36000]]);
    const followed = ok(alignBlocks(bloom(), B, 17500, true)).sequence;
    expect(timesOf(followed, ["c1", "c4"])).toEqual([37500, 36000]);
  });

  it("越过自己前一个或后一个位姿时不改", () => {
    const tight = sequence([pose("p1", 1, 0, { v1: 1 }), pose("p2", 1, 1000, { v1: 2 }), pose("p3", 1, 1500, { v1: 3 }), pose("q2", 2, 2500, { v1: 2 })]);
    expect(alignBlocks(tight, ["p2", "q2"], 2500, false)).toEqual({ ok: false, reason: "crosses-neighbor" });
  });
});

describe("谁先到", () => {
  const shares = new Map([[1, 1], [2, 0], [3, 0], [4, 1]]);

  it("第一批的时刻和总共错开多久不变", () => {
    expect(orderSpanMs(bloom(), B, 2)).toBe(1500);
    expect(timesOf(ok(orderBlocks(bloom(), B, shares, 1500)).sequence)).toEqual([17500, 16000, 16000, 17500]);
  });

  it("原来一起到的每批隔半秒，最多 3 秒，后面排不下时收短", () => {
    const together = (nextMs: number) => sequence([1, 2].flatMap((id) => [pose(`t${id}`, id, 10000, { v1: 1 }), pose(`n${id}`, id, nextMs, { v1: 2 })]));
    expect(orderSpanMs(together(30000), ["t1", "t2"], 4)).toBe(1500);
    expect(orderSpanMs(together(30000), ["t1", "t2"], 11)).toBe(3000);
    expect(orderSpanMs(together(11500), ["t1", "t2"], 6)).toBe(1000);
  });
});
