import type { ControlType } from "@/app/project/configuration-types";
import type { ActionSequenceConfig, KeyframePose, ModelPose, PoseBlock } from "@/app/project/action-sequence/types";
import type { VirtualAxisId, VirtualAxisValues } from "@/app/project/project-document-types";
import { poseHandleKindsFor, type PoseHandleKind } from "@/app/viz3d/pose-handles/pose-handle-types";
import { selectionBlockIds, type SequenceSelection } from "./sequence-selection";
import { snapTimeMs } from "./timeline/timeline-data";

export const POSE_HANDLE_PRESET_HINT = "游标在预设里，这一刻的位置由预设决定：先拆开预设再拖";
export const POSE_HANDLE_REF_HINT = "游标在引用的序列里：先展开引用再拖";
export const POSE_HANDLE_CONFLICT_HINT = "同一物体选了几个时刻的位姿：只选一个再拖";
export const POSE_HANDLE_PRESET_COMMIT_HINT = "当前时刻由预设控制，请先拆开预设再添加位姿";
export const POSE_HANDLE_REF_COMMIT_HINT = "当前时刻由引用序列控制，请先展开引用再添加位姿";

/** 改的是哪个位姿；blockId 为 null 时在 atMs 加新的 */
export type PoseEditTarget = { blockId: string | null; atMs: number };

/** 3D 手柄对应的物体和时刻；联机时 blockId 是选中的位姿 */
export type PoseHandleEditTarget = PoseEditTarget & {
  objectId: number;
  kinds: PoseHandleKind[];
  /** 拖不了的原因（手柄画成虚的） */
  blockedReason: string | null;
};

export type PoseHandleObjectInfo = {
  controlType?: ControlType;
  enabledAxes?: readonly VirtualAxisId[];
};

/** 这台物体在这一时刻的位姿块 */
export const poseBlockAt = (
  sequence: Pick<ActionSequenceConfig, "blocks">,
  objectId: number,
  atMs: number,
): PoseBlock | undefined =>
  sequence.blocks.find(
    (block): block is PoseBlock => block.kind === "pose" && block.objectId === objectId && block.atMs === atMs,
  );

/** 游标处这些物体的位姿块（3D 里点物体时选中它们） */
export const poseBlocksAtCursor = (
  sequence: Pick<ActionSequenceConfig, "blocks">,
  objectIds: readonly number[],
  cursorMs: number,
): PoseBlock[] => {
  const at = snapTimeMs(cursorMs);
  const ids = new Set(objectIds);
  return sequence.blocks.filter(
    (block): block is PoseBlock => block.kind === "pose" && ids.has(block.objectId) && block.atMs === at,
  );
};

/**
 * 选着的是不是眼前这一下：每台只选了一个位姿，游标在它们到达的这段时间里（错峰的，前排到了、后排还没到也算）。
 * 是的话 3D 就画这些位姿、手柄和队形写回它们；游标挪开了为空，按游标那一刻来。
 */
export const selectedPosesInView = (
  sequence: Pick<ActionSequenceConfig, "blocks">,
  selection: SequenceSelection,
  cursorMs: number,
): PoseBlock[] => {
  const selectedIds = new Set(selectionBlockIds(selection));
  const poses = sequence.blocks.filter((block): block is PoseBlock => block.kind === "pose" && selectedIds.has(block.id));
  const at = snapTimeMs(cursorMs);
  const times = poses.map((block) => block.atMs);
  const onePerObject = new Set(poses.map((block) => block.objectId)).size === poses.length;
  return onePerObject && at >= Math.min(...times) && at <= Math.max(...times) ? poses : [];
};

