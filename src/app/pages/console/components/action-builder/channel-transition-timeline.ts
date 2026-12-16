import {
  resolveActionSequence,
  type ResolvedActionSequence,
  type ResolvedPosePoint,
} from "@/app/project/action-sequence/resolve-sequence";
import { sequenceObjectIds } from "@/app/project/action-sequence/sequence-object-ids";
import type { ActionSequenceConfig, SequenceRefBlock } from "@/app/project/action-sequence/types";
import type { ChannelTransitionDraft } from "./channel-transition-draft";
import { blockSpanMs } from "./timeline/timeline-snap";

/** 轨道只读，引用直接借用来源内容，无需为每次出场复制一整份动作。 */
function sourceBar(source: ActionSequenceConfig) {
  const { id, name, trajectoryMode, blocks, segments } = source;
  return {
    sequenceId: id,
    durationMs: blocks.reduce((end, block) => Math.max(end, blockSpanMs(block).endMs), 0),
    orderedObjectIds: [...sequenceObjectIds(source)].sort((a, b) => a - b),
    content: { name, trajectoryMode, blocks, segments },
  };
}

/**
 * 原生轨道的只读投影。仅平移每对条目自己的端点和区间，不能重新解析整条通道，
 * 否则会跨过缺席的模型连线，也会把同位的零秒交界当成重叠位姿。
 */
export function channelTransitionTimeline(
  entries: ChannelTransitionDraft["entries"],
  intervals: ChannelTransitionDraft["intervals"],
) {
  const bars = new Map<ActionSequenceConfig, ReturnType<typeof sourceBar>>();
  const blocks: SequenceRefBlock[] = [];
  const starts: number[] = [];
  const sequence: ActionSequenceConfig = {
    id: -1, name: "通道过渡", trajectoryMode: true, blocks, segments: [],
  };
  const resolved: ResolvedActionSequence = {
    id: sequence.id, totalMs: 0, commands: [], segments: [], poses: [],
    initialPoseByObject: new Map(), posesByObject: new Map(),
  };

  for (const [index, { entryId, source, reverse }] of entries.entries()) {
    const bar = bars.get(source) ?? sourceBar(source);
    bars.set(source, bar);
    blocks.push({
      ...bar, kind: "sequence-ref", id: entryId, atMs: resolved.totalMs,
      ...(reverse && { label: `${source.name} · 反向` }),
    });
    resolved.totalMs += bar.durationMs;
    const interval = intervals[index];
    const next = entries[index + 1];
    if (!interval || !next) continue;
    const start = resolved.totalMs;
    starts.push(start);
    resolved.totalMs += interval.durationMs;
    if (interval.durationMs === 0) continue;

    const local = resolveActionSequence(interval.sequence);
    // 各区间的局部端点 ID 可以相同，选中时需按出场条目和模型精确区分。
    const ref = (id: string) => `${index}:${id}`;
    for (const point of local.poses) {
      const shifted: ResolvedPosePoint = {
        ...point, atMs: start + point.atMs, sourceRef: ref(point.sourceRef),
        sourceKind: "sequence-ref", sourceBlockId: point.atMs === 0 ? entryId : next.entryId, editable: false,
      };
      resolved.poses.push(shifted);
      const row = resolved.posesByObject.get(point.objectId);
      if (row) row.push(shifted);
      else {
        resolved.posesByObject.set(point.objectId, [shifted]);
        resolved.initialPoseByObject.set(point.objectId, shifted);
      }
    }
    for (const segment of local.segments) {
      resolved.segments.push({
        ...segment, key: ref(segment.key), fromRef: ref(segment.fromRef), toRef: ref(segment.toRef),
        startMs: start + segment.startMs, endMs: start + segment.endMs, axes: undefined,
      });
    }
  }
  return { sequence, resolved, starts };
}
