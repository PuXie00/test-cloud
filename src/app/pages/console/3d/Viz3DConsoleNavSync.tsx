import { useLayoutEffect, useRef } from "react";
import type { ToolMode } from "@/app/viz3d";
import { isTransformToolMode } from "@/app/viz3d/tool-mode";
import { useBuildDebugOptional } from "../components/build-debug/build-debug-context";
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

  const editable = activeNav === "devices" && canEdit;
  // 调试标签要在 3D 里点选、框选轴，用选择工具；搭建页其他标签以摆放为主，默认平移工具
  const debugging = useBuildDebugOptional()?.armed ?? false;
  const defaultMode: ToolMode = editable && !debugging ? "translate" : "select";
  /** 选中已耦合物体时被收起的变换工具，改选未耦合物体后还原 */
  const heldMode = useRef<ToolMode | null>(null);

  // 换页、换标签、变成只读时回到默认工具；之后操作员手动换的工具保持不动
  useLayoutEffect(() => {
    engine.abortTransformDrag(true);
    heldMode.current = null;
    engine.setMode(defaultMode);
  }, [defaultMode, editable, engine]);

  useLayoutEffect(() => {
    engine.setSceneEditEnabled(editable && !selectionLocked);
    if (!editable) return;
    if (selectionLocked) {
      const mode = engine.getMode();
      if (!isTransformToolMode(mode)) return;
      // 耦合状态可能在拖动中变化。先还原拖动前的位置，再卸载变换工具，保留测量和选区。
      engine.abortTransformDrag(true);
      heldMode.current = mode;
      engine.setMode("select");
    } else if (heldMode.current) {
      if (engine.getMode() === "select") engine.setMode(heldMode.current);
      heldMode.current = null;
    }
  }, [defaultMode, editable, engine, selectionLocked]);

  return null;
};
