import { describe, expect, it } from "vitest";
import { singlePointFixture } from "@/app/project/action-sequence/nearest-start.fixture";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import type { ActionSequenceConfig, KeyframePose } from "@/app/project/action-sequence/types";
import { createEmptyDocument } from "@/app/project/project-document-empty";
import { sequenceValidationContextFromSetup } from "@/app/project/project-motion-readiness";
import { createEmptySequence } from "./action-builder-ops";
import {
  channelDurationWrites, channelTransitionsChanged, composePairTransition, createChannelTransitionDraft, createPairTransitionDraft,
  editChannelInterval, resetChannelInterval, transitionEditPermission, validateChannelIntervals,
} from "./channel-transition-draft";
import { segmentDurationWrites } from "./right-panel/segment-retime";
import { retimeSegmentCurves } from "./sequence-ops";
import type { ControlledObject } from "./timeline/timeline-data";

const objectOf = (id: number): ControlledObject => ({
  id, name: String(id), currentPosition: 0, unit: "mm", axisLabel: "V1", enabled: true,
  enabledAxes: ["v1"], maxSpeedByAxis: { v1: 200 }, minAccelTimeByAxis: { v1: 1 },
  defaultSpeedByAxis: { v1: 10 }, defaultAccelByAxis: { v1: 10 },
});
const action = (id: number, poses: Record<number, KeyframePose>): ActionSequenceConfig => ({
  // 每台停在一个位置，写两个位姿：只有一个就是单帧，单帧前面没有过渡
  id, name: String(id), trajectoryMode: true, segments: [],
  blocks: Object.entries(poses).flatMap(([key, pose]) => [0, 1000].map((atMs) => ({
    kind: "pose" as const, objectId: Number(key), atMs, pose, id: `${key}@${atMs}`,
  }))),
});
const single = (id: number, poses: Record<number, KeyframePose>): ActionSequenceConfig => {
  const source = action(id, poses);
  return { ...source, blocks: source.blocks.filter((block) => "atMs" in block && block.atMs === 0) };
};

describe("通道临时区间", () => {
  it("改一行时同一对的其他模型同步到达，静止行保留零速，另一对不会跨过缺失模型", () => {
    const entries = [
      action(1, { 1: { v1: 0 }, 2: { v1: 0 }, 3: { v1: 10 }, 4: { v1: 100 } }),
      action(2, { 1: { v1: 10 }, 2: { v1: 50 }, 3: { v1: 10 } }),
      action(3, { 1: { v1: 20 }, 4: { v1: 200 } }),
    ].map((source) => ({ source, reverse: false, entryId: String(source.id) }));
    const draft = createChannelTransitionDraft(
      { programId: "p", chapterId: "c", channelIndex: 0 },
      { entries, chapter: { type: "chapter", id: "c", name: "C" }, saved: [] },
      objectOf,
    );
    const initial = draft.intervals[0]!;
    const row = resolveActionSequence(initial.sequence).segments[0]!;
    const nextMs = initial.durationMs + 2000;
    const writes = segmentDurationWrites(row, objectOf(row.objectId), nextMs);
    const changed = retimeSegmentCurves(initial.sequence, channelDurationWrites(initial.sequence, writes, objectOf));
    if (!changed.ok) throw new Error(changed.reason);
    expect(resolveActionSequence(changed.sequence).segments.map((item) => item.endMs)).toEqual([nextMs, nextMs, nextMs]);
    const edited = editChannelInterval(draft, changed.sequence);
    expect(edited.intervals[0]!.config).toMatchObject({
      durationMs: nextMs, fromEntryId: "1", toEntryId: "2",
      profilesByObject: { 1: { v1: { kind: "trapezoid" } }, 2: { v1: { kind: "trapezoid" } }, 3: { v1: { kind: "idle" } } },
    });
    expect(edited.intervals[1]).toBe(draft.intervals[1]);
    expect(edited.intervals[1]!.objects.map((item) => item.objectId)).toEqual([1]);
    expect(edited.intervals[1]!.onlyTo).toEqual([4]);
    expect(resetChannelInterval(edited, objectOf).intervals).toEqual(draft.intervals);
  });

  it("后一条是单帧时没有过渡可编，以前存的过渡原样留着，改别的区间也不会删掉它", () => {
    const entries = [
      action(1, { 1: { v1: 300 } }), single(2, { 1: { v1: 310 } }), action(3, { 1: { v1: 360 } }),
    ].map((source) => ({ source, reverse: false, entryId: String(source.id) }));
    const document = createEmptyDocument({ id: "p", name: "节目", author: "" });
    document.setup.controlledObjects = [singlePointFixture()];
    const idle = { kind: "idle" as const };
    const old = { channelIndex: 0, fromEntryId: "1", toEntryId: "2", durationMs: 5000, profilesByObject: { 1: { v1: idle, v2: idle, v3: idle } } };
    const draft = createChannelTransitionDraft(
      { programId: "p", chapterId: "c", channelIndex: 0 },
      { entries, chapter: { type: "chapter", id: "c", name: "C" }, saved: [old] },
      objectOf,
    );
    expect(draft.intervals[0]).toMatchObject({ durationMs: 0, objects: [], issues: [], toSingleFrame: true, config: old });
    expect(channelTransitionsChanged(draft)).toBe(false);
    const { sequence, durationMs } = draft.intervals[1]!;
    const row = resolveActionSequence(sequence).segments[0]!;
    const changed = retimeSegmentCurves(sequence, segmentDurationWrites(row, objectOf(1), durationMs + 2000));
    if (!changed.ok) throw new Error(changed.reason);
    const edited = editChannelInterval({ ...draft, index: 1 }, changed.sequence);
    expect(channelTransitionsChanged(edited)).toBe(true);
    const checked = validateChannelIntervals(edited, objectOf, sequenceValidationContextFromSetup(document));
    expect(checked.error).toBeUndefined();
    expect(checked.configs?.map((item) => [item.fromEntryId, item.durationMs])).toEqual([["1", 5000], ["2", durationMs + 2000]]);
  });

  it("没绑电机的模型，过渡改到超过估算用的 500 也能存；绑了照旧拦", () => {
    const entries = [action(1, { 1: { v1: 0 } }), action(2, { 1: { v1: 3000 } })]
      .map((source) => ({ source, reverse: false, entryId: String(source.id) }));
    const document = createEmptyDocument({ id: "p", name: "节目", author: "" });
    document.setup.controlledObjects = [singlePointFixture()];
    const check = (objects: typeof objectOf) => {
      const draft = createChannelTransitionDraft(
        { programId: "p", chapterId: "c", channelIndex: 0 },
        { entries, chapter: { type: "chapter", id: "c", name: "C" }, saved: [] }, objects,
      );
      const { sequence } = draft.intervals[0]!;
      const row = resolveActionSequence(sequence).segments[0]!;
      const changed = retimeSegmentCurves(sequence, [{
        objectId: 1, axis: "v1", fromRef: row.fromRef, toRef: row.toRef, durationMs: 4000,
        profile: { kind: "trapezoid", params: { accelMs: 1000, decelMs: 1000 } },
      }]);
      if (!changed.ok) throw new Error(changed.reason);
      // 3000 mm 走 4 s、变速各 1 s：匀速 1000 mm/s
      return validateChannelIntervals(editChannelInterval(draft, changed.sequence), objects, sequenceValidationContextFromSetup(document));
    };
    expect(check((id) => ({ ...objectOf(id), maxSpeedByAxis: {}, motorless: true })).configs?.[0]?.durationMs).toBe(4000);
    expect(check((id) => ({ ...objectOf(id), maxSpeedByAxis: { v1: 500 } })).error).toContain("超出可用范围");
  });
});

