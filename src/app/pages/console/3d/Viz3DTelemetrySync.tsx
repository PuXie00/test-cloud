import { useEffect, useMemo, useState } from "react";
import type { SceneObjectStatus, TelemetryDeviceType, TelemetrySnapshotInput, ToolMode } from "@/app/viz3d";
import { isTransformToolMode } from "@/app/viz3d";
import { ENABLED_VIRTUAL_AXES_BY_CONTROL_TYPE } from "@/app/project/configuration-rules";
import type { ControlledObjectStatus, ControlledObjectType } from "../components/monitor-grid/monitor-data";
import { VIRTUAL_AXES } from "@/app/project/manual-jog";
import { isOfflineSnapshot, shadowBaseValues } from "../hooks/go-ready";
import { useConsoleNav } from "../hooks/use-console-nav";
import { useSequencePreview } from "../hooks/use-sequence-preview";
import { memberObjectIds } from "../hooks/sequence-preview";
import { useControlledObjects } from "../hooks/use-controlled-objects";
import { useProjectStore } from "../hooks/use-project-store";
import { useViz3DContext } from "./Viz3DProvider";
import { selectSnapshotsForTelemetryApply } from "./telemetry-sync-select";
import { useViz3DReadyVersion } from "./use-viz3d-ready-version";

const STATUS_MAP: Record<ControlledObjectStatus, SceneObjectStatus> = {
  ready: "ready",
  running: "running",
  warning: "warning",
  alarm: "alarm",
  disabled: "disabled",
  offline: "offline",
};

const DEVICE_TYPE_MAP: Record<ControlledObjectType, TelemetryDeviceType> = {
  "lift-truss": "lift-truss",
  mover: "mover",
  rotator: "rotator",
  "lift-pitch": "lift-pitch",
};

export const Viz3DTelemetrySync = () => {
  const engine = useViz3DContext();
  const engineReadyVersion = useViz3DReadyVersion(engine);
  const { objects } = useProjectStore();
  const { snapshots } = useControlledObjects();
  const { activeNav } = useConsoleNav();
  const { sequenceId, resolved } = useSequencePreview();
  const [mode, setMode] = useState<ToolMode>(() => engine.getMode());
  const [engineSelection, setEngineSelection] = useState<string[]>(() => engine.getSelection());

  const virtualAxisObjectIds = useMemo(
    () =>
      new Set(
        objects
          .filter((object) => ENABLED_VIRTUAL_AXES_BY_CONTROL_TYPE[object.controlType].length > 0)
          .map((object) => String(object.id)),
      ),
    [objects],
  );

  const previewSkipIds = useMemo(() => {
    if (activeNav !== "control" || sequenceId === null || !resolved) return new Set<string>();
    return new Set(memberObjectIds(resolved).map(String));
  }, [activeNav, sequenceId, resolved]);

  useEffect(() => {
    const handleMode = (next: ToolMode) => setMode(next);
    const handleSelection = (ids: string[]) => setEngineSelection(ids);

    engine.events.on("modeChange", handleMode);
    engine.events.on("selectionChange", handleSelection);

    return () => {
      engine.events.off("modeChange", handleMode);
      engine.events.off("selectionChange", handleSelection);
    };
  }, [engine]);

  // 控制页离线时把模型摆在影子的起点上（断开前最后的位置，没连上过是安装姿态），
  // 从动作页切回来不会停在预览的姿态
  useEffect(() => {
    if (activeNav !== "control") return;
    for (const snapshot of snapshots) {
      const objectId = String(snapshot.descriptor.id);
      if (!isOfflineSnapshot(snapshot) || !virtualAxisObjectIds.has(objectId) || previewSkipIds.has(objectId)) continue;
      engine.applyVirtualAxisPose(objectId, shadowBaseValues(snapshot, VIRTUAL_AXES));
    }
  }, [engine, engineReadyVersion, snapshots, activeNav, virtualAxisObjectIds, previewSkipIds]);

  useEffect(() => {
    const liveSnapshots = selectSnapshotsForTelemetryApply(snapshots, {
      transformMode: isTransformToolMode(mode),
      skipEngineObjectIds: isTransformToolMode(mode) ? new Set(engineSelection) : new Set(),
      skipObjectIds: previewSkipIds,
      resolveObjectId: (id) => engine.resolveObjectId(id) ?? undefined,
    });

    if (liveSnapshots.length === 0) return;

    const inputs: TelemetrySnapshotInput[] = [];
    for (const snapshot of liveSnapshots) {
      const objectId = String(snapshot.descriptor.id);
      const isVirtualAxis = virtualAxisObjectIds.has(objectId);

      if (activeNav !== "control") {
        if (isVirtualAxis) continue;
      }

      const input: TelemetrySnapshotInput = {
        snapshotId: objectId,
        name: snapshot.descriptor.name,
        status: STATUS_MAP[snapshot.descriptor.status],
        deviceType: DEVICE_TYPE_MAP[snapshot.descriptor.type],
        values: snapshot.values,
        speed: snapshot.speed,
        torquePercent: snapshot.torquePercent,
      };

      if (activeNav === "control" && isVirtualAxis) {
        if (!snapshot.positions) continue;
        const { h, p, y } = snapshot.positions;
        input.virtualAxisValues = {
          ...(h !== undefined ? { v1: h } : {}),
          ...(p !== undefined ? { v2: p } : {}),
          ...(y !== undefined ? { v3: y } : {}),
        };
      }

      inputs.push(input);
    }

    if (inputs.length > 0) engine.applyTelemetry(inputs);
  }, [
    engine,
    engineReadyVersion,
    snapshots,
    mode,
    engineSelection,
    activeNav,
    virtualAxisObjectIds,
    previewSkipIds,
  ]);

  return null;
};