/** 编排时拖手柄，每台改哪个位姿：选着的就是眼前这一下就改它，否则看游标处的；都没有就在游标处加 */
export const poseTargetsInView = (
  sequence: Pick<ActionSequenceConfig, "blocks">,
  selection: SequenceSelection,
  objectIds: readonly number[],
  cursorMs: number,
): Map<number, PoseEditTarget> => {
  const at = snapTimeMs(cursorMs);
  const inView = new Map(selectedPosesInView(sequence, selection, cursorMs).map((block) => [block.objectId, block]));
  return new Map(objectIds.map((objectId) => {
    const pose = inView.get(objectId) ?? poseBlockAt(sequence, objectId, at);
    return [objectId, { blockId: pose?.id ?? null, atMs: pose?.atMs ?? at }];
  }));
};

/** 修改中的这些台，定下来有几个是改已有的位姿、几个是新加 */
export const countPoseTargets = (targets: ReadonlyMap<number, PoseEditTarget>): { updates: number; adds: number } => {
  const adds = [...targets.values()].filter((target) => target.blockId === null).length;
  return { updates: targets.size - adds, adds };
};

/** 物体离游标最近的位姿（一样近取前面那个）；没有位姿时 undefined */
export const nearestPoseBlock = (
  sequence: Pick<ActionSequenceConfig, "blocks">,
  objectId: number,
  cursorMs: number,
): PoseBlock | undefined => {
  let best: PoseBlock | undefined;
  for (const block of sequence.blocks) {
    if (block.kind !== "pose" || block.objectId !== objectId) continue;
    const distance = Math.abs(block.atMs - cursorMs);
    const bestDistance = best ? Math.abs(best.atMs - cursorMs) : Number.POSITIVE_INFINITY;
    if (distance < bestDistance || (distance === bestDistance && best && block.atMs < best.atMs)) best = block;
  }
  return best;
};

/**
 * 这个物体在当前时刻是否由预设或引用序列控制，区间含两端。
 */
const poseHandleBlockSource = (
  sequence: Pick<ActionSequenceConfig, "blocks">,
  objectId: number,
  atMs: number,
): "preset" | "reference" | null => {
  for (const block of sequence.blocks) {
    if (block.kind === "pose" || block.kind === "instruction") continue;
    if (!block.orderedObjectIds.includes(objectId)) continue;
    if (block.kind === "static-preset" && block.atMs === atMs) return "preset";
    if (block.kind === "dynamic-preset" && block.startMs <= atMs && atMs <= block.endMs) return "preset";
    if (block.kind === "sequence-ref" && block.atMs <= atMs && atMs <= block.atMs + block.durationMs) {
      return "reference";
    }
  }
  return null;
};

export const poseHandleBlockReason = (
  sequence: Pick<ActionSequenceConfig, "blocks">,
  objectId: number,
  atMs: number,
): string | null => {
  const source = poseHandleBlockSource(sequence, objectId, atMs);
  return source === "preset" ? POSE_HANDLE_PRESET_HINT : source === "reference" ? POSE_HANDLE_REF_HINT : null;
};

/** 试调可以预览预设和引用控制的帧，添加位姿时再提示拆开或展开。 */
export const poseHandleCommitBlockReason = (
  sequence: Pick<ActionSequenceConfig, "blocks">,
  objectId: number,
  atMs: number,
): string | null => {
  const source = poseHandleBlockSource(sequence, objectId, atMs);
  return source === "preset" ? POSE_HANDLE_PRESET_COMMIT_HINT : source === "reference" ? POSE_HANDLE_REF_COMMIT_HINT : null;
};

export type PoseHandleTargetInput = {
  sequence: Pick<ActionSequenceConfig, "blocks">;
  selection: SequenceSelection;
  selectedObjectIds: readonly number[];
  cursorMs: number;
  /** 「当前位置」开着：手柄挂在 GO 影子（选中的位姿）上，位姿不必在游标处 */
  liveMode: boolean;
  objectInfo: (objectId: number) => PoseHandleObjectInfo | undefined;
};

