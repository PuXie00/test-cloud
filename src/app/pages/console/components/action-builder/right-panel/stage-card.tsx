import { useEffect, useMemo, useRef, useState } from "react";
import type { ActionSequenceConfig, TimelineBlock } from "@/app/project/action-sequence/types";
import type { VirtualAxisValues } from "@/app/project/project-document-types";
import { blockStartMs, isPresetBlock } from "../batch-ops";
import { presetLabelOf } from "@/app/project/action-sequence/preset-registry";
import { batchKey, usePoseEdit, usePoseEditStore, type BatchOp } from "../pose-edit-store";
import { alternatePicks, mirrorPartners, type StageOrder } from "../stage-points";
import { blockObjectIds } from "../timeline/timeline-snap";
import { useActionBuilder } from "../use-action-builder";
import type { BatchEdit } from "../use-batch-edit";
import { usePosePick } from "../use-pose-pick";
import { StageMap } from "./stage-map";
import { liftValuesOf, useStageGroup, type StageGroup } from "./use-stage-group";

/** 选着的这些块各属于哪几台；共用的预设只算选着的那几台 */
export const pickedObjectIds = (blocks: readonly TimelineBlock[], selectedObjectIds: readonly number[]): number[] => [
  ...new Set(
    blocks.flatMap((block) => {
      const owners = blockObjectIds(block);
      const own = owners.filter((id) => selectedObjectIds.includes(id));
      return own.length > 0 ? own : owners;
    }),
  ),
];

/** 试出来的样子，给 3D 画：静态预设只有升降 */
const trialValuesOf = (blocks: readonly TimelineBlock[]): Map<number, VirtualAxisValues> => {
  const values = new Map<number, VirtualAxisValues>();
  for (const { objectId, value } of liftValuesOf(blocks)) values.set(objectId, { v1: value });
  for (const block of blocks) if (block.kind === "pose") values.set(block.objectId, { ...block.pose });
  return values;
};

const keyOf = (ids: readonly number[]): string => [...ids].sort((a, b) => a - b).join();

type StageCardProps = {
  sequence: ActionSequenceConfig;
  blocks: readonly TimelineBlock[];
  edit: BatchEdit;
  order: StageOrder | null;
};

/** 选中的都在同一组、这组有三台以上才有小图 */
export const StageCard = (props: StageCardProps) => {
  const stage = useStageGroup(props.sequence, props.blocks, props.edit);
  return stage ? <StageMapCard {...props} stage={stage} /> : null;
};

/** 小图连上批量修改：拖的时候只有小图和 3D 跟着动，松手才写进动作 */
const StageMapCard = ({ sequence, blocks, edit, order, stage: settled }: StageCardProps & { stage: StageGroup }) => {
  const { selectedObjectIds } = useActionBuilder();
  const store = usePoseEditStore();
  const view = usePoseEdit((state) => state.stageView);
  const pickPoses = usePosePick();
  const [trial, setTrial] = useState<{ sequence: ActionSequenceConfig; order?: StageOrder } | null>(null);
  const pending = useRef<{ op: BatchOp; order?: StageOrder } | null>(null);
  // 拖到一半换了别的内容：3D 回到动作里的样子
  useEffect(() => () => store.set({ trial: null }), [store]);

  const blockIds = blocks.map((block) => block.id);
  const triedBlocks = useMemo(() => {
    const ids = new Set(blocks.map((block) => block.id));
    return trial?.sequence.blocks.filter((block) => ids.has(block.id)) ?? blocks;
  }, [trial, blocks]);
  const stage = useStageGroup(trial?.sequence ?? sequence, triedBlocks, edit) ?? settled;
  const { group, moments, members } = stage;
  const selected = pickedObjectIds(blocks, selectedObjectIds).filter((id) => group.objectIds.includes(id));

  const attempt = (op: BatchOp, nextOrder?: StageOrder) => {
    const result = op.run(sequence, blockIds);
    if (!result.ok) return;
    pending.current = { op, order: nextOrder };
    setTrial({ sequence: result.sequence, order: nextOrder });
    if (!nextOrder && moments.length === 1) {
      store.set({ trial: trialValuesOf(result.sequence.blocks.filter((block) => blockIds.includes(block.id))) });
    }
  };
  const finish = (keep: boolean) => {
    const last = pending.current;
    pending.current = null;
    setTrial(null);
    store.set({ trial: null });
    if (!keep || !last) return;
    if (edit.commit(last.op, blockIds) && last.order) store.set({ order: { key: batchKey(blockIds), order: last.order } });
  };

  /** 换人：时刻不变，选着几下就换几下 */
  const choose = (objectIds: readonly number[]) => {
    const who = new Set(objectIds);
    const candidates =
      moments.length > 0
        ? moments.flatMap((moment) => moment.blocks)
        : blocks.map((block) => ({ id: block.id, atMs: blockStartMs(block), objectIds: blockObjectIds(block) }));
    const picked = candidates.filter((block) => block.objectIds.some((id) => who.has(id)));
    if (picked.length === 0) return;
    const partial = sequence.blocks.find(
      (block) =>
        isPresetBlock(block) && picked.some((item) => item.id === block.id) &&
        block.orderedObjectIds.some((id) => !who.has(id)),
    );
    const times = picked.map((block) => block.atMs);
    pickPoses({
      objectIds,
      blockIds: picked.map((block) => block.id),
      focusIds: group.objectIds,
      ...(moments.length === 1 && { cursorMs: Math.max(...times) }),
      shared:
        partial && isPresetBlock(partial)
          ? {
              blockId: partial.id, objectIds: [...objectIds], startMs: Math.min(...times), endMs: Math.max(...times),
              label: partial.label ?? presetLabelOf(partial.presetId),
            }
          : null,
    });
  };

  /** 隔一个：从选着的里面隔着挑；再按换下一种，还是从最初那批里挑 */
  const chooseAlternate = () => {
    const { alternate } = store.get();
    const going = alternate?.result === keyOf(selected) ? alternate : null;
    const base = going?.base ?? (selected.length > 2 ? selected : members.map((point) => point.id));
    const picks = alternatePicks(members.filter((point) => base.includes(point.id)));
    const step = going ? (going.step + 1) % picks.length : 0;
    store.set({ alternate: { base, step, result: keyOf(picks[step]!) } });
    choose(picks[step]!);
  };
  const partners = mirrorPartners(members, "u");

  return (
    <StageMap
      stage={stage}
      blocks={blocks}
      selectedIds={new Set(selected)}
      view={view}
      onViewChange={(stageView) => store.set({ stageView })}
      order={trial?.order ?? order}
      onChoose={choose}
      onAlternate={chooseAlternate}
      withPartners={[...new Set([...selected, ...selected.flatMap((id) => partners.get(id) ?? [])])]}
      onOrderDrag={(next) => attempt(edit.ops.arrange(next), next)}
      onBend={(handle, upMm, axis, peak) => attempt(edit.ops.bend(handle, upMm, axis, peak))}
      onDragEnd={finish}
      onFlatten={() => edit.commit(edit.ops.spread(0), blockIds)}
      onFlip={() => edit.commit(edit.ops.spread(-1), blockIds)}
      onMirror={(kind, axis) => edit.commit(edit.ops.mirror(kind, axis), blockIds)}
    />
  );
};
