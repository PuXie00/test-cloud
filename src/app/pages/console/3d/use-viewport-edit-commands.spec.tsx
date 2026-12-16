// @vitest-environment jsdom
import { useRef } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ToolMode, Viz3DEventMap } from "@/app/viz3d";
import { Emitter } from "@/app/viz3d/events";
import { resolvePanelEditorCommand, subscribePanelEditorCommands } from "@/app/panel/panel-editor-commands";
import { useViewportEditCommands } from "./use-viewport-edit-commands";

afterEach(cleanup);

function fixture() {
  const engine = {
    events: new Emitter<Viz3DEventMap>(),
    getCellIdAt: vi.fn(() => "dualRight" as const), focusSelection: vi.fn(),
    getSelection: vi.fn(() => ["7"]), getMode: vi.fn((): ToolMode => "select"),
    getSelectedMeasurementText: vi.fn((): string | null => null), deleteSelectedMeasurement: vi.fn(() => true),
    isMeasureDragging: vi.fn(() => false), cancelMeasureDrag: vi.fn(() => false), selectMeasurement: vi.fn(),
  };
  const actions = { copySelection: vi.fn(), pasteClipboard: vi.fn(), requestDeleteSelection: vi.fn(),
    canCopy: true, canPaste: true, canDelete: true };
  const View = ({ readOnly = false, canDelete = true }) => {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const pointerRef = useRef({ x: 120, y: 30 });
    const { deleteFromCanvas } = useViewportEditCommands({
      ...actions, engine, canvasRef, pointerRef, buildMode: true, readOnly, canDelete,
    });
    return <canvas ref={canvasRef} data-panel-edit-scope tabIndex={0} onKeyDown={deleteFromCanvas} />;
  };
  return { engine, actions, View };
}

it("锁定选区时拦截键盘和面板删除，切换选区后恢复", () => {
  const { actions, View } = fixture();
  const { container, rerender } = render(<View canDelete={false} />);
  const canvas = container.querySelector("canvas")!;
  canvas.focus();
  canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
  expect(resolvePanelEditorCommand("Delete", document)).toBeUndefined();
  expect(actions.requestDeleteSelection).not.toHaveBeenCalled();
  rerender(<View />);
  canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
  expect(actions.requestDeleteSelection).toHaveBeenCalledOnce();
});

it("focuses the selected objects in the pointer's cell and confines model edits to the focused canvas", () => {
  const { engine, actions, View } = fixture();
  const change = vi.fn();
  const unsubscribe = subscribePanelEditorCommands(change);
  const { container, rerender, unmount } = render(<View />);
  expect(resolvePanelEditorCommand("Copy", document)).toBeUndefined();
  resolvePanelEditorCommand("Focus", document)?.run();
  expect(engine.focusSelection).toHaveBeenCalledWith("dualRight");
  expect(engine.getCellIdAt).toHaveBeenCalledWith(120, 30);
  container.querySelector("canvas")!.focus();
  resolvePanelEditorCommand("Copy", document)?.run();
  resolvePanelEditorCommand("Paste", document)?.run();
  resolvePanelEditorCommand("Delete", document)?.run();
  expect(actions.copySelection).toHaveBeenCalledOnce();
  expect(actions.pasteClipboard).toHaveBeenCalledWith("shortcut");
  expect(actions.requestDeleteSelection).toHaveBeenCalledOnce();
  change.mockClear();
  rerender(<View readOnly />);
  expect(change).toHaveBeenCalled();
  expect(resolvePanelEditorCommand("Paste", document)).toBeUndefined();
  expect(resolvePanelEditorCommand("Delete", document)).toBeUndefined();
  engine.getSelection.mockReturnValue([]);
  act(() => engine.events.emit("selectionChange", []));
  expect(resolvePanelEditorCommand("Focus", document)).toBeUndefined();
  unmount();
  expect(resolvePanelEditorCommand("Copy", document)).toBeUndefined();
  unsubscribe();
});

