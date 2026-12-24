import { useMemo } from "react";
import type { ControlledObjectSnapshot } from "../components/monitor-grid/monitor-data";
import { isUncoupledSnapshot } from "../components/monitor-grid/monitor-status";
import type { ControlledObject } from "../components/right-sidebar/config-wizard/config-wizard-types";
import { useControlledObjects } from "./use-controlled-objects";
import { useProjectStore } from "./use-project-store";

/** 电机还分着的物体。轨道车、占位物体没有吊点，谈不上耦合 */
export const uncoupledObjectIds = (
  snapshots: readonly Pick<ControlledObjectSnapshot, "live" | "modelStatus" | "descriptor">[],
  objects: readonly Pick<ControlledObject, "id" | "axes">[],
): number[] => {
  const hoisted = new Set(objects.filter((object) => object.axes.length > 0).map((object) => object.id));
  return snapshots
    .filter((snapshot) => hoisted.has(snapshot.descriptor.id) && isUncoupledSnapshot(snapshot))
    .map((snapshot) => snapshot.descriptor.id);
};

/** 成员不变时引用不变，位置刷新不会让用到它的地方重算 */
export const useUncoupledObjectIds = (): ReadonlySet<number> => {
  const { snapshots } = useControlledObjects();
  const { objects } = useProjectStore();
  const key = uncoupledObjectIds(snapshots, objects).join(",");
  return useMemo(() => new Set(key === "" ? [] : key.split(",").map(Number)), [key]);
};
