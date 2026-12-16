import { describe, expect, it } from "vitest";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import type { ActionSequenceConfig, KeyframePose } from "@/app/project/action-sequence/types";
import {
  channelDurationWrites, createChannelTransitionDraft, editChannelInterval, resetChannelInterval,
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
  id, name: String(id), trajectoryMode: true, segments: [],
  blocks: Object.entries(poses).map(([key, pose]) => ({
    kind: "pose", objectId: Number(key), atMs: 0, pose, id: key,
  })),
});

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
});
