import { useLayoutEffect } from "react";
import { isTransformToolMode } from "@/app/viz3d/tool-mode";
import { useSetupEditState } from "../hooks/axis-motion";
import { useCoupledSetupLock } from "../hooks/coupled-setup-lock";
import { useConsoleNav } from "../hooks/use-console-nav";
import { useSelection } from "../hooks/use-selection";
import { useViz3DContext } from "./Viz3DProvider";

export const Viz3DConsoleNavSync = () => {
  const engine = useViz3DContext();
  const { activeNav } = useConsoleNav();
  // 3D 里移动 / 旋转物体要「编辑工程配置」且没有轴在运动；只读时搭建页也只能选中查看
  const canEdit = !useSetupEditState().readOnly;
  const { multiSelectedIds } = useSelection();
  const { reasonFor } = useCoupledSetupLock();
  const selectionLocked = activeNav === "devices" && Boolean(reasonFor(multiSelectedIds));

  useLayoutEffect(() => {
    const sceneEditEnabled = activeNav === "devices" && canEdit && !selectionLocked;
    engine.setSceneEditEnabled(sceneEditEnabled);
    if (activeNav !== "devices" || !canEdit || (selectionLocked && isTransformToolMode(engine.getMode()))) {
      // 耦合状态可能在拖动中变化。先还原拖动前的位置，再卸载变换工具，保留测量和选区。
      engine.abortTransformDrag(true);
      engine.setMode("select");
    }
  }, [activeNav, canEdit, engine, selectionLocked]);

  return null;
};