it("deletes only the selected ruler in measure mode and copies its length", () => {
  const { engine, actions, View } = fixture();
  const frame = document.body.appendChild(document.createElement("iframe"));
  const doc = frame.contentDocument!;
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(doc.defaultView!.navigator, "clipboard", { value: { writeText } });
  const { container, unmount } = render(<View />, { container: doc.body.appendChild(doc.createElement("div")) });
  container.querySelector("canvas")!.focus();
  expect(resolvePanelEditorCommand("Delete", document)).toBeUndefined();
  engine.getMode.mockReturnValue("measure");
  act(() => engine.events.emit("modeChange", "measure"));
  expect(resolvePanelEditorCommand("Delete", doc)).toBeUndefined();
  engine.getSelectedMeasurementText.mockReturnValue("1.2 m");
  act(() => engine.events.emit("measureChange", { rulers: [], selectedId: "r1", snapVertices: true }));
  resolvePanelEditorCommand("Copy", doc)?.run();
  resolvePanelEditorCommand("Delete", doc)?.run();
  expect(writeText).toHaveBeenCalledWith("1.2 m");
  expect(engine.deleteSelectedMeasurement).toHaveBeenCalledOnce();
  expect(actions.requestDeleteSelection).not.toHaveBeenCalled();
  expect(actions.copySelection).not.toHaveBeenCalled();
  unmount();
  frame.remove();
});

it("focuses the sole stage canvas from the tree on another console display and keeps edits local", () => {
  const { engine, View } = fixture();
  const stage = document.body.appendChild(document.createElement("iframe"));
  const stageDoc = stage.contentDocument!;
  const windows = [window, stage.contentWindow!];
  const { unmount } = render(<View />, { container: stageDoc.body.appendChild(stageDoc.createElement("div")) });
  const treeRow = document.body.appendChild(document.createElement("button"));
  treeRow.focus();
  resolvePanelEditorCommand("Focus", document, windows)?.run();
  expect(engine.focusSelection).toHaveBeenCalledWith("dualRight");
  for (const control of ["Copy", "Paste", "Delete"]) {
    expect(resolvePanelEditorCommand(control, document, windows)).toBeUndefined();
  }
  expect(resolvePanelEditorCommand("Focus", document, [window])).toBeUndefined();
  const second = render(<View />, { container: stageDoc.body.appendChild(stageDoc.createElement("div")) });
  expect(resolvePanelEditorCommand("Focus", document, windows)).toBeUndefined();
  second.unmount();
  unmount();
  treeRow.remove();
  stage.remove();
});

it("offers Escape only while the focused canvas can cancel a drag or deselect a ruler", () => {
  const { engine, View } = fixture();
  engine.getMode.mockReturnValue("measure");
  const { container } = render(<View />);
  const canvas = container.querySelector("canvas")!;
  canvas.focus();
  expect(resolvePanelEditorCommand("Escape", document)).toBeUndefined();
  const changed = () => act(() => engine.events.emit("measureChange", { rulers: [], selectedId: null, snapVertices: false }));
  engine.isMeasureDragging.mockReturnValue(true);
  engine.cancelMeasureDrag.mockReturnValue(true);
  changed();
  resolvePanelEditorCommand("Escape", document)?.run();
  expect(engine.cancelMeasureDrag).toHaveBeenCalledOnce();
  expect(engine.selectMeasurement).not.toHaveBeenCalled();
  engine.isMeasureDragging.mockReturnValue(false);
  engine.cancelMeasureDrag.mockReturnValue(false);
  engine.getSelectedMeasurementText.mockReturnValue("1 m");
  changed();
  canvas.blur();
  expect(resolvePanelEditorCommand("Escape", document)).toBeUndefined();
  canvas.focus();
  resolvePanelEditorCommand("Escape", document)?.run();
  expect(engine.selectMeasurement).toHaveBeenCalledWith(null);
});
