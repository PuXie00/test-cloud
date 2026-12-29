import { useEffect, useMemo, useRef } from "react";
import { toast } from "sonner";
import { usePermissions } from "@/app/auth/permissions";
import { evaluateResolvedSequence } from "@/app/project/action-sequence/evaluate-sequence";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import type { ModelPose, PoseBlock } from "@/app/project/action-sequence/types";
import type { VirtualAxisId } from "@/app/project/project-document-types";
import type { PoseFormationEvent } from "@/app/viz3d/pose-handles/pose-formation";
import {
  poseHandleAxisOf,
  type PoseHandleDragEndEvent,
  type PoseHandleDragEvent,
  type PoseHandleDragStartEvent,
  type PoseHandleTarget,
} from "@/app/viz3d/pose-handles/pose-handle-types";
import { resolveLivePoseSelection } from "../components/action-builder/live-pose-edit";
import {
  poseHandleCommitBlockReason,
  poseHandleStartValues,
  resolvePoseHandleEditTargets,
  type PoseHandleEditTarget,
} from "../components/action-builder/pose-handle-targets";
import { usePoseEdit } from "../components/action-builder/pose-edit-store";
import { useActionBuilder } from "../components/action-builder/use-action-builder";
import { getVirtualAxisMeta } from "../components/action-builder/virtual-axis-display";
import { useGoReady } from "../hooks/go-ready-provider";
import { useConsoleMode } from "../hooks/use-console-mode";
import { useConsoleNav } from "../hooks/use-console-nav";
import { useControlLayout } from "../hooks/use-control-layout";
import { useSequencePreview } from "../hooks/use-sequence-preview";
import { hasPendingShadowTarget } from "./manual-go-handles";
import { useActionPreviewPoses } from "./use-action-preview-poses";
import { useManualGoHandles } from "./use-manual-go-handles";
import { useViz3DContext } from "./Viz3DProvider";
import { toProjectObjectIds } from "./viz3d-selection-sync";

const evaluateAt = (
  resolved: ReturnType<typeof resolveActionSequence> | null,
  atMs: number,
): Map<number, ModelPose> => {
  if (!resolved) return new Map();
  try {
    return evaluateResolvedSequence(resolved, atMs);
  } catch {
    return new Map();
  }
};

/**
 * 动作页手柄编辑位姿。手动控制没选位姿时，手柄改的是 GO 准备的影子目标。
 */
