import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useConsoleNav } from "../hooks/use-console-nav";
import { useProjectStore } from "../hooks/use-project-store";
import { useSequencePreview } from "../hooks/use-sequence-preview";
import { sampleSequencePaths } from "../hooks/sequence-preview";
import { previewPosesAtCursor, transitionPathSamples } from "../hooks/sequence-preview-timeline";
import { useControlledObjects } from "../hooks/use-controlled-objects";
import type { SequencePreviewPath } from "@/app/viz3d/state/SequencePreviewController";
import { livePoseSources, resolveLivePoses } from "./resolve-live-poses";
import { useSceneCoupling } from "./use-scene-coupling";
import { useViz3DReadyVersion } from "./use-viz3d-ready-version";
import { useViz3DContext } from "./Viz3DProvider";

export const Viz3DSequencePreviewSync = () => {
  const engine = useViz3DContext();
  const engineReadyVersion = useViz3DReadyVersion(engine);
  const { objects } = useProjectStore();
  const { snapshots } = useControlledObjects();
  const { activeNav } = useConsoleNav();
  const { sequenceId, cursorMs, resolved, timeline } = useSequencePreview();
  const previewing =
    (activeNav === "control" || activeNav === "sequences") &&
    sequenceId !== null && resolved !== null && timeline !== null;
  const programSequence = previewing && activeNav === "control" ? resolved : null;
  const program = useMemo<SequencePreviewPath[]>(() => {
    if (!programSequence) return [];
    return [...sampleSequencePaths(programSequence)].map(([objectId, samples]) => ({
      objectId: String(objectId),
      poses: samples.map((sample) => sample.pose),
    }));
  }, [programSequence]);
  const transitionPlan = programSequence ? timeline?.plan : null;
  const paths = useMemo<SequencePreviewPath[]>(() => {
    if (!transitionPlan) return program;
    const transition = [...transitionPathSamples(transitionPlan)].map(([objectId, poses]) => ({
      key: `${objectId}:transition`,
      objectId: String(objectId),
      poses,
      tone: "transition" as const,
    }));
    return [...program, ...transition];
  }, [program, transitionPlan]);
  const previewedIdsRef = useRef<number[]>([]);
  const snapshotsRef = useRef(snapshots);
  snapshotsRef.current = snapshots;
  const { uncoupledIds } = useSceneCoupling();
  const uncoupledIdsRef = useRef(uncoupledIds);
  uncoupledIdsRef.current = uncoupledIds;

  const restoreLivePoses = useCallback(
    (memberIds: readonly number[]) => {
      if (memberIds.length === 0) return;
      const live = resolveLivePoses(
        livePoseSources(snapshotsRef.current, uncoupledIdsRef.current),
        new Set(memberIds),
      );
      for (const [objectId, pose] of live) {
        engine.applyVirtualAxisPose(String(objectId), pose);
      }
    },
    [engine],
  );

  // 异步模型加载会让 Viz3DObjectSync 重建物体，暂停时也要重放当前预览。
  const [modelVersion, setModelVersion] = useState(0);
  useEffect(() => {
    if (!previewing) return;
    const handleLoaded = ({ ok, id }: { ok: boolean; id: string }) => {
      if (ok && objects.some((object) => object.modelId === id)) {
        setModelVersion((version) => version + 1);
      }
    };
    engine.events.on("modelLoaded", handleLoaded);
    return () => engine.events.off("modelLoaded", handleLoaded);
  }, [engine, previewing, objects]);

  // setSequencePreview 会重建整条线的顶点缓冲。播放、拖动进度时只推当前姿态。
  useEffect(() => {
    if (previewing) engine.setSequencePreview({ paths });
    else engine.clearSequencePreview();
  }, [engine, previewing, paths, objects, engineReadyVersion, modelVersion]);

  useEffect(() => {
    if (!previewing || !resolved || !timeline) {
      restoreLivePoses(previewedIdsRef.current);
      previewedIdsRef.current = [];
      return;
    }
    const poses = previewPosesAtCursor(resolved, timeline, cursorMs);
    const nextIds = [...poses.keys()];
    const dropped = previewedIdsRef.current.filter((id) => !poses.has(id));
    restoreLivePoses(dropped);
    for (const [objectId, pose] of poses) {
      engine.applyVirtualAxisPose(String(objectId), pose);
    }
    previewedIdsRef.current = nextIds;
  }, [engine, previewing, activeNav, resolved, timeline, cursorMs, restoreLivePoses, objects, engineReadyVersion, modelVersion]);

  useEffect(
    () => () => {
      engine.clearSequencePreview();
      restoreLivePoses(previewedIdsRef.current);
      previewedIdsRef.current = [];
    },
    [engine, restoreLivePoses],
  );

  return null;
};
