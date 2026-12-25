import { describe, expect, it } from "vitest";
import { fourPointFixture, singlePointFixture } from "@/app/project/action-sequence/nearest-start.fixture";
import type { ActionSequenceConfig, AxisMotionProfiles, KeyframePose } from "@/app/project/action-sequence/types";
import type { ChannelTransitionConfig } from "@/app/project/program-channels";
import { createEmptyDocument } from "@/app/project/project-document-empty";
import { getProgramTransitionIssues, summarizeChannelTransitions } from "./channel-transition-summary";

const sequence = (id: number, start: KeyframePose, end: KeyframePose, objectId = 1): ActionSequenceConfig => ({
  id, name: "动作" + id, trajectoryMode: true, segments: [],
  blocks: [
    { kind: "pose", id: "a", atMs: 0, objectId, pose: start },
    { kind: "pose", id: "b", atMs: 10000, objectId, pose: end },
  ],
});

const trapezoid: AxisMotionProfiles = {
  v1: { kind: "trapezoid", params: { accelMs: 1000, decelMs: 1000 } }, v2: { kind: "idle" }, v3: { kind: "idle" },
};
const config = (fromEntryId: string, toEntryId: string, profiles = trapezoid): ChannelTransitionConfig => ({
  channelIndex: 0, fromEntryId, toEntryId, durationMs: 5000, profilesByObject: { 1: profiles },
});

const fixture = () => {
  const document = createEmptyDocument({ id: "p", name: "节目", author: "" });
  document.setup.controlledObjects = [singlePointFixture()];
  document.motion.actionSequences = [
    sequence(1, { v1: 300 }, { v1: 100 }),
    sequence(2, { v1: 500 }, { v1: 900 }),
    sequence(3, { v1: 900 }, { v1: 300 }),
  ];
  return document;
};
const entries = (...ids: number[]) => ids.map((sequenceId, index) => ({ entryId: `e${index}`, sequenceId }));
const summarize = (document: ReturnType<typeof fixture>, ids: number[], configs?: ChannelTransitionConfig[]) =>
  summarizeChannelTransitions({ sequences: document.motion.actionSequences, setup: document.setup }, 0, entries(...ids), configs);

describe("通道过渡摘要", () => {
  it("逐对给出默认、自定义和同位过渡，与保存和运行时用同一套规划", () => {
    const [first, second] = summarize(fixture(), [1, 2, 3], [config("e0", "e1")]);
    expect(first).toEqual({
      fromEntryId: "e0", toEntryId: "e1", durationMs: 5000, custom: true, objectCount: 1, onlyTo: [],
    });
    expect(second).toEqual({
      fromEntryId: "e1", toEntryId: "e2", durationMs: 0, custom: false, objectCount: 1, onlyTo: [],
    });
    expect(summarize(fixture(), [1, 2])[0]).toMatchObject({ durationMs: 10000, custom: false });
  });

  it("后一条新增的模型标为接入，删除或为空的来源不另报问题", () => {
    const document = fixture();
    document.setup.controlledObjects.push(fourPointFixture());
    document.motion.actionSequences.push(sequence(4, { v1: 600 }, { v1: 700 }, 3));
    expect(summarize(document, [1, 4])[0]).toMatchObject({ durationMs: 0, objectCount: 0, onlyTo: [3] });
    expect(summarize(document, [1, 99])[0]).toEqual({
      fromEntryId: "e0", toEntryId: "e1", durationMs: 0, custom: false, objectCount: 0, onlyTo: [], unavailable: true,
    });
  });

  it("后一条是单帧时没有过渡，以前存的不算自定义，也不报待修复", () => {
    const document = fixture();
    const [, , last] = document.motion.actionSequences;
    // 没打标记，但每台只有一个位姿
    document.motion.actionSequences[1] = { ...document.motion.actionSequences[1]!, blocks: [last!.blocks[0]!] };
    const idle = config("e0", "e1", { v1: { kind: "idle" }, v2: { kind: "idle" }, v3: { kind: "idle" } });
    const [first, second] = summarize(document, [1, 2, 3], [idle]);
    expect(first).toEqual({
      fromEntryId: "e0", toEntryId: "e1", durationMs: 0, custom: false, objectCount: 0, onlyTo: [], toSingleFrame: true,
    });
    expect(second!.toSingleFrame).toBeUndefined();
  });

  it("自定义区间失效时并入节目待修复，同一份工程数据只计算一次", () => {
    const document = fixture();
    const stale = config("a", "b", { v1: { kind: "idle" }, v2: { kind: "idle" }, v3: { kind: "idle" } });
    document.motion.programs = [{
      id: "show", name: "晚会", chapters: [{
        id: "c1", name: "开场", channelTransitions: [stale],
        items: [
          { kind: "sequence", refId: 1, entryId: "a", channelIndex: 0 },
          { kind: "sequence", refId: 3, entryId: "x", channelIndex: 1 },
          { kind: "sequence", refId: 2, entryId: "b", channelIndex: 0 },
        ],
      }],
    }];
    const issues = getProgramTransitionIssues(document, "show");
    expect(issues).toEqual([{ message: "开场 · F1 第 1→2 条过渡：「单点」的过渡端点已变化，请重设区间" }]);
    expect(getProgramTransitionIssues(document, "show")).toBe(issues);
    expect(getProgramTransitionIssues({ ...document, motion: { ...document.motion, programs: [] } }, "show")).toEqual([]);
  });
});
