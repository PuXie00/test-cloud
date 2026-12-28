import type { ProjectSetup } from "../project-document-types";
import { roundProjectCoordinate } from "../project-quantity";
import { sequenceObjectIds } from "./sequence-object-ids";
import { planSingleFrame } from "./single-frame";
import type { ActionSequenceConfig, KeyframePose } from "./types";

/** 编辑时允许从安装姿态预览。碰撞扫描的起点必须有依据，缺失值留给规划器报错。 */
export const previewStartPoses = (
  sequence: ActionSequenceConfig, setup: ProjectSetup, poses: ReadonlyMap<number, KeyframePose>,
  allowInstallPose: boolean,
): Map<number, KeyframePose> => {
  const ids = sequenceObjectIds(sequence);
  const starts = new Map<number, KeyframePose>();
  for (const object of setup.controlledObjects) {
    if (!ids.has(object.id)) continue;
    const pose: KeyframePose = {};
    for (const axis of object.enabledVirtualAxes) {
      const value = poses.get(object.id)?.[axis];
      if (value !== undefined && Number.isFinite(value)) pose[axis] = roundProjectCoordinate(value);
      else if (allowInstallPose) pose[axis] = 0;
    }
    starts.set(object.id, pose);
  }
  return starts;
};

export const singleFramePreviewMotion = (
  sequence: ActionSequenceConfig, setup: ProjectSetup, poses: ReadonlyMap<number, KeyframePose>,
  allowInstallPose: boolean,
): ActionSequenceConfig | { error: string } => {
  const plan = planSingleFrame({
    sequence, objects: setup.controlledObjects, motors: setup.motors,
    livePoses: previewStartPoses(sequence, setup, poses, allowInstallPose),
  });
  if (plan.status === "error") return { error: plan.message };
  return plan.status === "ready" ? plan.run.sequence : sequence;
};
