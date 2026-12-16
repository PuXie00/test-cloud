import { useCallback, useEffect, useState, type RefObject } from "react";
import { toast } from "sonner";
import { usePanelEditorCommand } from "@/app/panel/panel-editor-commands";
import type { Viz3DEngine } from "@/app/viz3d";
import type { SceneObjectEditActions } from "./use-scene-object-edit-actions";

type Options = Pick<SceneObjectEditActions, "copySelection" | "pasteClipboard" | "requestDeleteSelection" | "canCopy" | "canPaste" | "canDelete"> & {
  engine: Pick<Viz3DEngine, "events" | "getCellIdAt" | "focusSelection" | "getMode" | "getSelection" | "getSelectedMeasurementText" | "deleteSelectedMeasurement" | "isMeasureDragging" | "cancelMeasureDrag" | "selectMeasurement">;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  pointerRef: RefObject<{ x: number; y: number } | null>;
  buildMode: boolean;
  readOnly: boolean;
};

/** The focused canvas owns editing. Focus Selection also works after picking a model in the tree. */
export function useViewportEditCommands({
  engine, canvasRef, pointerRef, buildMode, readOnly, copySelection, pasteClipboard,
  requestDeleteSelection, canCopy, canPaste, canDelete,
}: Options) {
  const targetCell = useCallback(() => {
    const pointer = pointerRef.current;
    return (pointer && engine.getCellIdAt(pointer.x, pointer.y)) || undefined;
  }, [engine, pointerRef]);
  const focusSelection = useCallback(() => engine.focusSelection(targetCell()), [engine, targetCell]);
  const copyFromCanvas = useCallback(() => {
    const text = engine.getMode() === "measure" ? engine.getSelectedMeasurementText() : null;
    if (!text) {
      copySelection();
      return;
    }
    const clipboard = canvasRef.current?.ownerDocument.defaultView?.navigator.clipboard;
    if (!clipboard) {
      toast.error("复制失败");
      return;
    }
    void clipboard.writeText(text).then(() => toast.success(`已复制 ${text}`)).catch(() => toast.error("复制失败"));
  }, [canvasRef, copySelection, engine]);
  const deleteFromCanvas = useCallback(() => {
    if (engine.getMode() === "measure") engine.deleteSelectedMeasurement();
    else if (canDelete && !readOnly) requestDeleteSelection();
  }, [canDelete, engine, readOnly, requestDeleteSelection]);
  const [canFocus, setCanFocus] = useState(false);
  const [ruler, setRuler] = useState<"selected" | "none" | "inactive">("inactive");
  const [draggingRuler, setDraggingRuler] = useState(false);
  const cancelMeasurement = useCallback(() => {
    if (!engine.cancelMeasureDrag()) engine.selectMeasurement(null);
  }, [engine]);
  useEffect(() => {
    const selectionChanged = () => setCanFocus(engine.getSelection().length > 0);
    const measurementChanged = () => {
      setDraggingRuler(engine.getMode() === "measure" && engine.isMeasureDragging());
      if (engine.getMode() !== "measure") setRuler("inactive");
      else setRuler(engine.getSelectedMeasurementText() ? "selected" : "none");
    };
    selectionChanged();
    measurementChanged();
    engine.events.on("selectionChange", selectionChanged);
    engine.events.on("measureChange", measurementChanged);
    engine.events.on("modeChange", measurementChanged);
    return () => {
      engine.events.off("selectionChange", selectionChanged);
      engine.events.off("measureChange", measurementChanged);
      engine.events.off("modeChange", measurementChanged);
    };
  }, [engine]);
  usePanelEditorCommand(canvasRef, "Focus", canFocus, focusSelection);
  usePanelEditorCommand(canvasRef, "Copy", buildMode && (canCopy || ruler === "selected"), copyFromCanvas, true);
  usePanelEditorCommand(canvasRef, "Paste", buildMode && canPaste && !readOnly, () => pasteClipboard("shortcut"), true);
  usePanelEditorCommand(canvasRef, "Delete", buildMode && (ruler === "inactive" ? canDelete && !readOnly : ruler === "selected" && !draggingRuler), deleteFromCanvas, true);
  usePanelEditorCommand(canvasRef, "Escape", buildMode && (draggingRuler || ruler === "selected"), cancelMeasurement, true);
  return { targetCell, focusSelection, copyFromCanvas, deleteFromCanvas, cancelMeasurement };
}
