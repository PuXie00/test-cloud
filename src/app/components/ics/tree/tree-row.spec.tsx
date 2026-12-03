// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { TreeRow } from "./tree-row";

it("reserves touch dragging for the handle while a mouse can drag a row by its label", () => {
  const startRowDrag = vi.fn();
  const startHandleDrag = vi.fn();
  const select = vi.fn();
  render(<TreeRow depth={0} indent={12} label="灯架" hasChildren={false} expanded={false}
    selected={false} onSelect={select} onToggleExpand={() => {}} showDragHandle
    rowDragListeners={{ onPointerDown: startRowDrag }} dragHandleProps={{ onPointerDown: startHandleDrag }} />);

  const label = screen.getByText("灯架");
  fireEvent.pointerDown(label, { pointerType: "touch" });
  expect(startRowDrag).not.toHaveBeenCalled();
  fireEvent.pointerDown(label, { pointerType: "mouse" });
  expect(startRowDrag).toHaveBeenCalledTimes(1);

  const handle = screen.getByRole("button", { name: "拖动此项" });
  fireEvent.pointerDown(handle, { pointerType: "touch" });
  fireEvent.click(handle);
  expect(startHandleDrag).toHaveBeenCalledTimes(1);
  expect(startRowDrag).toHaveBeenCalledTimes(1);
  expect(select).not.toHaveBeenCalled();
});
