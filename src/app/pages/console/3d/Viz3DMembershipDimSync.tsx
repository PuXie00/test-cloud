import { useEffect, useMemo } from "react";
import { usePoseEdit } from "../components/action-builder/pose-edit-store";
import { useActionBuilder } from "../components/action-builder/use-action-builder";
import { useConsoleNav } from "../hooks/use-console-nav";
import { useProjectStore } from "../hooks/use-project-store";
import { useSelection } from "../hooks/use-selection";
import { resolveDimmedObjectIds } from "./membership-dim";
import { resolveMonitorObjectIds } from "./viz3d-selection-sync";
import { useViz3DContext } from "./Viz3DProvider";

/** 动作页：把「非当前序列成员」、正在调的一组以外的推给引擎变淡；离开动作页或卸载时全部恢复 */
export const Viz3DMembershipDimSync = () => {
  const engine = useViz3DContext();
  const { activeNav } = useConsoleNav();
  const { objects } = useProjectStore();
  const { selectedId, multiSelectedIds } = useSelection();
  const { dockMode, sequence } = useActionBuilder();

  const allObjectIds = useMemo(() => objects.map((object) => object.id), [objects]);
  const pickedObjectIds = useMemo(
    () => resolveMonitorObjectIds(selectedId, multiSelectedIds),
    [selectedId, multiSelectedIds],
  );

  const dimmedIds = useMemo(
    () =>
      resolveDimmedObjectIds({
        activeNav,
        dockMode,
        sequence,
        allObjectIds,
        pickedObjectIds,
      }).map(String),
    [activeNav, dockMode, sequence, allObjectIds, pickedObjectIds],
  );

  // 正在调一组：其余的只当背景
  const focusIds = usePoseEdit((state) => state.focusIds);
  const faintIds = useMemo(
    () =>
      activeNav === "sequences" && dockMode === "sequence" && focusIds
        ? allObjectIds.filter((id) => !focusIds.includes(id)).map(String)
        : [],
    [activeNav, dockMode, allObjectIds, focusIds],
  );

  useEffect(() => {
    const push = () => engine.setDimmedObjects(dimmedIds, faintIds);
    push();
    engine.events.on("ready", push);
    return () => {
      engine.events.off("ready", push);
    };
  }, [engine, dimmedIds, faintIds]);

  useEffect(() => () => engine.setDimmedObjects([]), [engine]);

  return null;
};