export const Viz3DPoseHandleSync = () => {
  const engine = useViz3DContext();
  const { activeNav } = useConsoleNav();
  const { mode, isLocked } = useConsoleMode();
  const { manualPanelVisible } = useControlLayout();
  const { sequenceId: programPreviewId } = useSequencePreview();
  const builder = useActionBuilder();
  const {
    sequence,
    selection,
    selectedObjectIds,
    cursorMs,
    liveMode,
    timelinePlaying,
    getTimelineObject,
    getLivePose,
    posePreview,
    clearPosePreview,
  } = builder;
  // 看着已保存的那版时不能改
  const comparing = usePoseEdit((state) => state.comparing);
  const { can } = usePermissions();
  const canEdit = can("action.edit");
  const shown = useActionPreviewPoses();
  const { state: goState } = useGoReady();

  const canManual = can("control.manual");
  const actionManualPanel = activeNav === "sequences" && liveMode && canManual;
  const controlManualPanel = activeNav === "control" && manualPanelVisible && canManual;
  const manualPanel = actionManualPanel || controlManualPanel;
  const liveSelection = useMemo(
    () => actionManualPanel ? resolveLivePoseSelection(sequence, selection) : { kind: "none" as const },
    [actionManualPanel, sequence, selection],
  );
  const livePoseIds = useMemo(
    () => liveSelection.kind === "poses" ? liveSelection.poses.map((block) => block.objectId) : undefined,
    [liveSelection],
  );
  const manual = useManualGoHandles(
    engine,
    manualPanel && mode !== "show" && !isLocked && programPreviewId === null &&
      (!actionManualPanel || !timelinePlaying) && liveSelection.kind !== "conflict",
    livePoseIds,
  );
  const manualGoRoute = manualPanel && liveSelection.kind === "none";

  // 3D 里点选在动作页、打开了序列、不在预览节目时都管；手柄还要能编辑、时间轴没在播放
  const pickActive = activeNav === "sequences" && programPreviewId === null && sequence !== null;
  const handlesActive = pickActive && canEdit && !timelinePlaying && !comparing &&
    (!manualPanel || (liveSelection.kind === "poses" && manual.available));

  const shadowEntryFor = useMemo(() => {
    const entries = new Map(goState.entries.map(entry => [entry.objectId, entry]));
    return (objectId: number) => {
      const id = String(objectId);
      return entries.get(id) ?? entries.get(engine.resolveObjectId(id) ?? id);
    };
  }, [engine, goState.entries]);

  const editTargets = useMemo(
    (): PoseHandleEditTarget[] =>
      handlesActive && sequence
        ? resolvePoseHandleEditTargets({
            sequence,
            selection,
            selectedObjectIds: livePoseIds ?? selectedObjectIds,
            cursorMs,
            liveMode,
            objectInfo: (objectId) => {
              const object = getTimelineObject(objectId);
              return object ? { controlType: object.controlType, enabledAxes: object.enabledAxes } : undefined;
            },
          }).filter(target => livePoseIds === undefined || (
            target.blockId !== null && hasPendingShadowTarget(shadowEntryFor(target.objectId), target.kinds.map(poseHandleAxisOf))
          ))
        : [],
    [handlesActive, sequence, selection, livePoseIds, selectedObjectIds, cursorMs, liveMode, getTimelineObject, shadowEntryFor],
  );

  const resolved = useMemo(() => {
    if (!sequence || editTargets.length === 0) return null;
    try {
      return resolveActionSequence(sequence);
    } catch {
      return null;
    }
  }, [sequence, editTargets.length]);

  const engineTargets = useMemo((): PoseHandleTarget[] => {
    const evaluatedByTime = new Map<number, Map<number, ModelPose>>();
    const evaluatedAt = (atMs: number) => {
      const cached = evaluatedByTime.get(atMs);
      if (cached) return cached;
      const next = evaluateAt(resolved, atMs);
      evaluatedByTime.set(atMs, next);
      return next;
    };
    return editTargets.map((target) => {
      const object = getTimelineObject(target.objectId);
      const block = sequence?.blocks.find(
        (item): item is PoseBlock => item.kind === "pose" && item.id === target.blockId,
      );
      const engineId = engine.resolveObjectId(String(target.objectId)) ?? String(target.objectId);
      const start = poseHandleStartValues({
        block,
        liveMode,
        shadow: shadowEntryFor(target.objectId)?.target,
        shown: shown.get(target.objectId),
        evaluated: evaluatedAt(target.atMs).get(target.objectId),
        live: getLivePose(target.objectId),
      });
      const controlType = object?.controlType;
      const axisLabels: Partial<Record<VirtualAxisId, string>> = {};
      for (const kind of target.kinds) {
        const axis = poseHandleAxisOf(kind);
        axisLabels[axis] = getVirtualAxisMeta(axis, controlType).label;
      }
      return {
        objectId: engineId,
        kinds: target.kinds,
        axisLabels,
        values: start.values,
        ranges: object?.rangeByAxis,
        onShadow: start.onShadow,
        blockedReason: target.blockedReason,
      };
    });
  }, [editTargets, sequence, resolved, liveMode, shadowEntryFor, shown, getLivePose, getTimelineObject, engine]);

  const visibleTargets = manualGoRoute ? manual.targets : engineTargets;
  // 编排时选了好几台，整批只出一个手柄；手动控制的影子手柄照旧一台一个
  const shared = !manualPanel;
  useEffect(() => {
    engine.setPoseHandles(visibleTargets, { shared });
  }, [engine, visibleTargets, shared]);

  useEffect(() => () => engine.setPoseHandles([]), [engine]);

  const route = manualGoRoute && manual.available ? "manual"
    : handlesActive ? (liveMode ? "pose" : "trial")
    : "inactive";
  const trialCursor = route === "trial" ? cursorMs : null;
  // 播放、换页或切换手柄作用时，放弃还没松手的拖动。
  useEffect(() => () => {
    engine.cancelPoseHandleDrag();
  }, [engine, route, trialCursor]);
  useEffect(() => {
    if (route !== "trial" && posePreview) clearPosePreview();
  }, [route, posePreview, clearPosePreview]);

  const latestRef = useRef({ builder, editTargets, engineTargets, pickActive, route, manual });
  latestRef.current = { builder, editTargets, engineTargets, pickActive, route, manual };

  useEffect(() => {
    const toProjectKey = (id: string) => engine.resolveSnapshotId(id) ?? id;
    const toProjectId = (id: string) => Number(toProjectKey(id));
    let dragRoute: "manual" | "pose" | "trial" | null = null;

    const onDragStart = ({ objectIds, kind }: PoseHandleDragStartEvent) => {
      const { builder: current, editTargets: targets, route: currentRoute, manual: currentManual } = latestRef.current;
      if (currentRoute === "manual") {
        if (currentManual.start(objectIds.map(toProjectKey), poseHandleAxisOf(kind))) dragRoute = "manual";
        else engine.cancelPoseHandleDrag();
        return;
      }
      if (currentRoute === "trial") {
        const values = new Map(latestRef.current.engineTargets
          .filter((target) => objectIds.includes(target.objectId))
          .map((target) => [toProjectId(target.objectId), target.values]));
        if (current.handlePosePreviewDragStart(values)) dragRoute = "trial";
        else engine.cancelPoseHandleDrag();
        return;
      }
      if (currentRoute !== "pose") {
        engine.cancelPoseHandleDrag();
        return;
      }
      const picked = objectIds.flatMap((id) => {
        const target = targets.find((entry) => entry.objectId === toProjectId(id));
        return target ? [{ objectId: target.objectId, blockId: target.blockId, atMs: target.atMs }] : [];
      });
      if (picked.length > 0 && current.handlePoseHandleDragStart(picked)) dragRoute = "pose";
      else engine.cancelPoseHandleDrag();
    };
    const onDrag = ({ updates }: PoseHandleDragEvent) => {
      const { builder: current, manual: currentManual } = latestRef.current;
      if (dragRoute === "manual") {
        currentManual.update(updates.map(({ objectId, values }) => ({ objectId: toProjectKey(objectId), values })));
      } else if (dragRoute === "trial") {
        current.handlePosePreviewDrag(updates.map(({ objectId, values }) => ({ objectId: toProjectId(objectId), values })));
      } else if (dragRoute === "pose") {
        current.handlePoseHandleDrag(updates.map(({ objectId, values }) => ({ objectId: toProjectId(objectId), values })));
      }
    };
    const onDragEnd = ({ cancelled }: PoseHandleDragEndEvent) => {
      const { builder: current, manual: currentManual } = latestRef.current;
      const finishedRoute = dragRoute;
      dragRoute = null;
      if (finishedRoute === "manual") currentManual.finish(cancelled);
      else if (finishedRoute === "trial") current.handlePosePreviewDragEnd(!cancelled);
      else if (finishedRoute === "pose") current.handlePoseHandleDragEnd(!cancelled);
    };
    const onBlocked = ({ reason }: { reason: string }) => {
      toast.info(reason, { id: "pose-handle-blocked" });
    };
    // 右键队形：像拖手柄一样写进各台游标处的位姿（没有就加），一步撤销
    const onFormation = (event: PoseFormationEvent) => {
      const { builder: current, editTargets: targets, route: currentRoute } = latestRef.current;
      if (currentRoute !== "pose" && currentRoute !== "trial") return;
      const nameOf = (id: string) => {
        const objectId = toProjectId(id);
        return current.getTimelineObject(objectId)?.name ?? `物体 ${objectId}`;
      };
      const names = (ids: readonly string[]) => ids.map(nameOf).join("、");
      const blocked = [...event.blocked];
      const picked = event.updates.flatMap((update) => {
        const target = targets.find((entry) => entry.objectId === toProjectId(update.objectId));
        if (target && currentRoute === "trial" && current.sequence) {
          const reason = poseHandleCommitBlockReason(current.sequence, target.objectId, target.atMs);
          if (reason) {
            blocked.push({ objectId: update.objectId, reason });
            return [];
          }
        }
        return target ? [{ objectId: target.objectId, blockId: target.blockId, atMs: target.atMs }] : [];
      });
      if (picked.length > 0 && current.handlePoseHandleDragStart(picked)) {
        current.handlePoseHandleDrag(
          event.updates.map((update) => ({ objectId: toProjectId(update.objectId), values: update.values })),
        );
        current.handlePoseHandleDragEnd(true);
      }
      if (event.clamped.length > 0) {
        toast.warning(`${names(event.clamped)} 行程不够，停在行程头上`, { id: "pose-formation-clamped" });
      }
      if (event.skipped.length > 0) {
        toast.info(`${names(event.skipped)} 升降不改变高度，没动`, { id: "pose-formation-skipped" });
      }
      if (blocked.length > 0) {
        toast.info(`${names(blocked.map((entry) => entry.objectId))} 没动：${blocked[0]!.reason}`, {
          id: "pose-formation-blocked",
        });
      }
    };

    // 引擎在一次点选里先发 selectionChange 再发 objectClick / boxSelect：记下这次点选改没改选中
    // （改了的话全局选中随后会同步回动作编辑器，要认出是这一次）
    let selectionChanged = false;
    const onSelectionChange = () => {
      selectionChanged = true;
      queueMicrotask(() => {
        selectionChanged = false;
      });
    };
    const onPick = ({ mode }: { mode: string }) => {
      const changed = selectionChanged;
      selectionChanged = false;
      if (!latestRef.current.pickActive || (mode === "deselect" && !changed)) return;
      const ids = toProjectObjectIds(engine.getSelection(), (id) => engine.resolveSnapshotId(id));
      latestRef.current.builder.handleViewportObjectsPick(ids, changed);
    };
    const onDoubleClick = ({ id }: { id: string | null }) => {
      if (!latestRef.current.pickActive || id === null) return;
      latestRef.current.builder.handleViewportObjectDoubleClick(toProjectId(id));
    };

    engine.events.on("poseHandleDragStart", onDragStart);
    engine.events.on("poseHandleDrag", onDrag);
    engine.events.on("poseHandleDragEnd", onDragEnd);
    engine.events.on("poseHandleBlocked", onBlocked);
    engine.events.on("poseFormation", onFormation);
    engine.events.on("selectionChange", onSelectionChange);
    engine.events.on("objectClick", onPick);
    engine.events.on("boxSelect", onPick);
    engine.events.on("objectDoubleClick", onDoubleClick);
    return () => {
      engine.events.off("poseHandleDragStart", onDragStart);
      engine.events.off("poseHandleDrag", onDrag);
      engine.events.off("poseHandleDragEnd", onDragEnd);
      engine.events.off("poseHandleBlocked", onBlocked);
      engine.events.off("poseFormation", onFormation);
      engine.events.off("selectionChange", onSelectionChange);
      engine.events.off("objectClick", onPick);
      engine.events.off("boxSelect", onPick);
      engine.events.off("objectDoubleClick", onDoubleClick);
    };
  }, [engine]);

  return null;
};
