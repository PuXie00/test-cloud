import { useEffect, useMemo, useRef } from "react";
import { useSessionDisplayLengthUnit } from "@/app/project/display-length-unit-provider";
import type { VirtualAxisId, VirtualAxisValues } from "@/app/project/project-document-types";
import type { Viz3DEngine } from "@/app/viz3d";
import {
  poseHandleAxisOf,
  poseHandleKindsFor,
  type PoseHandleTarget,
  type PoseHandleUpdate,
} from "@/app/viz3d/pose-handles/pose-handle-types";
import { formatVirtualAxisCompact, getVirtualAxisMeta } from "../components/action-builder/virtual-axis-display";
import {
  buildDimensionParticipants,
  type DimensionParticipant,
} from "../components/right-tab-panel/manual-control-tab/dimension-edit";
import { resolveManualControlAvailability } from "../components/right-tab-panel/manual-control-tab/manual-control-availability";
import type { GoReadyEntry } from "../hooks/go-ready";
import { useGoReady } from "../hooks/go-ready-provider";
import { useControlledObjects } from "../hooks/use-controlled-objects";
import { useProjectStore } from "../hooks/use-project-store";
import { useSelection } from "../hooks/use-selection";
import { setManualGoDraftTargets, useManualGoDraftTargets } from "./manual-go-draft";
import { buildManualGoDragEntries, manualGoHandleValues } from "./manual-go-handles";

type ManualDrag = {
  participants: DimensionParticipant[];
  armed: ReadonlyMap<string, GoReadyEntry>;
  startingTargets: ReadonlyMap<string, VirtualAxisValues>;
  axis: VirtualAxisId;
  entries: GoReadyEntry[];
};

/** 手动控制拖虚轴时先预览影子，松手才写入准备目标。 */
export const useManualGoHandles = (
  engine: Viz3DEngine,
  enabled: boolean,
  poseObjectIds?: readonly number[],
) => {
  const display = useSessionDisplayLengthUnit();
  const { selectedId, multiSelectedIds } = useSelection();
  const { getById } = useControlledObjects();
  const { objects } = useProjectStore();
  const { state, arm } = useGoReady();
  const draft = useManualGoDraftTargets(engine);
  const drag = useRef<ManualDrag | null>(null);

  const participants = useMemo(() => {
    if (!enabled) return [];
    const selected = poseObjectIds ??
      (multiSelectedIds.length > 0 ? multiSelectedIds : selectedId === null ? [] : [selectedId]);
    const snapshots = selected.flatMap((id) => {
      const snapshot = getById(id);
      return snapshot ? [snapshot] : [];
    });
    return buildDimensionParticipants(snapshots, objects);
  }, [enabled, poseObjectIds, selectedId, multiSelectedIds, getById, objects]);
  const available = enabled && resolveManualControlAvailability(
    participants.map(({ snapshot }) => snapshot.descriptor),
  ).allowed("dimension");
  const armed = useMemo(() => new Map(state.entries.map((entry) => [entry.objectId, entry])), [state.entries]);

  const targets = useMemo((): PoseHandleTarget[] => {
    if (!available || poseObjectIds !== undefined) return [];
    return participants.flatMap((participant) => {
      const { objectId, axes, ranges } = participant;
      const object = objects.find(({ id }) => String(id) === objectId);
      if (!object) return [];
      const { controlType } = object;
      const values = draft.get(objectId) ?? manualGoHandleValues(participant, armed.get(objectId));
      const kinds = poseHandleKindsFor(controlType, axes);
      if (!values || kinds.length === 0) return [];
      const axisLabels: Partial<Record<VirtualAxisId, string>> = {};
      for (const kind of kinds) {
        const axis = poseHandleAxisOf(kind);
        axisLabels[axis] = getVirtualAxisMeta(axis, controlType).label;
      }
      const format = (axis: VirtualAxisId, value: number) =>
        formatVirtualAxisCompact(axis, value, display, undefined, controlType);
      return [{
        objectId: engine.resolveObjectId(objectId) ?? objectId,
        kinds,
        values,
        ranges,
        onShadow: true,
        manualGo: true,
        axisLabels,
        describe: (axis, value, delta) =>
          `${axisLabels[axis]} ${format(axis, value)} ${delta < 0 ? "−" : "+"}${format(axis, Math.abs(delta))}`,
      }];
    });
  }, [available, poseObjectIds, participants, objects, draft, armed, engine, display]);

  const canContinue = (active: ManualDrag) => available && poseObjectIds === undefined &&
    active.participants.every(({ objectId }) =>
      participants.some((participant) => participant.objectId === objectId) &&
      active.armed.get(objectId) === armed.get(objectId),
    );

  useEffect(() => {
    if (drag.current && !canContinue(drag.current)) engine.cancelPoseHandleDrag();
  });

  const finish = (cancelled: boolean) => {
    const active = drag.current;
    drag.current = null;
    if (!active) return;
    if (!cancelled && active.entries.length > 0 && canContinue(active)) arm(active.entries, "abs");
    setManualGoDraftTargets(engine);
  };

  return {
    available,
    targets,
    start(objectIds: readonly string[], axis: VirtualAxisId): boolean {
      if (!available || poseObjectIds !== undefined) return false;
      const members = participants.filter((participant) => objectIds.includes(participant.objectId));
      const startingTargets = new Map(members.flatMap((participant) => {
        const values = manualGoHandleValues(participant, armed.get(participant.objectId));
        return values === null ? [] : [[participant.objectId, values] as const];
      }));
      if (members.length === 0 || startingTargets.size !== members.length) return false;
      drag.current = { participants: members, armed, startingTargets, axis, entries: [] };
      setManualGoDraftTargets(engine, startingTargets);
      return true;
    },
    update(updates: readonly PoseHandleUpdate[]) {
      const active = drag.current;
      if (!active) return;
      if (!canContinue(active)) {
        engine.cancelPoseHandleDrag();
        return;
      }
      active.entries = buildManualGoDragEntries(active.participants, active.armed, active.axis, updates);
      const targets = new Map(active.startingTargets);
      for (const { objectId, target } of active.entries) targets.set(objectId, target);
      setManualGoDraftTargets(engine, targets);
    },
    finish,
  };
};
