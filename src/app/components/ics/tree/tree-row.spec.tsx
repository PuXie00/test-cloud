// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TreeRow } from "./tree-row";

afterEach(cleanup);

it.each(["touch", "mouse"])("starts a %s drag from the label, icon or empty part of the row", (pointerType) => {
  const start = vi.fn();
  const toggle = vi.fn();
  const select = vi.fn();
  render(
    <TreeRow depth={0} indent={12} label="灯架" icon={<svg aria-label="物体" />}
      hasChildren expanded={false} selected={false} onSelect={select} onToggleExpand={toggle}
      rowDragListeners={{ onPointerDown: start }} />
  );

  const row = screen.getByRole("treeitem");
  for (const target of [screen.getByText("灯架"), screen.getByLabelText("物体"), row]) {
    fireEvent.pointerDown(target, { pointerType, button: 0, isPrimary: true });
  }
  expect(start).toHaveBeenCalledTimes(3);
  expect(row.classList.contains("touch-none")).toBe(true);
  expect(screen.queryByRole("button", { name: "拖动此项" })).toBeNull();

  const expand = screen.getByRole("button", { name: "展开" });
  fireEvent.pointerDown(expand, { pointerType });
  fireEvent.click(expand);
  expect(start).toHaveBeenCalledTimes(3);
  expect(toggle).toHaveBeenCalledOnce();
  expect(select).not.toHaveBeenCalled();
  fireEvent.click(row);
  expect(select).toHaveBeenCalledOnce();
});
