import { useCallback, useMemo, useRef } from "react";
import { decodeControlType } from "@/app/project/control-type-code";
import { objectWorldPose } from "@/app/project/object-mount";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import type { ControlledObjectConfig } from "@/app/project/project-document-types";
import type { BatchContext, BatchResult } from "./batch-ops";
import { toastBatchResult } from "./batch-result-toast";
import { mirroredTilt, type MirrorMount } from "./mirror-pose";
import { resolveEnabledAxes } from "./motion-profile/motion-profile-status";
import {
  batchKey, followersFor, rememberEdit, repeatableOps, usePoseEditStore, type BatchOp, type EditedBatch,
} from "./pose-edit-store";
import { createPoseEditOps, type PoseEditOps } from "./pose-edit-ops";
import { stagePointOf, type StagePoint } from "./stage-points";
import { blockObjectIds } from "./timeline/timeline-snap";
import { useActionBuilder } from "./use-action-builder";
import { useProjectSetup } from "./use-project-setup";
import { axisRowsOf, type AxisRow } from "./virtual-axis-edit";

type StageObject = { point: StagePoint; baseHeight: number; mount: MirrorMount };

const NO_OBJECTS: readonly ControlledObjectConfig[] = [];

const stageObjectsOf = (objects: readonly ControlledObjectConfig[]): Map<number, StageObject> =>
  new Map(
    objects.map((object) => {
      const world = objectWorldPose(objects, object.id);
      const position = world?.position ?? object.position;
      return [
        object.id,
        {
          point: stagePointOf(object.id, position),
          baseHeight: position.y,
          mount: {
            controlType: decodeControlType(object.controlType),
            yawDeg: (world?.rotation ?? object.rotation).y,
            tiltInitDeg: object.initialTiltDirection ?? 0,
          },
        },
      ];
    }),
  );

export type BatchEdit = {
  ops: PoseEditOps;
  context: BatchContext;
  pointOf: (objectId: number) => StagePoint | undefined;
  rowsOf: (objectIds: readonly number[]) => AxisRow[];
  /** 改一处，记一步撤销，留着照样再做。返回改没改 */
  commit: (op: BatchOp, blockIds: readonly string[], limitText?: string) => boolean;
  /** 拖动中：每次都从开始那一刻算，松手调 endLive */
  live: (op: BatchOp, blockIds: readonly string[]) => void;
  endLive: () => void;
  /** 把上一批做过的照样再做一遍 */
  repeat: (blockIds: readonly string[]) => void;
};

