import { useEffect, useMemo } from "react";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import { isSingleFrame } from "@/app/project/action-sequence/single-frame-shape";
import { selectionBlockIds } from "../components/action-builder/sequence-selection";
import { useActionBuilder } from "../components/action-builder/use-action-builder";
import { useGoReady } from "../hooks/go-ready-provider";
import { shadowBaseValues } from "../hooks/go-ready";
import { useConsoleNav } from "../hooks/use-console-nav";
import { useControlledObjects } from "../hooks/use-controlled-objects";
import { useProjectStore } from "../hooks/use-project-store";
import { useSequencePreview } from "../hooks/use-sequence-preview";
import { useManualGoDraftTargets } from "./manual-go-draft";
import { goTurnArcs, poseTurnArcs } from "./turn-arcs";
import { useViz3DContext } from "./Viz3DProvider";

/** 3D 里画出转动轴这次往哪边转、转几圈：设了 GO 目标的，和动作页选中的位姿 */
export const Viz3DTurnArcSync = () => {
  const engine = useViz3DContext();
  const { activeNav } = useConsoleNav();
  const { objects } = useProjectStore();
  const { getById } = useControlledObjects();
  const { state } = useGoReady();
  const draft = useManualGoDraftTargets(engine);
  const { sequenceId: programPreviewId } = useSequencePreview();
  const { sequence, selection, liveMode, timelinePlaying, posePreview } = useActionBuilder();

  const editing = activeNav === "sequences" && !liveMode && !timelinePlaying && programPreviewId === null;
  const poseArcs = useMemo(() => {
    // 3D 里正改着的几台也画，不只是选中的那个位姿
    const trialIds = [...(posePreview?.targets.values() ?? [])].flatMap(({ blockId }) => blockId ?? []);
    const blockIds = [...new Set([...selectionBlockIds(selection), ...trialIds])];
    // 单帧从实机位置转起，编排时不知道转多少
    if (!editing || !sequence || blockIds.length === 0 || isSingleFrame(sequence)) return [];
    try {
      return poseTurnArcs(
        sequence, resolveActionSequence(sequence), blockIds, objects,
        (objectId, axis) => posePreview?.values.get(objectId)?.[axis],
      );
    } catch {
      return [];
    }
  }, [editing, sequence, selection, objects, posePreview]);

  const arcs = editing ? poseArcs : goTurnArcs(state.entries, draft, objects, (objectId) => {
    const snapshot = getById(objectId);
    return snapshot ? shadowBaseValues(snapshot, ["v1", "v2", "v3"]) : {};
  });
  // 遥测每帧都来，弧线没变就不重设
  const key = JSON.stringify(arcs);
  useEffect(() => {
    engine.setTurnArcs((JSON.parse(key) as typeof arcs).map((arc) => ({
      ...arc, objectId: engine.resolveObjectId(arc.objectId) ?? arc.objectId,
    })));
  }, [engine, key]);
  useEffect(() => () => engine.setTurnArcs([]), [engine]);

  return null;
};
