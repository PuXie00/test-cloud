import { useEffect, useRef } from "react";
import { useConsoleDisplays } from "@/app/display/console-displays";
import { useConsoleNav } from "../hooks/use-console-nav";
import { useSelection } from "../hooks/use-selection";
import { useViz3DContext } from "./Viz3DProvider";
import { sameIdList, toEngineObjectIds, toProjectObjectIds } from "./viz3d-selection-sync";

export function useTripleBuildInspection() {
  const { isTriple } = useConsoleDisplays();
  const { activeNav } = useConsoleNav();
  return isTriple && activeNav === "devices";
}

/** 三屏搭建中物体和实轴共用属性选区。引擎切换到轴时会同步清空物体，两类事件必须共享同一回写保护。 */
export const BuildInspectionSelectionSync = () => {
  const engine = useViz3DContext();
  const { multiSelectedIds, multiSelectedMotorIds, treeFocus, replaceSelection, replaceMotorSelection,
    setTreeFocus, clearSelection } = useSelection();
  const writingScene = useRef(false);

  useEffect(() => {
    engine.setPickMode("object");
    const fromObjects = (ids: string[]) => {
      if (writingScene.current) return;
      const objects = toProjectObjectIds(ids, (id) => engine.resolveSnapshotId(id));
      replaceSelection(objects);
      setTreeFocus(objects.length ? { kind: "controlled-object", id: objects[0]! } : null);
    };
    const fromMotors = (ids: string[]) => {
      if (writingScene.current) return;
      const motors = ids.map(Number);
      replaceMotorSelection(motors);
      setTreeFocus(motors.length ? { kind: "motor", id: motors[0]! } : null);
    };
    // 主控在场景中没有几何体；点空白或框空时场景选区可能本来就是空，此时没有 change 事件。
    const clearEmptyScene = () => {
      if (engine.getSelection().length || engine.getMotorSelectionIds().length) return;
      clearSelection();
      setTreeFocus(null);
    };
    const picked = ({ target, mode, clearOnMiss }: { target: unknown; mode: string; clearOnMiss: boolean }) => {
      if (mode === "single" && !target && clearOnMiss) clearEmptyScene();
    };
    const boxed = ({ ids, mode }: { ids: string[]; mode: string }) => {
      if (mode === "replace" && !ids.length) clearEmptyScene();
    };
    engine.events.on("selectionChange", fromObjects);
    engine.events.on("motorSelectionChange", fromMotors);
    engine.events.on("pickClick", picked);
    engine.events.on("boxSelect", boxed);
    return () => {
      engine.events.off("selectionChange", fromObjects);
      engine.events.off("motorSelectionChange", fromMotors);
      engine.events.off("pickClick", picked);
      engine.events.off("boxSelect", boxed);
    };
  }, [engine, replaceSelection, replaceMotorSelection, setTreeFocus, clearSelection]);

  useEffect(() => {
    const updateScene = () => {
      const axisIds = multiSelectedMotorIds.length ? multiSelectedMotorIds.map(String)
        : !multiSelectedIds.length && treeFocus?.kind === "motor" ? [String(treeFocus.id)] : [];
      const objects = toEngineObjectIds(multiSelectedIds, (id) => engine.resolveObjectId(String(id)));
      writingScene.current = true;
      try {
        if (!sameIdList(engine.getMotorSelectionIds(), axisIds)) engine.setMotorSelectionIds(axisIds);
        if (!axisIds.length && !sameIdList(engine.getSelection(), objects)) engine.setSelection(objects);
      } finally {
        writingScene.current = false;
      }
    };
    updateScene();
    engine.events.on("ready", updateScene);
    return () => { engine.events.off("ready", updateScene); };
  }, [engine, multiSelectedMotorIds, multiSelectedIds, treeFocus]);
  return null;
};
