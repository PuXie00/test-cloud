import type { VirtualAxisId, VirtualAxisValues } from "@/app/project/project-document-types";
import { roundProjectCoordinate } from "@/app/project/project-quantity";
import type { PoseHandleUpdate } from "@/app/viz3d/pose-handles/pose-handle-types";
import {
  buildDimensionEntries,
  type DimensionParticipant,
} from "../components/right-tab-panel/manual-control-tab/dimension-edit";
import { positionsToAxisValues, type GoReadyEntry } from "../hooks/go-ready";

export const hasPendingShadowTarget = (
  entry: GoReadyEntry | undefined,
  axes: readonly VirtualAxisId[],
): entry is GoReadyEntry =>
  !!entry && !entry.dispatched && axes.some((axis) => Number.isFinite(entry.target[axis]));

export const manualGoHandleValues = (
  participant: DimensionParticipant,
  entry?: GoReadyEntry,
  draft?: VirtualAxisValues,
): VirtualAxisValues | null => {
  if (!hasPendingShadowTarget(entry, participant.axes)) return null;
  const values = draft ?? { ...entry.current, ...positionsToAxisValues(participant.snapshot.positions), ...entry.target };
  const enabled: VirtualAxisValues = {};
  for (const axis of participant.axes) {
    const value = values[axis];
    if (value === undefined || !Number.isFinite(value)) return null;
    enabled[axis] = value;
  }
  return enabled;
};

export const buildManualGoDragEntries = (
  participants: readonly DimensionParticipant[],
  armed: ReadonlyMap<string, GoReadyEntry>,
  axis: VirtualAxisId,
  updates: readonly PoseHandleUpdate[],
): GoReadyEntry[] => {
  const byId = new Map(participants.map((participant) => [participant.objectId, participant]));
  return updates.flatMap(({ objectId, values }) => {
    const participant = byId.get(objectId);
    const value = values[axis];
    const armedEntry = armed.get(objectId);
    if (!participant || !armedEntry || value === undefined || !Number.isFinite(value)) return [];
    const start = manualGoHandleValues(participant, armedEntry);
    if (!start) return [];
    const { entries: [entry] } = buildDimensionEntries(
      [participant],
      { mode: "abs", axis, value: roundProjectCoordinate(value) },
      { [objectId]: armedEntry.target },
    );
    const changed = entry?.target[axis];
    if (changed === undefined || changed === start[axis]) return [];
    return [{ ...entry, target: { ...start, [axis]: changed } }];
  });
};
