import { useCallback } from "react";
import type { ActionSequenceConfig, TimelineBlock } from "@/app/project/action-sequence/types";
import { poseMoments } from "../timeline/pose-moments";
import { curveRowObjectIds } from "../timeline/curve-data";
import { formatTime } from "../timeline/timeline-data";
import { blockSpanMs } from "../timeline/timeline-snap";
import { useActionBuilder } from "../use-action-builder";
import { useSavedGroups, useSequenceGroups } from "./use-stage-group";

export const spanText = (startMs: number, endMs: number): string =>
  `${startMs === endMs ? formatTime(startMs) : `${formatTime(startMs)}–${formatTime(endMs)}`} s`;

/** 这几台叫什么：一台写名字，存过的分组写它的名字，几组的连着写 */
export const useWho = (sequence: ActionSequenceConfig): ((objectIds: readonly number[]) => string) => {
  const { getTimelineObject } = useActionBuilder();
  const saved = useSavedGroups();
  const groups = useSequenceGroups(sequence);
  return useCallback(
    (objectIds) => {
      if (objectIds.length === 1) return getTimelineObject(objectIds[0]!)?.name ?? `模型 ${objectIds[0]}`;
      const exact = saved.find(
        (group) => group.objectIds.length === objectIds.length && group.objectIds.every((id) => objectIds.includes(id)),
      );
      const names = groups.filter((group) => group.objectIds.some((id) => objectIds.includes(id))).map((group) => group.name);
      const whole = objectIds.length === curveRowObjectIds(sequence).length && names.length > 1;
      return `${exact?.name ?? (whole ? "全部" : names.join("、"))} ${objectIds.length} 台`;
    },
    [getTimelineObject, saved, groups, sequence],
  );
};

/** 选着的是什么时候：标记名和时刻；选了好几下写几个时刻，选全了写全程 */
export const whenText = (
  sequence: ActionSequenceConfig,
  objectIds: readonly number[],
  blocks: readonly TimelineBlock[],
): string => {
  const timed = blocks.filter((block) => block.kind !== "instruction");
  if (timed.length === 0) return "";
  const picked = new Set(blocks.map((block) => block.id));
  const moments = poseMoments(sequence, objectIds);
  const hit = moments.filter((moment) => moment.blocks.some((block) => picked.has(block.id)));
  if (hit.length > 1) return hit.length === moments.length ? "全程" : `${hit.length} 个时刻`;
  const spans = timed.map(blockSpanMs);
  const at = spanText(Math.min(...spans.map((span) => span.startMs)), Math.max(...spans.map((span) => span.endMs)));
  const name = hit[0]?.name;
  return name ? `${name} ${at}` : at;
};
