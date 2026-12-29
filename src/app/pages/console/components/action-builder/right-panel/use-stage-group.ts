import { useMemo } from "react";
import { resolvePreset } from "@/app/project/action-sequence/preset-registry";
import type { ActionSequenceConfig, TimelineBlock } from "@/app/project/action-sequence/types";
import type { SceneGroupConfig } from "@/app/project/project-document-types";
import type { StagePoint } from "../stage-points";
import { curveRowObjectIds } from "../timeline/curve-data";
import { poseMoments, type PoseMoment } from "../timeline/pose-moments";
import { blockObjectIds } from "../timeline/timeline-snap";
import { trackGroups, type TrackGroup } from "../timeline/track-groups";
import { useActionBuilder } from "../use-action-builder";
import type { BatchEdit } from "../use-batch-edit";
import { useProjectSetup } from "../use-project-setup";

/** 少于这么多台不画小图 */
const MIN_MEMBERS = 3;
const NO_GROUPS: readonly SceneGroupConfig[] = [];

export const useSavedGroups = (): readonly SceneGroupConfig[] =>
  useProjectSetup()?.scene?.groups ?? NO_GROUPS;

/** 这条动作里的模型怎么分组，和时间轴的行一致 */
export const useSequenceGroups = (sequence: ActionSequenceConfig): TrackGroup[] => {
  const { getTimelineObject } = useActionBuilder();
  const saved = useSavedGroups();
  return useMemo(() => {
    const ids = curveRowObjectIds(sequence);
    const objects = ids.flatMap((id) => getTimelineObject(id) ?? []);
    return trackGroups(ids, new Map(objects.map((object) => [object.id, object])), saved);
  }, [sequence, getTimelineObject, saved]);
};

/** box：方的模型（屏、台板）在小图上画成方块，其余画成圆 */
export type StageMember = StagePoint & { box: boolean };

export type StageGroup = {
  group: TrackGroup;
  /** 选着的是这组的哪几下 */
  moments: PoseMoment[];
  members: StageMember[];
  /** 每台在这几下离台多高 */
  heights: ReadonlyMap<number, number[]>;
  /** 每台在这一下几时到 */
  atMsOf: ReadonlyMap<number, number>;
};

/** 这些块里各台的升降值：静态预设按展开后的算 */
export const liftValuesOf = (blocks: readonly TimelineBlock[]): { objectId: number; value: number }[] =>
  blocks.flatMap((block) => {
    if (block.kind === "pose") return block.pose.v1 === undefined ? [] : [{ objectId: block.objectId, value: block.pose.v1 }];
    if (block.kind !== "static-preset") return [];
    try {
      return resolvePreset(block).map((point) => ({ objectId: point.objectId, value: point.pose.v1 }));
    } catch {
      return [];
    }
  });

/** 小图画哪一组：选中的都在同一组、这组有三台以上才画 */
export const useStageGroup = (
  sequence: ActionSequenceConfig,
  blocks: readonly TimelineBlock[],
  { context, pointOf }: Pick<BatchEdit, "context" | "pointOf">,
): StageGroup | null => {
  const groups = useSequenceGroups(sequence);
  const objects = useProjectSetup()?.controlledObjects;
  return useMemo(() => {
    const boxes = new Set(objects?.filter((object) => object.shapePreset === "cube").map((object) => object.id));
    const owners = [...new Set(blocks.flatMap(blockObjectIds))];
    const group = groups.find((item) => owners.every((id) => item.objectIds.includes(id)));
    if (!group || owners.length === 0) return null;
    const members = group.objectIds.flatMap((id) => {
      const point = pointOf(id);
      return point ? [{ ...point, box: boxes.has(id) }] : [];
    });
    if (members.length < MIN_MEMBERS) return null;

    const picked = new Set(blocks.map((block) => block.id));
    const moments = poseMoments(sequence, group.objectIds).filter((moment) =>
      moment.blocks.some((block) => picked.has(block.id)),
    );
    const blockById = new Map(sequence.blocks.map((block) => [block.id, block]));
    const heights = new Map<number, number[]>();
    const atMsOf = new Map<number, number>();
    const memberIds = new Set(group.objectIds);
    for (const item of moments.flatMap((moment) => moment.blocks)) {
      for (const id of item.objectIds) atMsOf.set(id, item.atMs);
      const block = blockById.get(item.id);
      for (const { objectId, value } of block ? liftValuesOf([block]) : []) {
        const sign = context.liftSign(objectId);
        if (sign === undefined || !memberIds.has(objectId)) continue;
        heights.set(objectId, [...(heights.get(objectId) ?? []), context.baseHeight(objectId) + sign * value]);
      }
    }
    return { group, moments, members, heights, atMsOf };
  }, [sequence, blocks, groups, objects, context, pointOf]);
};
