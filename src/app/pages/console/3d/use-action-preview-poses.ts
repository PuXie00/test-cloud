import { useMemo, useRef } from "react";
import { ENABLED_VIRTUAL_AXES_BY_CONTROL_TYPE } from "@/app/project/configuration-rules";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import { singleFrameTargets } from "@/app/project/action-sequence/single-frame";
import { departsSeparately } from "@/app/project/action-sequence/single-frame-shape";
import type { ActionSequenceConfig, ModelPose } from "@/app/project/action-sequence/types";
import type { VirtualAxisValues } from "@/app/project/project-document-types";
import { collisionPreviewPoses } from "../components/action-builder/collision-preview";
import { usePoseEdit } from "../components/action-builder/pose-edit-store";
import { selectedPosesInView } from "../components/action-builder/pose-handle-targets";
import { selectionBlockIds } from "../components/action-builder/sequence-selection";
import { useActionBuilder } from "../components/action-builder/use-action-builder";
import { useControlledObjects } from "../hooks/use-controlled-objects";
import { useProjectStore } from "../hooks/use-project-store";
import { useReferencePreview, useSingleFrameEstimate } from "../hooks/use-single-frame-estimate";
import { livePoseSources, mergeHoldPoses, pinLiveAxes, resolveLivePoses } from "./resolve-live-poses";
import { resolvePreviewPoses } from "./resolve-preview-poses";
import { useSceneCoupling } from "./use-scene-coupling";

/** 这几台换成给的值，没给的轴照旧 */
const withValues = (
  poses: ReadonlyMap<number, ModelPose>,
  values: Iterable<readonly [number, VirtualAxisValues]>,
  livePoses: ReadonlyMap<number, ModelPose>,
): Map<number, ModelPose> => {
  const next = new Map(poses);
  for (const [id, { v1, v2, v3 }] of values) {
    const base = poses.get(id) ?? livePoses.get(id) ?? { v1: 0, v2: 0, v3: 0 };
    next.set(id, { v1: v1 ?? base.v1, v2: v2 ?? base.v2, v3: v3 ?? base.v3 });
  }
  return next;
};

