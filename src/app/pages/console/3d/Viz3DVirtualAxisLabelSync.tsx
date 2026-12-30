import { useEffect, useMemo, useRef } from "react";
import type { VirtualAxisValues } from "@/app/project/project-document-types";
import { useSessionDisplayLengthUnit } from "@/app/project/display-length-unit-provider";
import { ENABLED_VIRTUAL_AXES_BY_CONTROL_TYPE } from "@/app/project/configuration-rules";
import { useGoReady } from "../hooks/go-ready-provider";
import { usePoseEdit } from "../components/action-builder/pose-edit-store";
import { useActionBuilder } from "../components/action-builder/use-action-builder";
import { useConsoleNav } from "../hooks/use-console-nav";
import { useSequencePreview } from "../hooks/use-sequence-preview";
import { previewPosesAtCursor } from "../hooks/sequence-preview-timeline";
import { useControlledObjects } from "../hooks/use-controlled-objects";
import { useProjectStore } from "../hooks/use-project-store";
import { collectActionPageDriveUnitLabels } from "./action-page-drive-unit-labels";
import { resolveMemberObjectIds } from "./membership-dim";
import { useActionPreviewPoses } from "./use-action-preview-poses";
import { useViz3DContext } from "./Viz3DProvider";
import { useViz3DReadyVersion } from "./use-viz3d-ready-version";
import { formatDimensionAxisLabel, resolveVirtualAxisLabelValues } from "./virtual-axis-label-values";
import { useManualGoDraftTargets } from "./manual-go-draft";
import { useSceneCoupling } from "./use-scene-coupling";
import { modelStatusLabel } from "../components/monitor-grid/monitor-status";

export const Viz3DVirtualAxisLabelSync = () => {
  const engine = useViz3DContext();
  const draftTargets = useManualGoDraftTargets(engine);
  const { state: goState } = useGoReady();
  const goTargets = useMemo(
    () => new Map(goState.entries.map((entry) => [entry.objectId, entry.target])),
    [goState.entries],
  );
  const engineReadyVersion = useViz3DReadyVersion(engine);
  const { activeNav } = useConsoleNav();
  const { dockMode, sequence, liveMode } = useActionBuilder();
  const { snapshots } = useControlledObjects();
  const { objects } = useProjectStore();
  const display = useSessionDisplayLengthUnit();
  const poses = useActionPreviewPoses();
  const { sequenceId, cursorMs, resolved, timeline } = useSequencePreview();
  const { uncoupledIds } = useSceneCoupling();
  const labelledIdsRef = useRef(new Set<string>());

  const controlPreviewPoses = useMemo(
    () =>
      (activeNav === "control" || activeNav === "sequences") &&
      sequenceId !== null &&
      resolved &&
      timeline
        ? previewPosesAtCursor(resolved, timeline, cursorMs)
        : null,
    [activeNav, sequenceId, resolved, timeline, cursorMs],
  );

  const memberIds = useMemo(
    () =>
      resolveMemberObjectIds({
        activeNav,
        dockMode,
        sequence,
        allObjectIds: objects.map((object) => object.id),
        pickedObjectIds: [],
      }),
    [activeNav, dockMode, sequence, objects],
  );

  // 正在调一组时只标这一组的数值
  const focusIds = usePoseEdit((state) => state.focusIds);
  const labelledMembers = useMemo(
    () => (focusIds ? new Set(focusIds.filter((id) => !memberIds || memberIds.has(id))) : memberIds),
    [focusIds, memberIds],
  );

  useEffect(() => {
    const applyLabels = (next: Map<string, string | null>) => {
      const nextIds = new Set<string>();
      for (const [id, text] of next) {
        if (text) nextIds.add(id);
        engine.showDriveUnitLabel(id, text ? { position: text } : null);
      }
      for (const id of labelledIdsRef.current) {
        if (!next.has(id)) engine.showDriveUnitLabel(id, null);
      }
      labelledIdsRef.current = nextIds;
    };

    // 动作页「当前位置」开着和控制页一样：所有物体都显示实时位置，不管在不在序列里
    const actionLive = activeNav === "sequences" && liveMode;

    if (activeNav === "sequences" && !controlPreviewPoses && !actionLive) {
      applyLabels(collectActionPageDriveUnitLabels(poses, objects, display, labelledMembers));
      return;
    }

    if (activeNav !== "control" && activeNav !== "sequences") {
      for (const id of labelledIdsRef.current) engine.showDriveUnitLabel(id, null);
      labelledIdsRef.current.clear();
      return;
    }

    const snapshotById = new Map(snapshots.map((snapshot) => [snapshot.descriptor.id, snapshot]));
    const next = new Map<string, string | null>();
    for (const object of objects) {
      const axes = ENABLED_VIRTUAL_AXES_BY_CONTROL_TYPE[object.controlType];
      if (axes.length === 0) continue;
      const id = String(object.id);
      const snapshot = snapshotById.get(object.id);
      // 未耦合时虚轴数值不成立，不标；超速解耦这类报警仍要在 3D 里看得到
      if (uncoupledIds.has(object.id)) {
        const alarm = snapshot?.descriptor.status === "alarm" && snapshot.modelStatus !== null;
        next.set(id, alarm ? modelStatusLabel(snapshot.modelStatus!) : null);
        continue;
      }
      const previewPose = controlPreviewPoses?.get(object.id);
      const values: VirtualAxisValues = previewPose
        ? { v1: previewPose.v1, v2: previewPose.v2, v3: previewPose.v3 }
        : resolveVirtualAxisLabelValues({
            mode: "current",
            positions: snapshot?.positions ?? null,
          });
      const target = sequenceId === null ? draftTargets.get(id)?.target ?? goTargets.get(id) : undefined;
      const text = formatDimensionAxisLabel(object.controlType, display, values, target);
      next.set(id, text || null);
    }
    applyLabels(next);
  }, [
    engine,
    engineReadyVersion,
    activeNav,
    liveMode,
    snapshots,
    objects,
    display,
    poses,
    labelledMembers,
    controlPreviewPoses,
    sequenceId,
    draftTargets,
    goTargets,
    uncoupledIds,
  ]);

  useEffect(() => {
    return () => {
      for (const id of labelledIdsRef.current) engine.showDriveUnitLabel(id, null);
    };
  }, [engine]);

  return null;
};