/** 一批位姿一起改：时间轴拖动、右侧面板、小图都从这里改，“照样改”才记得全 */
export const useBatchEdit = (): BatchEdit => {
  const { sequence, selectedObjectIds, getTimelineObject, handleBatchEdit, handleBatchEditEnd } = useActionBuilder();
  const setup = useProjectSetup();
  const store = usePoseEditStore();
  const objects = setup?.controlledObjects ?? NO_OBJECTS;
  const stage = useMemo(() => stageObjectsOf(objects), [objects]);

  const context = useMemo(
    (): BatchContext => ({
      range: (objectId, axis) => getTimelineObject(objectId)?.rangeByAxis?.[axis],
      liftSign: (objectId) => getTimelineObject(objectId)?.liftSign,
      baseHeight: (objectId) => stage.get(objectId)?.baseHeight ?? 0,
      turnSign: (objectId, axis) => {
        const rotary = getTimelineObject(objectId)?.rotary;
        return rotary?.axis === axis ? rotary.sign : undefined;
      },
    }),
    [getTimelineObject, stage],
  );
  const pointOf = useCallback((objectId: number) => stage.get(objectId)?.point, [stage]);
  const rowsOf = useCallback(
    (objectIds: readonly number[]) =>
      axisRowsOf(
        objectIds.map((objectId) => {
          const object = getTimelineObject(objectId);
          return {
            objectId,
            enabledAxes: resolveEnabledAxes(object?.enabledAxes ?? []),
            controlType: object?.controlType,
            liftSign: object?.liftSign,
          };
        }),
      ),
    [getTimelineObject],
  );
  const ops = useMemo(
    () =>
      createPoseEditOps({
        context,
        pointOf,
        rowKeyOf: (objectId, axis) => rowsOf([objectId]).find((row) => row.axis === axis)?.key,
        mirrored: (pose, fromId, toId, axis) => {
          const from = stage.get(fromId);
          const to = stage.get(toId);
          const [fromSign, toSign] = [context.liftSign(fromId), context.liftSign(toId)];
          // 照高低，不照放绳长度：两台装得高低不同、升降方向相反也对得上
          const levelled =
            from && to && fromSign && toSign && pose.v1 !== undefined
              ? { ...pose, v1: toSign * (from.baseHeight + fromSign * pose.v1 - to.baseHeight) }
              : pose;
          return from && to
            ? mirroredTilt(levelled, from.mount, { ...to.mount, tiltRange: context.range(toId, "v3") }, axis)
            : levelled;
        },
        followers: (current, blockIds) => followersFor(store.get(), current, blockIds),
        setup,
      }),
    [context, pointOf, rowsOf, stage, store, setup],
  );

  // 拖动的监听器一直用按下那一刻的闭包，选中和动作要读最新的
  const latest = useRef({ sequence, selectedObjectIds });
  latest.current = { sequence, selectedObjectIds };
  const nameOf = useCallback((objectId: number) => getTimelineObject(objectId)?.name ?? `模型 ${objectId}`, [getTimelineObject]);

  const batchOf = useCallback((blockIds: readonly string[]): EditedBatch | null => {
    const { sequence: current, selectedObjectIds: selected } = latest.current;
    if (!current) return null;
    const owners = [...new Set(current.blocks.filter((block) => blockIds.includes(block.id)).flatMap(blockObjectIds))];
    // 共用的预设只选着其中几台时，记的也是那几台
    const own = owners.filter((id) => selected.includes(id));
    return { sequenceId: current.id, objectIds: own.length > 0 ? own : owners, blockIds: [...blockIds] };
  }, []);

  const remember = useCallback(
    (op: BatchOp, blockIds: readonly string[], before: ActionSequenceConfig["blocks"]) => {
      const batch = batchOf(blockIds);
      if (batch) store.set(rememberEdit(store.get(), batch, { ...op, before }));
    },
    [batchOf, store],
  );

  /** 跑一处改动；before 是跑之前的块，changed 是真的改到了什么 */
  const attempt = useCallback(
    (run: (current: ActionSequenceConfig) => BatchResult, options?: { live: boolean }) => {
      let before: ActionSequenceConfig["blocks"] = [];
      const result = handleBatchEdit((current) => {
        before = current.blocks;
        try {
          return run(current);
        } catch {
          return { ok: false, reason: "invalid-preset" };
        }
      }, options);
      return { result, before, changed: result.ok && result.sequence.blocks !== before };
    },
    [handleBatchEdit],
  );

  const commit = useCallback(
    (op: BatchOp, blockIds: readonly string[], limitText?: string): boolean => {
      const { result, before, changed } = attempt((current) => op.run(current, blockIds));
      toastBatchResult(result, nameOf, limitText);
      if (changed) remember(op, blockIds, before);
      return changed;
    },
    [attempt, nameOf, remember],
  );

  const running = useRef<{
    op: BatchOp;
    blockIds: readonly string[];
    before: ActionSequenceConfig["blocks"];
    result: Extract<BatchResult, { ok: true }>;
  } | null>(null);
  const live = useCallback(
    (op: BatchOp, blockIds: readonly string[]) => {
      const { result, before } = attempt((current) => op.run(current, blockIds), { live: true });
      // 这一步放不下就停在上一步
      if (result.ok) running.current = { op, blockIds, before, result };
    },
    [attempt],
  );
  const endLive = useCallback(() => {
    handleBatchEditEnd();
    const last = running.current;
    running.current = null;
    if (!last) return;
    toastBatchResult(last.result, nameOf);
    // 拖回原位就是没改
    if (last.result.sequence.blocks !== last.before) remember(last.op, last.blockIds, last.before);
  }, [handleBatchEditEnd, nameOf, remember]);

  const repeat = useCallback(
    (blockIds: readonly string[]) => {
      const state = store.get();
      const batch = batchOf(blockIds);
      if (!state.recent || !batch) return;
      const repeated = repeatableOps(state, blockIds, batch.objectIds.length);
      const { result, changed } = attempt((current) =>
        repeated.reduce<BatchResult>(
          (previous, op) => {
            if (!previous.ok) return previous;
            const next = op.run(previous.sequence, blockIds);
            return next.ok ? { ...next, clamped: [...new Set([...previous.clamped, ...next.clamped])] } : next;
          },
          { ok: true, sequence: current, clamped: [] },
        ),
      );
      toastBatchResult(result, nameOf);
      if (!changed) return;
      store.set({
        ...rememberEdit(state, batch),
        recent: { ...state.recent, repeated: [...state.recent.repeated, batchKey(blockIds)] },
      });
    },
    [attempt, batchOf, nameOf, store],
  );

  return { ops, context, pointOf, rowsOf, commit, live, endLive, repeat };
};