export const useActionPreviewFrame = () => {
  const { dockMode, sequence: draft, savedSequence, cursorMs, liveMode, collisionPreview, collisionObjectIds, inspectingCollision,
    posePreview, selection, timelinePlaying } = useActionBuilder();
  const trial = usePoseEdit((state) => state.trial);
  // 看已保存的那版：整条动作换过去，游标、播放照旧
  const comparing = usePoseEdit((state) => state.comparing) && Boolean(savedSequence);
  const sequence = comparing ? savedSequence : draft;
  const { snapshots } = useControlledObjects();
  const { objects } = useProjectStore();
  const { uncoupledIds } = useSceneCoupling();
  // 「当前位置」开着（不管在哪个页签）
  const showLivePose = liveMode;

  const virtualAxisObjectIds = useMemo(
    () =>
      new Set(
        objects
          .filter((object) => ENABLED_VIRTUAL_AXES_BY_CONTROL_TYPE[object.controlType].length > 0)
          .map((object) => object.id),
      ),
    [objects],
  );

  // 播放停下时画面停在那一刻，挪了游标或改了内容才回到编排时的样子
  const played = useRef<{ sequence: ActionSequenceConfig | null; cursorMs: number } | null>(null);
  if (timelinePlaying) played.current = { sequence, cursorMs };
  else if (played.current?.sequence !== sequence || played.current?.cursorMs !== cursorMs) played.current = null;
  const replaying = played.current !== null;
  // 单帧从设备现在的位置出发，各台按自己的时刻走。编排时全部同一时刻的不按时刻画，一直停在位姿上：
  // 多帧刚编了第一个位姿也是这样，挪游标去编第二个时模型不能跑到半路上
  const inspectionBase = collisionPreview && (inspectingCollision || collisionObjectIds.length > 0)
    ? collisionPreview.basePoses : null;
  const active = dockMode === "sequence" ? sequence : null;
  const estimate = useSingleFrameEstimate(active, inspectionBase);
  const expanded = useReferencePreview(active, inspectionBase);
  const motion = expanded ? (expanded.status === "ready" ? expanded.sequence : null) : sequence;
  const estimatedRun = estimate?.status === "ready" && sequence && (replaying || departsSeparately(sequence)) ? estimate.run : null;
  // 选中的位姿在编排时直接显示，不显示它出发前的样子
  const editedTargets = useMemo(() => {
    if (!estimatedRun || !sequence || replaying) return null;
    const selected = new Set(selectionBlockIds(selection));
    return selected.size > 0 ? singleFrameTargets(sequence).filter((target) => selected.has(target.blockId)) : null;
  }, [estimatedRun, sequence, selection, replaying]);
  const previewPoses = useMemo(() => {
    const poses = resolvePreviewPoses({ dockMode, sequence: estimatedRun?.sequence ?? motion, cursorMs, virtualAxisObjectIds });
    if (!editedTargets?.length) return poses;
    const shown = new Map(poses);
    for (const { objectId, pose } of editedTargets) {
      const base = shown.get(objectId);
      if (base) shown.set(objectId, { ...base, ...pose });
    }
    return shown;
  }, [dockMode, motion, estimatedRun, editedTargets, cursorMs, virtualAxisObjectIds]);

  const livePoses = useMemo(
    () => resolveLivePoses(livePoseSources(snapshots, uncoupledIds), virtualAxisObjectIds),
    [snapshots, uncoupledIds, virtualAxisObjectIds],
  );

  const uncontrolledByObject = useMemo(() => {
    if (dockMode !== "sequence" || !motion) return null;
    try {
      return resolveActionSequence(motion).uncontrolledAxesByObject ?? null;
    } catch {
      return null;
    }
  }, [dockMode, motion]);

  const sequencePoses = useMemo(() => {
    if (inspectionBase) return collisionPreviewPoses(previewPoses, uncontrolledByObject, inspectionBase);
    const pinned = pinLiveAxes(previewPoses, uncontrolledByObject, livePoses);
    if (!sequence || !collisionPreview) return pinned;
    // 离开碰撞区间后，还原未编入序列的物体本次实时姿态。
    const restored = new Map(pinned);
    for (const [id, pose] of livePoses) {
      if (!restored.has(id)) restored.set(id, pose);
    }
    return restored;
  }, [previewPoses, uncontrolledByObject, livePoses, inspectionBase, sequence, collisionPreview]);

  // 错峰的一下按选着的位姿画：后排刚到时前排已经往下一处走了，看不出这一下摆成什么样
  const pickedPoses = useMemo(
    () => (sequence && !replaying && !showLivePose ? selectedPosesInView(sequence, selection, cursorMs) : []),
    [sequence, selection, cursorMs, replaying, showLivePose],
  );
  const basePoses = useMemo(() => {
    const merged = mergeHoldPoses(sequencePoses, livePoses, showLivePose);
    return pickedPoses.length === 0
      ? merged
      : withValues(merged, pickedPoses.map((block) => [block.objectId, block.pose] as const), livePoses);
  }, [sequencePoses, livePoses, showLivePose, pickedPoses]);
  const previewValues = showLivePose || comparing ? undefined : posePreview?.values;
  // 拖着小图、指着造型时，3D 先画试出来的样子
  const tried = showLivePose || comparing ? null : trial;
  const poses = useMemo(
    () => (tried ? withValues(basePoses, tried, livePoses) : previewValues?.size ? withValues(basePoses, previewValues, livePoses) : basePoses),
    [basePoses, livePoses, previewValues, tried],
  );

  return { poses, basePoses, livePoses, previewValues };
};

export const useActionPreviewPoses = (): Map<number, ModelPose> => useActionPreviewFrame().poses;