/**
 * 已选物体和选中位姿对应的物体都出手柄。普通编程时试调眼前这一下：选着的位姿，或游标帧；
 * 联机时已选位姿的手柄仍挂在该位姿的 GO 影子上。
 */
export const resolvePoseHandleEditTargets = (input: PoseHandleTargetInput): PoseHandleEditTarget[] => {
  const { sequence, selection, selectedObjectIds, cursorMs, liveMode, objectInfo } = input;
  const at = snapTimeMs(cursorMs);
  const selectedIds = new Set(selectionBlockIds(selection));
  const selectedPoses = new Map<number, PoseBlock[]>();
  for (const block of sequence.blocks) {
    if (block.kind !== "pose" || !selectedIds.has(block.id)) continue;
    selectedPoses.set(block.objectId, [...(selectedPoses.get(block.objectId) ?? []), block]);
  }
  const objectIds = [...new Set([...selectedObjectIds, ...selectedPoses.keys()])];
  const inView = liveMode ? null : poseTargetsInView(sequence, selection, objectIds, cursorMs);
  return objectIds.flatMap((objectId): PoseHandleEditTarget[] => {
    const info = objectInfo(objectId);
    if (!info?.controlType) return [];
    const kinds = poseHandleKindsFor(info.controlType, info.enabledAxes);
    if (kinds.length === 0) return [];
    if (inView) return [{ objectId, ...inView.get(objectId)!, kinds, blockedReason: null }];
    const poses = selectedPoses.get(objectId) ?? [];
    if (poses.length > 1) {
      return [{ objectId, blockId: null, atMs: at, kinds, blockedReason: POSE_HANDLE_CONFLICT_HINT }];
    }
    const selected = poses[0];
    if (selected) {
      return [
        {
          objectId,
          blockId: selected.id,
          atMs: selected.atMs,
          kinds,
          blockedReason: null,
        },
      ];
    }
    return [
      {
        objectId,
        blockId: poseBlockAt(sequence, objectId, at)?.id ?? null,
        atMs: at,
        kinds,
        blockedReason: poseHandleBlockReason(sequence, objectId, at),
      },
    ];
  });
};

const ZERO_POSE: ModelPose = { v1: 0, v2: 0, v3: 0 };

const definedAxes = (pose: KeyframePose | undefined): KeyframePose => {
  const result: KeyframePose = {};
  for (const axis of ["v1", "v2", "v3"] as const) {
    const value = pose?.[axis];
    if (value !== undefined && Number.isFinite(value)) result[axis] = value;
  }
  return result;
};

export type PoseHandleStartInput = {
  /** 联机时选中的位姿 */
  block: PoseBlock | undefined;
  liveMode: boolean;
  /** 联机时这台物体的 GO 影子目标 */
  shadow: VirtualAxisValues | undefined;
  /** 3D 里这台物体正在显示的样子（不联机时就是游标处） */
  shown: ModelPose | undefined;
  /** 序列在手柄对应时刻的姿态 */
  evaluated: ModelPose | undefined;
  /** 实时位置 */
  live: ModelPose | null;
};

/**
 * 普通编程从序列在游标处的姿态起拖。联机时以 GO 影子为准。
 */
export const poseHandleStartValues = (input: PoseHandleStartInput): { values: ModelPose; onShadow: boolean } => {
  if (!input.liveMode) {
    const base = input.shown ?? input.evaluated ?? input.live ?? ZERO_POSE;
    return { values: { ...ZERO_POSE, ...definedAxes(base) }, onShadow: false };
  }
  if (input.shadow) {
    return {
      values: { ...ZERO_POSE, ...definedAxes(input.evaluated), ...definedAxes(input.block?.pose), ...definedAxes(input.shadow) },
      onShadow: true,
    };
  }
  const base = input.evaluated ?? input.live ?? ZERO_POSE;
  return { values: { ...ZERO_POSE, ...definedAxes(base), ...definedAxes(input.block?.pose) }, onShadow: false };
};
