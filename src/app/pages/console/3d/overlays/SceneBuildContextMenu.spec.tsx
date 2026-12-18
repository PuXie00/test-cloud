// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DropdownMenu, DropdownMenuTrigger } from "@/app/components/ui/dropdown-menu";
import { SceneBuildContextMenuContent } from "./SceneBuildContextMenu";

const align = vi.fn();
const distribute = vi.fn();
const updateObjectsBatch = vi.fn();
const requestModelArray = vi.fn();
let selection: string[] = [];

const engine = {
  getMode: () => "select",
  getSelection: () => selection,
  getAxisScreenDirections: () => ({ x: 180, z: 225 }),
  events: { on: vi.fn(), off: vi.fn() },
  align,
  distribute,
};

vi.mock("../Viz3DProvider", () => ({
  useViz3DContext: () => engine,
}));
vi.mock("../../hooks/use-project-store", () => ({
  useProjectStore: () => ({
    objects: [],
    mountObjects: vi.fn(),
    updateObject: vi.fn(),
    updateObjectsBatch,
  }),
}));

const renderMenu = (canArray = true, selectionLockReason: string | null = null) =>
  render(
    <DropdownMenu open>
      <DropdownMenuTrigger />
      <SceneBuildContextMenuContent
        copySelection={vi.fn()}
        pasteClipboard={vi.fn()}
        requestDeleteSelection={vi.fn()}
        requestModelArray={requestModelArray}
        canArray={canArray}
        canCopy
        canPaste
        canDelete
        selectionLockReason={selectionLockReason}
        contextObjectId={selection[0] ?? null}
      />
    </DropdownMenu>,
  );

const openSub = async (name: RegExp) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("menuitem", { name }));
  });
};

beforeEach(() => {
  vi.clearAllMocks();
  align.mockReturnValue([]);
  distribute.mockReturnValue([]);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("右键菜单的对齐与均布", () => {
  it("混选已耦合物体时禁用修改选区的命令，保留复制", () => {
    selection = ["1", "2", "3"];
    renderMenu(true, "物体已耦合");
    for (const name of ["删除", "设置变换中心", "对齐", "均布", "挂载到", "解除挂载"]) {
      expect(screen.getByRole("menuitem", { name }).getAttribute("aria-disabled")).toBe("true");
    }
    expect(screen.getByRole("menuitem", { name: "复制" }).getAttribute("aria-disabled")).not.toBe("true");
  });

  it("有编辑权限且选中模型时可打开阵列生成", () => {
    selection = ["1"];
    renderMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "模型阵列…" }));
    expect(requestModelArray).toHaveBeenCalledOnce();
  });

  it("只读时禁用模型阵列", () => {
    selection = ["1"];
    renderMenu(false);
    expect(screen.getByRole("menuitem", { name: "模型阵列…" }).getAttribute("aria-disabled")).toBe("true");
  });

  it("对齐项写明方向，不再有向左向右和双向置中", async () => {
    selection = ["1", "2"];
    renderMenu();
    await openSub(/^对齐/);

    const item = screen.getByRole("menuitem", { name: /Y\s*前后 · 中心/ });
    expect((item.querySelector("svg") as SVGElement).style.transform).toBe("rotate(-225deg)");
    fireEvent.click(item);

    expect(align).toHaveBeenCalledWith(["1", "2"], "z", "center");
    expect(screen.getByRole("menuitem", { name: /X\s*左右 · 最小/ })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: /Y\s*前后 · 最大/ })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: /Z\s*高度 · 顶部/ })).toBeTruthy();
    expect(screen.queryByText(/向左|向右|双向/)).toBeNull();
  });

  it("不再有组合和解组", () => {
    selection = ["1", "2"];
    renderMenu();
    expect(screen.queryByRole("menuitem", { name: "组合" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "解组" })).toBeNull();
  });

  it("只选 2 个时均布不可用，并写明要几个", () => {
    selection = ["1", "2"];
    renderMenu();
    expect(
      screen.getByRole("menuitem", { name: "均布（至少 3 个物体）" }).getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("选 3 个时可以沿选定方向均布", async () => {
    selection = ["1", "2", "3"];
    renderMenu();
    await openSub(/^均布$/);

    fireEvent.click(screen.getByRole("menuitem", { name: /X\s*左右/ }));

    expect(distribute).toHaveBeenCalledWith(["1", "2", "3"], "x");
  });
});
