import { describe, expect, it } from "vitest";
import type { ActionSequenceConfig, TimelineBlock } from "@/app/project/action-sequence/types";
import {
  blockIdsInSpan, currentSpan, momentBeside, momentLanes, poseMoments, rulerMoments, reviewSpan, sameMomentsFor, wholeRunOf, type PoseMoment,
} from "./pose-moments";

/** 每台一行到达时刻（秒），块 id 是「台-第几个」 */
const sequenceOf = (
  rows: readonly (readonly number[])[],
  markers?: ActionSequenceConfig["markers"],
): Pick<ActionSequenceConfig, "blocks" | "markers"> => ({
  blocks: rows.flatMap((times, i) =>
    times.map((seconds, k): TimelineBlock => ({
      id: `${i + 1}-${k + 1}`, kind: "pose", objectId: i + 1, atMs: Math.round(seconds * 1000), pose: { v1: 0 },
    })),
  ),
  ...(markers ? { markers } : {}),
});
const repeat = (count: number, times: (i: number) => number[]) => Array.from({ length: count }, (_, i) => times(i));
const idsOf = (sequence: { blocks: readonly TimelineBlock[] }) =>
  [...new Set(sequence.blocks.flatMap((block) => ("objectId" in block ? [block.objectId] : [])))];
/** 时间段（秒）、几台、是每台的第几个位姿 */
const shape = (moments: readonly PoseMoment[]) =>
  moments.map(({ startMs, endMs, blocks }) => [
    startMs / 1000, endMs / 1000, blocks.length, [...new Set(blocks.map((block) => block.id.split("-")[1]))].join("/"),
  ]);
const row = (i: number) => Math.floor(i / 6);

describe("一组模型的位姿归成一下一下的", () => {
  it.each([
    ["4 排错峰 0.5 秒", repeat(24, (i) => [0, 8 + row(i) * 0.5, 16 + row(i) * 0.5, 36]),
      [[0, 0, 24, "1"], [8, 9.5, 24, "2"], [16, 17.5, 24, "3"], [36, 36, 24, "4"]]],
    ["逐台晚 2 秒", repeat(6, (i) => [i * 2, 30 + i * 2]), [[0, 10, 6, "1"], [30, 40, 6, "2"]]],
    ["前后重叠的波浪", repeat(24, (i) => [i * 0.3, 5 + i * 0.3, 10 + i * 0.3]),
      [[0, 6.9, 24, "1"], [5, 11.9, 24, "2"], [10, 16.9, 24, "3"]]],
    ["去时从左到右，回来从右到左", repeat(12, (i) => [i * 0.5, 20 + (11 - i) * 0.5]), [[0, 5.5, 12, "1"], [20, 25.5, 12, "2"]]],
    ["一半 10 秒到、一半 26 秒到，按时间归", repeat(8, (i) => [0, i < 4 ? 10 : 26, 36]),
      [[0, 0, 8, "1"], [10, 10, 4, "2"], [26, 26, 4, "2"], [36, 36, 8, "3"]]],
    ["一半多一个位姿，按时间归", repeat(8, (i) => (i < 4 ? [0, 10, 36] : [0, 10, 20, 36])),
      [[0, 0, 8, "1"], [10, 10, 8, "2"], [20, 20, 4, "3"], [36, 36, 8, "3/4"]]],
    ["单帧依次出场，每排隔 2 秒", repeat(24, (i) => [4 + row(i) * 2]), [[4, 10, 24, "1"]]],
    ["单帧隔 60 秒的两批", repeat(8, (i) => [i < 4 ? 0 : 60]), [[0, 0, 4, "1"], [60, 60, 4, "1"]]],
  ])("%s", (_name, rows, expected) => {
    const sequence = sequenceOf(rows);
    const moments = poseMoments(sequence, idsOf(sequence));
    expect(shape(moments)).toEqual(expected);
    for (const moment of moments) {
      const owners = moment.blocks.flatMap((block) => block.objectIds);
      expect(new Set(owners).size).toBe(owners.length);
    }
  });

  it("共用的静态预设在它的每一台上都算这一下", () => {
    const sequence = sequenceOf(repeat(4, () => [0, 20]));
    const preset: TimelineBlock = {
      id: "arc", kind: "static-preset", presetId: "static-arc", atMs: 8000, orderedObjectIds: [1, 2, 3, 4], params: {},
    };
    const moments = poseMoments({ blocks: [...sequence.blocks, preset] }, [1, 2]);
    expect(moments.map((moment) => moment.blocks.map((block) => block.id))).toEqual([["1-1", "2-1"], ["arc"], ["1-2", "2-2"]]);
  });

  it("依次出场时标尺仍按时间一批批分开", () => {
    const sequence = sequenceOf(repeat(24, (i) => [4 + row(i) * 2]));
    expect(poseMoments(sequence, idsOf(sequence), { byTime: true }).map((moment) => moment.startMs)).toEqual([4000, 6000, 8000, 10000]);
  });
});

