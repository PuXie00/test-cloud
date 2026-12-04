import { useEffect, useMemo } from "react";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import { invalidTimelineTargets } from "@/app/project/action-sequence/validate-sequence";
import { posesAtSafe } from "../components/action-builder/motion-path-entries";
import { useActionBuilder } from "../components/action-builder/use-action-builder";
import { useConsoleNav } from "../hooks/use-console-nav";
import { useSequencePreview } from "../hooks/use-sequence-preview";
import { useActionPreviewPoses } from "./use-action-preview-poses";
import { useViz3DContext } from "./Viz3DProvider";

/** 给游标处校验有错或发生碰撞的物体描边。 */
export const Viz3DActionIssueSync = () => {
  const engine = useViz3DContext();
  const { activeNav } = useConsoleNav();
  const { sequenceId: programPreviewId } = useSequencePreview();
  const { sequence, cursorMs, sequenceIssues, collisionObjectIds } = useActionBuilder();
  const shown = useActionPreviewPoses();
  const active = activeNav === "sequences" && programPreviewId === null;

  const invalidSegmentKeys = useMemo(() => invalidTimelineTargets(sequenceIssues).segmentKeys, [sequenceIssues]);
  const resolved = useMemo(() => {
    if (!active || !sequence || invalidSegmentKeys.size === 0) return null;
    try {
      return resolveActionSequence(sequence);
    } catch {
      return null;
    }
  }, [active, sequence, invalidSegmentKeys]);

  useEffect(() => {
    if (!active) return;
    const objectIds = new Set(collisionObjectIds);
    for (const segment of resolved?.segments ?? []) {
      if (segment.startMs <= cursorMs && cursorMs <= segment.endMs && invalidSegmentKeys.has(segment.key)) {
        objectIds.add(segment.objectId);
      }
    }

    // 有错的曲线可能算不出预览姿态，这时用起止位姿插值来画红框。
    const ids = [...objectIds];
    const fallback = resolved && ids.some((id) => !shown.has(id)) ? posesAtSafe(resolved, cursorMs) : null;
    engine.setActionIssueOutlines(ids.map((id) => ({
      objectId: engine.resolveObjectId(String(id)) ?? String(id),
      values: shown.get(id) ?? fallback?.get(id) ?? {},
    })));
  }, [active, collisionObjectIds, cursorMs, engine, invalidSegmentKeys, resolved, shown]);

  useEffect(() => () => engine.setActionIssueOutlines([]), [active, engine]);

  return null;
};
