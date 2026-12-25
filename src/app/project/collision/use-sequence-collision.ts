import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { isSingleFrame, planSingleFrame } from "../action-sequence/single-frame";
import type { ActionSequenceConfig, ModelPose } from "../action-sequence/types";
import type { ProjectSetup } from "../project-document-types";
import { CollisionScanScheduler, IDLE } from "./scan-scheduler";
import type { CollisionSaveBatch } from "./types";

type Poses = ReadonlyMap<number, Partial<ModelPose>>;

/** 单帧编排里只有目标，要从设备现在的位置展开后再扫，才看得出途中谁先谁后 */
const motionOf = (sequence: ActionSequenceConfig, setup: ProjectSetup | null, poses: Poses): ActionSequenceConfig => {
  if (!setup || !isSingleFrame(sequence)) return sequence;
  const { controlledObjects: objects, motors } = setup;
  const livePoses = new Map(objects.map((object) => [object.id, Object.fromEntries(
    object.enabledVirtualAxes.map((axis) => [axis, poses.get(object.id)?.[axis] ?? 0]),
  )]));
  const plan = planSingleFrame({ sequence, objects, motors, livePoses });
  return plan.status === "ready" ? plan.run.sequence : sequence;
};

export function useSequenceCollision(
  sequence: ActionSequenceConfig | null,
  setup: ProjectSetup | null,
  projectKey: string | null,
  paused: boolean,
  readBasePoses: () => Map<number, Partial<ModelPose>>,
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
    const poses = read.current();
    for (const saved of savedBatch.sequences) context.scheduler.request(saved, poses, true, motionOf(saved, context.setup, poses));
  }, [savedBatch]);

  const runFull = useCallback(() => {
    if (!sequence || !scheduler) return;
    const poses = read.current();
    scheduler.request(sequence, poses, false, motionOf(sequence, current.current.setup, poses));
  }, [scheduler, sequence]);
  return { ...(scheduler?.state(sequence) ?? IDLE), runFull };
}