describe("标尺和标记名", () => {
  const rows = [...repeat(24, (i) => [0, 16 + row(i) * 0.5]), [0, 16], [0, 16]];
  const bloom = [{ id: "m1", atMs: 16000, name: "花开" }];

  it("标记名给它落进的那一下，只看后排时也沿用", () => {
    const sequence = sequenceOf(rows, bloom);
    expect(rulerMoments(sequence).map(({ startMs, endMs, name }) => [startMs, endMs, name])).toEqual([[0, 0, undefined], [16000, 17500, "花开"]]);
    expect(poseMoments(sequence, [19, 20, 21])[1]).toMatchObject({ startMs: 17500, name: "花开" });
  });

  it("只改了标记名也跟着变，不留旧的", () => {
    const sequence = sequenceOf(rows, bloom);
    rulerMoments(sequence);
    const renamed = { ...sequence, markers: [{ ...bloom[0]!, name: "盛开" }] };
    expect(rulerMoments(renamed)[1]!.name).toBe("盛开");
  });

  it("前后两下贴着、同一台出现两次时按第几下拆开，同一刻的在一起", () => {
    const sequence = sequenceOf([...repeat(6, (i) => [8 + row(i * 2) * 0.5, 10 + row(i * 2) * 0.5]), [10]]);
    const moments = rulerMoments(sequence);
    expect(shape(moments)).toEqual([[8, 8.5, 6, "1"], [10, 10.5, 7, "2/1"]]);
  });
});

describe("重叠的几下上下错开", () => {
  it("只有重叠的分两半，都是一个点的不分", () => {
    const at = (startMs: number, endMs = startMs) => ({ startMs, endMs });
    expect(momentLanes([at(0, 7000), at(5000, 12000), at(10000, 17000), at(40000)], 200)).toEqual([0, 1, 0, null]);
    expect(momentLanes([at(0), at(100)], 200)).toEqual([null, null]);
  });
});

