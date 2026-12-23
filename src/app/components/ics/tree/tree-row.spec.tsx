// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

const renderRow = () => {
  const start = vi.fn();
  const toggle = vi.fn();
  const select = vi.fn();
  render(
    <TreeRow depth={0} indent={12} label="灯架" icon={<svg aria-label="物体" />}
      hasChildren expanded={false} selected={false} onSelect={select} onToggleExpand={toggle}
      rowDragListeners={{ onPointerDown: start }} />
  );
  return { start, toggle, select, row: screen.getByRole("treeitem") };
};

it("鼠标从行内任意位置拖动，展开按钮不起拖", () => {
  const { start, toggle, select, row } = renderRow();
  const mouse = { pointerType: "mouse", button: 0, isPrimary: true };
  for (const target of [screen.getByText("灯架"), screen.getByLabelText("物体"), row]) {
    fireEvent.pointerDown(target, mouse);
  }
  expect(start).toHaveBeenCalledTimes(3);

  const expand = screen.getByRole("button", { name: "展开" });
  fireEvent.pointerDown(expand, mouse);
  fireEvent.click(expand);
  expect(start).toHaveBeenCalledTimes(3);
  expect(toggle).toHaveBeenCalledOnce();
  expect(select).not.toHaveBeenCalled();
  fireEvent.click(row);
  expect(select).toHaveBeenCalledOnce();
});

describe("手指在行上", () => {
  const finger = { pointerType: "touch", pointerId: 4, button: 0, isPrimary: true };
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  /** 移动手指；返回浏览器还能不能接着滚动列表 */
  const move = (clientX: number, clientY: number) => {
    fireEvent.pointerMove(document, { ...finger, clientX, clientY });
    return fireEvent.touchMove(document, { touches: [{ identifier: 4, clientX, clientY, target: document.body }] });
  };
  const press = (target: Element) => fireEvent.pointerDown(target, { ...finger, clientX: 40, clientY: 40 });

  it.each(["名称", "图标", "空白"])("从%s上下滑是滚动列表，不拖动这一行", (part) => {
    const { start, row } = renderRow();
    expect(row.classList.contains("touch-pan-y")).toBe(true);
    expect(row.querySelector(".touch-none")).toBeNull();
    press(part === "名称" ? screen.getByText("灯架") : part === "图标" ? screen.getByLabelText("物体") : row);
    expect(move(44, 60)).toBe(true);
    // 已经在滚动，之后停一下、转成横向也不再拿起
    vi.advanceTimersByTime(400);
    expect(move(120, 60)).toBe(true);
    expect(start).not.toHaveBeenCalled();
    expect(row.dataset.touchHeld).toBeUndefined();
  });

  it("横着拖立即拿起，列表不再跟着滚", () => {
    const { start } = renderRow();
    press(screen.getByText("灯架"));
    expect(move(60, 45)).toBe(false);
    expect(start).toHaveBeenCalledOnce();
    expect(move(60, 200)).toBe(false);
    expect(start).toHaveBeenCalledOnce();
    fireEvent.pointerUp(document, finger);
    expect(move(60, 100)).toBe(true);
  });

  it("按住片刻行亮起，再上下移动就是拖动", () => {
    const { start, row } = renderRow();
    press(screen.getByText("灯架"));
    expect(row.dataset.touchHeld).toBeUndefined();
    vi.advanceTimersByTime(250);
    expect(row.dataset.touchHeld).toBe("");
    expect(start).not.toHaveBeenCalled();
    expect(move(41, 60)).toBe(false);
    expect(start).toHaveBeenCalledOnce();
    expect(row.dataset.touchHeld).toBeUndefined();
  });

  it("按得久一点再松手，仍是点选这一行", () => {
    const { start, select, row } = renderRow();
    press(row);
    vi.advanceTimersByTime(300);
    fireEvent.pointerUp(document, finger);
    fireEvent.click(row);
    expect(row.dataset.touchHeld).toBeUndefined();
    expect(start).not.toHaveBeenCalled();
    expect(select).toHaveBeenCalledOnce();
  });

  it("长按弹出菜单后手指再动，不拖动这一行", () => {
    const start = vi.fn();
    render(
      <div data-slot="context-menu-trigger" data-state="open">
        <TreeRow depth={0} indent={12} label="灯架" hasChildren={false} expanded={false} selected={false}
          onSelect={() => {}} onToggleExpand={() => {}} rowDragListeners={{ onPointerDown: start }} />
      </div>,
    );
    press(screen.getByRole("treeitem"));
    vi.advanceTimersByTime(600);
    move(41, 90);
    expect(start).not.toHaveBeenCalled();
  });

  describe("系统长按弹菜单", () => {
    const openMenu = vi.fn();
    const hold = (ms: number) => {
      openMenu.mockReset();
      const start = vi.fn();
      render(
        <div onContextMenu={(event) => openMenu(event.clientX, event.clientY)}>
          <TreeRow depth={0} indent={12} label="灯架" hasChildren={false} expanded={false} selected={false}
            onSelect={() => {}} onToggleExpand={() => {}} rowDragListeners={{ onPointerDown: start }} />
        </div>,
      );
      press(screen.getByText("灯架"));
      vi.advanceTimersByTime(500);
      fireEvent.contextMenu(screen.getByText("灯架"), { clientX: 40, clientY: 41 });
      vi.advanceTimersByTime(ms - 500);
      return start;
    };

    it("晚一点弹出，留出按住后开始拖动的时间", () => {
      const start = hold(600);
      expect(openMenu).not.toHaveBeenCalled();
      move(41, 60);
      vi.advanceTimersByTime(500);
      expect(start).toHaveBeenCalledOnce();
      expect(openMenu).not.toHaveBeenCalled();
    });

    it("一直按住不动就弹出，提前松手则立即弹出，都只弹一次", () => {
      hold(700);
      expect(openMenu.mock.calls).toEqual([[40, 41]]);
      fireEvent.pointerUp(document, finger);
      expect(openMenu).toHaveBeenCalledOnce();
      cleanup();

      hold(550);
      expect(openMenu).not.toHaveBeenCalled();
      fireEvent.pointerUp(document, finger);
      vi.advanceTimersByTime(500);
      expect(openMenu.mock.calls).toEqual([[40, 41]]);
    });

    it("松手后再点右键照常立即弹出", () => {
      hold(700);
      fireEvent.pointerUp(document, finger);
      fireEvent.contextMenu(screen.getByText("灯架"), { clientX: 9, clientY: 9 });
      expect(openMenu).toHaveBeenLastCalledWith(9, 9);
    });
  });

  it("按住期间这一行被锁定，就不再拿起", () => {
    const start = vi.fn();
    const view = (locked: boolean) => (
      <TreeRow depth={0} indent={12} label="灯架" hasChildren={false} expanded={false} selected={false}
        onSelect={() => {}} onToggleExpand={() => {}} rowDragListeners={locked ? undefined : { onPointerDown: start }} />
    );
    const { rerender } = render(view(false));
    press(screen.getByRole("treeitem"));
    vi.advanceTimersByTime(300);
    rerender(view(true));
    move(41, 90);
    expect(start).not.toHaveBeenCalled();
  });
});
