import { describe, expect, it } from "vitest";
import { buildSequenceRefBlock } from "@/app/project/action-sequence/sequence-ref";
import type { ActionSequenceConfig, KeyframePose } from "@/app/project/action-sequence/types";
import { createChannelTransitionDraft } from "./channel-transition-draft";
import { channelTransitionTimeline, transitionMarkerId, transitionMarkerIndex } from "./channel-transition-timeline";
import { segmentSelection, selectedSegmentsOf } from "./sequence-selection";

const action = (id: number, poses: [number, number, KeyframePose][]): ActionSequenceConfig => ({
  id, name: `动作 ${id}`, trajectoryMode: true, segments: [],
  blocks: poses.map(([objectId, atMs, pose], i) => ({ kind: "pose", id: String(i), objectId, atMs, pose })),
});

function timeline(sources: ActionSequenceConfig[], reversedIndex?: number) {
  const entries = sources.map((source, i) => ({ source, entryId: `entry-${i}`, reverse: i === reversedIndex }));
  const { intervals } = createChannelTransitionDraft(
    { programId: "show", chapterId: "ch", channelIndex: 0 },
    { entries, chapter: { type: "chapter", id: "ch", name: "序章" }, saved: [] },
    (id) => ({
      id, name: String(id), currentPosition: 0, unit: "mm", axisLabel: "V1", enabled: true,
      enabledAxes: ["v1", "v2"], maxSpeedByAxis: { v1: 200, v2: 200 },
      minAccelTimeByAxis: { v1: 1, v2: 1 }, defaultSpeedByAxis: { v1: 10, v2: 10 },
      defaultAccelByAxis: { v1: 10, v2: 10 },
    }),
  );
  return { ...channelTransitionTimeline(entries, intervals), intervals };
}

describe("通道过渡原生轨道", () => {
  it("引用和过渡依次排布，重复出场及反向条目按条目和模型精确选择", () => {
    const a = action(1, [[7, 1000, { v1: 10 }], [8, 0, { v1: 5 }], [8, 1000, { v1: 5 }]]);
    const b = action(2, [[7, 0, { v1: 20 }], [7, 3000, { v1: 40 }], [8, 0, { v1: 5 }]]);
    const { sequence, resolved, starts, intervals } = timeline([a, b, a], 1);
    const firstEnd = 1000 + intervals[0]!.durationMs;
    const secondEnd = firstEnd + 3000 + intervals[1]!.durationMs;
    expect(starts).toEqual([1000, firstEnd + 3000]);
    expect(resolved.totalMs).toBe(secondEnd + 1000);
    expect(sequence.blocks).toMatchObject([
      { id: "entry-0", kind: "sequence-ref", sequenceId: 1, atMs: 0, durationMs: 1000 },
      { id: "entry-1", kind: "sequence-ref", sequenceId: 2, atMs: firstEnd, durationMs: 3000, label: "动作 2 · 反向" },
      { id: "entry-2", kind: "sequence-ref", sequenceId: 1, atMs: secondEnd, durationMs: 1000 },
    ]);
    for (const block of sequence.blocks) {
      if (block.kind === "sequence-ref" && block.sequenceId === a.id) expect(block.content.blocks).toBe(a.blocks);
    }
    expect(resolved.segments.filter((row) => row.objectId === 7)).toMatchObject([
      { startMs: starts[0], endMs: firstEnd, fromPose: { v1: 10 }, toPose: { v1: 40 } },
      { startMs: starts[1], endMs: secondEnd, fromPose: { v1: 20 }, toPose: { v1: 10 } },
    ]);
    expect(resolved.segments).toHaveLength(4);
    expect(new Set(resolved.segments.map((row) => row.key)).size).toBe(4);
    for (const row of resolved.segments) {
      const index = starts.indexOf(row.startMs);
      const selection = segmentSelection(resolved, row);
      expect(selection).toMatchObject({
        referenceRows: [{ fromId: `entry-${index}`, toId: `entry-${index + 1}`, objectId: row.objectId }],
      });
      expect(selectedSegmentsOf(resolved, selection)).toEqual([row]);
    }
    expect(resolved.poses.every((point) => !point.editable)).toBe(true);
    expect(sequence.markers).toEqual([]);
    expect(intervals[1]!.sequence.blocks[0]).toMatchObject({ atMs: 0 });
  });

  it("后一条是单帧时没有过渡，标尺上标无需过渡；单帧后面的多帧照常过渡", () => {
    const single = action(1, [[7, 0, { v1: 100 }], [8, 2000, { v1: 5 }]]);
    const multi = action(2, [[7, 0, { v1: 20 }], [7, 3000, { v1: 40 }]]);
    const { starts, resolved, sequence, intervals } = timeline([multi, single, multi]);
    expect(intervals.map((item) => [item.durationMs > 0, item.toSingleFrame === true])).toEqual([[false, true], [true, false]]);
    expect(starts).toEqual([3000, 5000]);
    expect(sequence.markers).toEqual([{ id: transitionMarkerId(0), atMs: 3000, name: "无需过渡" }]);
    expect(resolved.segments).toMatchObject([{ objectId: 7, startMs: 5000, fromPose: { v1: 100 }, toPose: { v1: 20 } }]);
  });

  it("连续同位单帧保留各自的交界位置，不人为补时长", () => {
    const same = action(1, [[7, 0, { v1: 100 }]]);
    const { starts, resolved, sequence } = timeline([same, same, same]);
    expect(starts).toEqual([0, 0]);
    expect(sequence.blocks).toHaveLength(3);
    expect(resolved.totalMs).toBe(0);
    expect(resolved.segments).toEqual([]);
    // 零时长的过渡在标尺上用标记代替，可以点选
    expect(sequence.markers).toEqual([
      { id: transitionMarkerId(0), atMs: 0, name: "无需过渡" },
      { id: transitionMarkerId(1), atMs: 0, name: "无需过渡" },
    ]);
    expect(transitionMarkerIndex(transitionMarkerId(1))).toBe(1);
    expect(transitionMarkerIndex("marker-1")).toBeNull();
  });

  it("嵌套引用保留原时长，没有共同模型或共同轴的行不跨过中间条目连线", () => {
    const source = action(1, [[7, 0, { v1: 100 }], [8, 700, { v1: 5 }], [9, 0, { v1: 20 }], [9, 700, { v1: 20 }]]);
    const nested = action(2, []);
    nested.blocks.push(buildSequenceRefBlock(source, { id: "ref", atMs: 300 }));
    const middle = action(3, [[8, 0, { v2: 12 }], [9, 0, { v1: 40 }], [9, 500, { v1: 40 }]]);
    const { starts, resolved, sequence } = timeline([nested, middle, source]);
    expect(starts[0]).toBe(1000);
    expect(sequence.blocks[0]).toMatchObject({ durationMs: 1000, orderedObjectIds: [7, 8, 9] });
    expect(resolved.segments.map((row) => row.objectId)).toEqual([9, 9]);
    expect(resolved.posesByObject.has(7)).toBe(false);
    expect(resolved.posesByObject.has(8)).toBe(false);
  });
});
