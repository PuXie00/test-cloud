import { useMemo } from "react";
import { ENABLED_VIRTUAL_AXES_BY_CONTROL_TYPE } from "@/app/project/configuration-rules";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import type { ModelPose } from "@/app/project/action-sequence/types";
import { collisionPreviewPoses } from "../components/action-builder/collision-preview";
import { useActionBuilder } from "../components/action-builder/use-action-builder";
import { useControlledObjects } from "../hooks/use-controlled-objects";
import { useProjectStore } from "../hooks/use-project-store";
import { mergeHoldPoses, pinLiveAxes, resolveLivePoses } from "./resolve-live-poses";
import { resolvePreviewPoses } from "./resolve-preview-poses";

export const useActionPreviewFrame = () => {
  const { dockMode, sequence, cursorMs, liveMode, collisionPreview, collisionObjectIds, inspectingCollision, posePreview } = useActionBuilder();
  const { snapshots } = useControlledObjects();
  const { objects } = useProjectStore();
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

  const previewPoses = useMemo(
    () => resolvePreviewPoses({ dockMode, sequence, cursorMs, virtualAxisObjectIds }),
    [dockMode, sequence, cursorMs, virtualAxisObjectIds],
  );

  const livePoses = useMemo(
    () =>
      resolveLivePoses(
        snapshots.map((snapshot) => ({
          id: snapshot.descriptor.id,
          positions: snapshot.positions ?? snapshot.lastPositions ?? null,
        })),
        virtualAxisObjectIds,
      ),
    [snapshots, virtualAxisObjectIds],
  );

  const uncontrolledByObject = useMemo(() => {
    if (dockMode !== "sequence" || !sequence) return null;
    try {
      return resolveActionSequence(sequence).uncontrolledAxesByObject ?? null;
    } catch {
      return null;
    }
  }, [dockMode, sequence]);

  const inspectionBase = collisionPreview && (inspectingCollision || collisionObjectIds.length > 0)
    ? collisionPreview.basePoses : null;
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

  const basePoses = useMemo(
    () => mergeHoldPoses(sequencePoses, livePoses, showLivePose),
    [sequencePoses, livePoses, showLivePose],
  );
  const previewValues = showLivePose ? undefined : posePreview?.values;
  const poses = useMemo(() => {
    if (!previewValues?.size) return basePoses;
    const combined = new Map(basePoses);
    for (const [id, values] of previewValues) {
      const base = basePoses.get(id) ?? livePoses.get(id) ?? { v1: 0, v2: 0, v3: 0 };
      combined.set(id, {
        v1: values.v1 ?? base.v1,
        v2: values.v2 ?? base.v2,
        v3: values.v3 ?? base.v3,
      });
    }
    return combined;
  }, [basePoses, livePoses, previewValues]);

  return { poses, basePoses, livePoses, previewValues };
};

export const useActionPreviewPoses = (): Map<number, ModelPose> => useActionPreviewFrame().poses;
