// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TreeRow } from "./tree-row";
import { TreeView } from "./tree-view";

afterEach(cleanup);

it("可拖拽树的行铺满列表，右侧不再单独留出滚动列", () => {
  render(
    <TreeView
      nodes={["主控", "电机"]}
      getNodeId={(id) => id}
      expandedIds={new Set()}
      onExpandedChange={() => {}}
      selectedIds={new Set(["电机"])}
      onSelect={() => {}}
      renderLabel={(id) => id}
      draggable={(id) => id === "电机"}
      dndContext="none"
      dropHighlight={null}
    />,
  );
  const tree = screen.getByRole("tree");
  expect(tree.classList.contains("flex-col")).toBe(true);
  expect(tree.children).toHaveLength(2);
  expect(tree.children[0]!.textContent).toBe("主控");
  expect(tree.children[1]!.textContent).toBe("电机");
});

it.each(["touch", "mouse"])("keeps %s drag on the label and icon and allows touch scrolling beside the name", (pointerType) => {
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
  expect(row.classList.contains("touch-pan-y")).toBe(true);
  expect(screen.getByText("灯架").closest(".touch-none")).toBeTruthy();
  expect(screen.getByLabelText("物体").closest(".touch-none")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "拖动此项" })).toBeNull();

  const expand = screen.getByRole("button", { name: "展开" });
  fireEvent.pointerDown(expand, { pointerType });
  fireEvent.click(expand);
  expect(start).toHaveBeenCalledTimes(3);
  expect(toggle).toHaveBeenCalledOnce();
  expect(select).not.toHaveBeenCalled();
  const besideName = screen.getByText("灯架").closest("[data-tree-pan]")!;
  fireEvent.pointerDown(besideName, { pointerType, button: 0, isPrimary: true });
  expect(start).toHaveBeenCalledTimes(pointerType === "touch" ? 3 : 4);
  fireEvent.click(row);
  expect(select).toHaveBeenCalledOnce();
});
