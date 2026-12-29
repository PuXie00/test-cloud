import { useEffect, useMemo } from "react";
import type { ControlledObject } from "../components/right-sidebar/config-wizard/config-wizard-types";
import { usePoseEdit } from "../components/action-builder/pose-edit-store";
import { useConsoleNav } from "../hooks/use-console-nav";
import { useProjectStore } from "../hooks/use-project-store";
import { useSelection } from "../hooks/use-selection";
import { useViz3DContext } from "./Viz3DProvider";

/** 控制页、动作页里占位物体选不中（搭建页照常可选、可改） */
export const placeholderIdsForNav = (
  activeNav: string,
  objects: readonly Pick<ControlledObject, "id" | "controlType">[],
): number[] =>
  activeNav === "control" || activeNav === "sequences"
    ? objects.filter((object) => object.controlType === "staticProp").map((object) => object.id)
    : [];

/** 把选不中的占位物体交给选中状态和 3D 拾取：点选、框选、全选都跳过它们，进页面时已选中的也去掉 */
export const PlaceholderSelectionSync = () => {
  const engine = useViz3DContext();
  const { activeNav } = useConsoleNav();
  const { objects } = useProjectStore();
  const { setUnselectableObjectIds } = useSelection();
  // 只在占位物体集合变化时更新（物体改个位置不算）
  const key = placeholderIdsForNav(activeNav, objects).join(",");

  const ids = useMemo(
    () => new Set(key === "" ? [] : key.split(",").map(Number)),
    [key],
  );

  useEffect(() => {
    setUnselectableObjectIds(ids);
  }, [ids, setUnselectableObjectIds]);

  // 动作页正在调一组时，3D 里只点得中、框得中这一组；时间轴、快捷分组照常能换到别的组
  const focusIds = usePoseEdit((state) => state.focusIds);
  const outsideKey =
    activeNav === "sequences" && focusIds
      ? objects.flatMap((object) => (focusIds.includes(object.id) ? [] : [object.id])).join(",")
      : "";
  useEffect(() => {
    engine.setUnpickableObjects([...ids, ...(outsideKey === "" ? [] : outsideKey.split(","))].map(String));
  }, [engine, ids, outsideKey]);

  return null;
};