describe("双选两条序列", () => {
  const channelOf = (first: ActionSequenceConfig, second: ActionSequenceConfig, objects: typeof objectOf) =>
    createChannelTransitionDraft(
      { programId: "p", chapterId: "c", channelIndex: 0 },
      {
        entries: [first, second].map((source, index) => ({ source, reverse: false, entryId: `e${index}` })),
        chapter: { type: "chapter", id: "c", name: "序章" }, saved: [],
      },
      objects,
    );

  it("当作只有一段的通道过渡：默认与通道一致，生成的序列与预览同一时长和曲线", () => {
    const first = single(1, { 1: { v1: 0 }, 2: { v1: 0 } });
    const second = action(2, { 1: { v1: 40 }, 2: { v1: 10 } });
    const draft = createPairTransitionDraft(first, second, objectOf);
    const channel = channelOf(first, second, objectOf);
    expect(draft).toMatchObject({ pair: { firstName: "1", secondName: "2" }, index: 0, objectId: 1 });
    expect(draft.intervals).toHaveLength(1);
    expect(draft.intervals[0]!.durationMs).toBe(channel.intervals[0]!.durationMs);
    expect(transitionEditPermission(draft)).toBe("action.edit");
    expect(transitionEditPermission(channel)).toBe("program.edit");
    expect(transitionEditPermission(null)).toBe("action.edit");

    const local = draft.intervals[0]!.sequence;
    const segment = resolveActionSequence(local).segments.find((row) => row.objectId === 1)!;
    const writes = channelDurationWrites(local, segmentDurationWrites(segment, objectOf(1), 8000), objectOf);
    const retimed = retimeSegmentCurves(local, writes);
    if (!retimed.ok) throw new Error(retimed.reason);
    const edited = editChannelInterval(draft, retimed.sequence);
    const composed = composePairTransition(edited, createEmptySequence(9), objectOf);
    if (!composed.ok) throw new Error(composed.reason);
    expect(composed.sequence).toMatchObject({ id: 9 });
    expect(composed.sequence.blocks).toMatchObject([
      { kind: "sequence-ref", sequenceId: 1, atMs: 0 },
      { kind: "sequence-ref", sequenceId: 2, atMs: 8000 },
    ]);
    const segments = resolveActionSequence(composed.sequence).segments;
    for (const object of edited.intervals[0]!.objects) {
      expect(segments.find((row) => row.objectId === object.objectId)).toMatchObject({
        startMs: 0, endMs: 8000, settings: { profiles: { v1: object.profiles.v1 } },
      });
    }
  });

  it("转台走短弧，生成为序列和通道里运行时一样", () => {
    const turntable = (id: number): ControlledObject => ({
      ...objectOf(id), controlType: "continuousRotation", rangeByAxis: { v1: { min: 0, max: 360 } },
    });
    const first = action(1, { 5: { v1: 350 } });
    const second = action(2, { 5: { v1: 10 } });
    const pair = createPairTransitionDraft(first, second, turntable).intervals[0]!;
    const channel = channelOf(first, second, turntable).intervals[0]!;
    for (const interval of [pair, channel]) {
      expect(interval.objects[0]).toMatchObject({ from: { v1: 350 }, to: { v1: 370 } });
    }
    expect(pair.durationMs).toBe(channel.durationMs);
  });
});
