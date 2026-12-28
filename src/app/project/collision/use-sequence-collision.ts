import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { isSingleFrame } from "../action-sequence/single-frame-shape";
import { previewStartPoses, singleFramePreviewMotion } from "../action-sequence/single-frame-preview";
import { expandStaggeredRefs, hasStaggeredRefs } from "../action-sequence/single-frame-references";
import type { ActionSequenceConfig, ModelPose } from "../action-sequence/types";
import type { ProjectSetup } from "../project-document-types";
import { CollisionScanScheduler, IDLE } from "./scan-scheduler";
import type { CollisionSaveBatch } from "./types";

type ReadPoses = (includeLast?: boolean) => Map<number, Partial<ModelPose>>;

/** 单帧编排里只有目标，要从设备现在的位置展开后再扫，才看得出途中谁先谁后 */
const requestScan = (
  scheduler: CollisionScanScheduler, sequence: ActionSequenceConfig, setup: ProjectSetup | null, read: ReadPoses, saved: boolean,
) => {
  const single = isSingleFrame(sequence);
  const references = hasStaggeredRefs(sequence);
  const poses = read(single || references);
  let motion: ActionSequenceConfig | { error: string } = sequence;
  if (single && setup) motion = singleFramePreviewMotion(sequence, setup, poses, false);
  if (references && setup) {
    const expanded = expandStaggeredRefs({
      sequence, objects: setup.controlledObjects, motors: setup.motors,
      livePoses: previewStartPoses(sequence, setup, poses, false),
    });
    motion = expanded.status === "ready" ? expanded.sequence : { error: expanded.message };
  }
  scheduler.request(sequence, poses, saved, motion);
};

export function useSequenceCollision(
  sequence: ActionSequenceConfig | null,
  setup: ProjectSetup | null,
  projectKey: string | null,
  paused: boolean,
  readBasePoses: ReadPoses,
  savedBatch: CollisionSaveBatch | null,
) {
  const [, changed] = useReducer(n => n + 1, 0);
  const [modelRevision, setModelRevision] = useState(0);
  const objects = setup?.controlledObjects;
  const scheduler = useMemo(() => projectKey && objects ? new CollisionScanScheduler(objects, changed) : null,
    [projectKey, objects, modelRevision]);
  const read = useRef(readBasePoses);
  read.current = readBasePoses;

  useEffect(() => window.haAPI?.onModelsChanged?.(() => setModelRevision(n => n + 1)), []);
  useLayoutEffect(() => () => scheduler?.dispose(), [scheduler]);
  useLayoutEffect(() => { scheduler?.suspend(paused); }, [scheduler, paused]);
  useLayoutEffect(() => { scheduler?.select(sequence); }, [scheduler, sequence]);

  // A geometry change invalidates results; only a new successful save should initiate work.
  const current = useRef({ projectKey, scheduler, setup });
  current.current = { projectKey, scheduler, setup };
  useEffect(() => {
    const context = current.current;
    if (!savedBatch || savedBatch.projectKey !== context.projectKey || !context.scheduler) return;
    for (const saved of savedBatch.sequences) requestScan(context.scheduler, saved, context.setup, read.current, true);
  }, [savedBatch]);

  const runFull = useCallback(() => {
    if (!sequence || !scheduler) return;
    requestScan(scheduler, sequence, current.current.setup, read.current, false);
  }, [scheduler, sequence]);
  return { ...(scheduler?.state(sequence) ?? IDLE), runFull };
}