describe("换人不换时刻", () => {
  const sequence = sequenceOf(repeat(24, (i) => [0, 16 + row(i) * 0.5, 36]));

  it("后排 17.5 秒到、前排 16 秒到，是同一下：从后排换到整组，前排也选上", () => {
    expect(currentSpan(sequence, ["19-2", "24-2"], 17500)).toEqual({ startMs: 16000, endMs: 17500 });
    expect(sameMomentsFor(sequence, ["19-2", "24-2"], 17500, [1, 7, 19])).toEqual(["1-2", "7-2", "19-2"]);
  });

  it("没选着时看游标落在哪一下里；游标在两下中间，就只是游标这一刻，不把人拉回去", () => {
    expect(currentSpan(sequence, [], 16700)).toEqual({ startMs: 16000, endMs: 17500 });
    expect(currentSpan(sequence, ["1-2"], 16100)).toEqual({ startMs: 16000, endMs: 17500 });
    expect(currentSpan(sequence, ["1-2"], 18000)).toEqual({ startMs: 18000, endMs: 18000 });
    expect(sameMomentsFor(sequence, ["1-2"], 18000, [1, 24])).toEqual([]);
  });

  it("前后重叠的波浪：已经选着的那一轮优先，别的取离游标最近的", () => {
    const wave = sequenceOf(repeat(24, (i) => [i * 0.3, 5 + i * 0.3]));
    const second = Array.from({ length: 24 }, (_, i) => `${i + 1}-2`);
    expect(sameMomentsFor(wave, second, 11900, [1, 2])).toEqual(["1-2", "2-2"]);
    expect(blockIdsInSpan(wave, [1], { startMs: 0, endMs: 12000 }, { nearMs: 1000 })).toEqual(["1-1"]);
  });

  it("选着几下就换几下，选着从头到尾就从头到尾", () => {
    expect(sameMomentsFor(sequence, ["1-2", "7-2"], 16500, [20])).toEqual(["20-2"]);
    expect(sameMomentsFor(sequence, ["1-1", "1-2"], 16000, [20])).toEqual(["20-1", "20-2"]);
    expect(sameMomentsFor(sequence, ["1-1", "1-2", "1-3"], 16000, [19, 20])).toEqual(["19-1", "19-2", "19-3", "20-1", "20-2", "20-3"]);
    expect(sameMomentsFor(sequence, [], 36000, [20])).toEqual(["20-3"]);
    expect(sameMomentsFor(sequence, ["1-2"], 16000, [])).toEqual([]);
  });

  it("从头到尾含指令和自己的预设，和别的模型共用的只报个数", () => {
    const blocks = [
      ...sequence.blocks,
      { id: "own", kind: "static-preset", presetId: "static-flat", atMs: 8000, orderedObjectIds: [1, 2], params: {} },
      { id: "arc", kind: "static-preset", presetId: "static-arc", atMs: 9000, orderedObjectIds: [1, 2, 3], params: {} },
      { id: "on", kind: "instruction", presetId: "set-enabled", objectId: 1, atMs: 0, instr: { enabled: true } },
    ] as TimelineBlock[];
    expect(wholeRunOf({ blocks }, [1, 2])).toEqual({ blockIds: ["1-1", "1-2", "1-3", "2-1", "2-2", "2-3", "own", "on"], sharedCount: 1 });
  });

  it("正走在动态预设里的取那个预设", () => {
    const wave: TimelineBlock = {
      id: "wave", kind: "dynamic-preset", presetId: "dynamic-wave", startMs: 5000, endMs: 12000,
      orderedObjectIds: [1, 2], params: {}, profiles: {},
    } as unknown as TimelineBlock;
    expect(sameMomentsFor({ blocks: [...sequence.blocks, wave] }, [], 8000, [1, 2])).toEqual(["wave"]);
  });
});

describe("往前往后的一下、看这一段", () => {
  /** 前排两台 0、16、36 秒，后排两台晚 1 秒到 */
  const sequence = sequenceOf([[0, 16, 36], [0, 16, 36], [0, 17, 36], [0, 17, 36]]);
  const all = [1, 2, 3, 4];
  const moments = poseMoments(sequence, all);
  const at = (moment: PoseMoment | undefined) => moment && [moment.startMs, moment.endMs];

  it("选着某一下从它数，没选着按游标；到头了没有", () => {
    expect(at(momentBeside(moments, ["1-2"], 36000, 1))).toEqual([36000, 36000]);
    expect(at(momentBeside(moments, ["1-2"], 36000, -1))).toEqual([0, 0]);
    expect(at(momentBeside(moments, [], 16500, 1))).toEqual([36000, 36000]);
    expect(at(momentBeside(moments, [], 20000, -1))).toEqual([16000, 17000]);
    expect(momentBeside(moments, ["4-3"], 0, 1)).toBeUndefined();
  });

  it("选着一下时从前一下放到它；第一下从头放", () => {
    expect(reviewSpan(sequence, all, ["1-2", "2-2", "3-2", "4-2"])).toEqual({ startMs: 0, endMs: 17000 });
    expect(reviewSpan(sequence, [3, 4], ["3-3", "4-3"])).toEqual({ startMs: 17000, endMs: 36000 });
    expect(reviewSpan(sequence, all, ["1-1", "2-1"])).toEqual({ startMs: 0, endMs: 0 });
  });

  it("选着前后几下、一段运动、预设时从头放到尾；没有可看的为 null", () => {
    expect(reviewSpan(sequence, [1], ["1-2", "1-3"])).toEqual({ startMs: 16000, endMs: 36000 });
    const wave = { id: "wave", kind: "dynamic-preset", startMs: 5000, endMs: 9000, orderedObjectIds: all } as unknown as TimelineBlock;
    const enable = { id: "on", kind: "instruction", objectId: 1, atMs: 0 } as unknown as TimelineBlock;
    const mixed = { blocks: [...sequence.blocks, wave, enable] };
    expect(reviewSpan(mixed, all, ["wave"])).toEqual({ startMs: 5000, endMs: 9000 });
    expect(reviewSpan(mixed, all, ["on"])).toBeNull();
    expect(reviewSpan(mixed, all, [])).toBeNull();
  });
});
