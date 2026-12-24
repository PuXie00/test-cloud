import type { ControlledObjectSnapshot } from "../components/monitor-grid/monitor-data";
import { isMonitoredControlType } from "../components/monitor-grid/monitor-utils";
import type { ControlledObject } from "../components/right-sidebar/config-wizard/config-wizard-types";
import { isOfflineSnapshot } from "./go-ready";
import { useStableIdSet } from "./stable-id-set";
import { useControlledObjects } from "./use-controlled-objects";
import { useProjectStore } from "./use-project-store";

/** 没有实时数据的物体，和监控卡片的「离线」一致。占位物体不连主控，谈不上在不在线 */
export const offlineObjectIds = (
  snapshots: readonly Pick<ControlledObjectSnapshot, "live" | "descriptor">[],
  objects: readonly Pick<ControlledObject, "id" | "controlType">[],
): number[] => {
  const monitored = new Set(
    objects.filter((object) => isMonitoredControlType(object.controlType)).map((object) => object.id),
  );
  return snapshots
    .filter((snapshot) => monitored.has(snapshot.descriptor.id) && isOfflineSnapshot(snapshot))
    .map((snapshot) => snapshot.descriptor.id);
};

export const useOfflineObjectIds = (): ReadonlySet<number> => {
  const { snapshots } = useControlledObjects();
  const { objects } = useProjectStore();
  return useStableIdSet(offlineObjectIds(snapshots, objects));
};
