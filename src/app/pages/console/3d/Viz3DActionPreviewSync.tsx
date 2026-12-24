import { useEffect, useRef } from "react";
import { useConsoleNav } from "../hooks/use-console-nav";
import { useSequencePreview } from "../hooks/use-sequence-preview";
import { useActionPreviewFrame } from "./use-action-preview-poses";
import { useSceneCoupling } from "./use-scene-coupling";
import { useViz3DContext } from "./Viz3DProvider";

export const Viz3DActionPreviewSync = () => {
  const engine = useViz3DContext();
  const { activeNav } = useConsoleNav();
  const { sequenceId: programPreviewId, resolved: programSequence, timeline: programTimeline } = useSequencePreview();
  const { poses, basePoses, livePoses, previewValues } = useActionPreviewFrame();
  const { alarmedMotorIds } = useSceneCoupling();
  const trialObjectIds = useRef<readonly number[]>([]);
  const livePosesRef = useRef(livePoses);
  livePosesRef.current = livePoses;

  // 电机报警、恢复时（alarmedMotorIds）吊点跟着露出、收起；物体配置一更新姿态就回到安装位，要接着摆回来
  useEffect(() => {
    const actionPoses = activeNav === "sequences" && programPreviewId === null ? poses : undefined;
    const programPreviewing = programPreviewId !== null && programTimeline &&
      (activeNav === "sequences" || activeNav === "control");

    for (const id of trialObjectIds.current) {
      if (actionPoses?.has(id)) continue;
      // 节目预览负责它的参与物体，其他试调物体仍需还原。
      if (programPreviewing && (
        programSequence?.posesByObject.has(id) ||
        programTimeline.plan?.members.some((member) => member.objectId === id && member.axes.length > 0)
      )) continue;
      const pose = (activeNav === "sequences" ? basePoses.get(id) : undefined) ?? livePosesRef.current.get(id);
      if (pose) engine.applyVirtualAxisPose(String(id), pose);
    }
    for (const [id, pose] of actionPoses ?? []) engine.applyVirtualAxisPose(String(id), pose);
    trialObjectIds.current = actionPoses && previewValues ? [...previewValues.keys()] : [];
  }, [activeNav, programPreviewId, programSequence, programTimeline, poses, basePoses, previewValues, engine, alarmedMotorIds]);

  return null;
};
