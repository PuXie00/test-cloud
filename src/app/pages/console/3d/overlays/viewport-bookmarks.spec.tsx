// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDefaultSavedView } from "@/app/project/saved-view";
import { Viz3DEngine, type SavedView, type ViewportState } from "@/app/viz3d";
import { ViewMenu } from "./ViewMenu";
import { readViewportBookmarks } from "./viewport-bookmarks";

let engine: Viz3DEngine;
let state: ViewportState;
const { gridSize, ...camera } = createDefaultSavedView();
const view: SavedView = {
  ...camera,
  gridSize,
  layout: "quad",
  split: { x: 0.37, y: 0.56 },
  cells: { quadTopRight: { ...camera, alpha: 0.8, orthographic: true } },
};

vi.mock("../Viz3DProvider", () => ({ useViz3DContext: () => engine }));

beforeEach(() => {
  engine = new Viz3DEngine();
  state = {
    layout: "quad", split: { x: 0.37, y: 0.56 }, activeCellId: "quadTopRight",
    maximizedCellId: "quadTopRight", cells: [],
  };
  localStorage.clear();
  vi.spyOn(engine, "getSavedView").mockReturnValue(view);
  vi.spyOn(engine, "getViewportState").mockImplementation(() => state);
  vi.spyOn(engine, "applySavedView").mockImplementation(() => undefined);
  vi.spyOn(engine, "toggleMaximizeCell");
  vi.spyOn(engine, "setActiveCell");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const openSubmenu = async () => {
  fireEvent.keyDown(screen.getByRole("button", { name: "视图菜单" }), { key: "ArrowDown" });
  fireEvent.keyDown(screen.getByRole("menuitem", { name: "已保存视角" }), { key: "ArrowRight" });
  return screen.findByRole("menuitem", { name: "保存当前视角" });
};

it("轻点网格后可抬手并单独点选网格大小", async () => {
  render(<ViewMenu />);
  fireEvent.keyDown(screen.getByRole("button", { name: "视图菜单" }), { key: "ArrowDown" });
  const grid = screen.getByRole("menuitem", { name: "网格" });
  fireEvent.click(grid);
  fireEvent.pointerLeave(grid, { pointerType: "touch" });
  const options = await screen.findAllByRole("menuitemradio");
  expect(options.length).toBeGreaterThan(1);
  const setGrid = vi.spyOn(engine, "setGridSize");
  fireEvent.click(options[options.length - 1]);
  expect(setGrid).toHaveBeenCalledOnce();
});

it("网格可选无，重新打开后保留勾选并可切回原尺寸", async () => {
  const setGrid = vi.spyOn(engine, "setGridSize");
  render(<ViewMenu />);
  const trigger = screen.getByRole("button", { name: "视图菜单" });
  const openGrid = () => {
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    fireEvent.click(screen.getByRole("menuitem", { name: "网格" }));
  };
  openGrid();
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "无" }));
  expect(setGrid).toHaveBeenLastCalledWith(0);
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  openGrid();
  expect(await screen.findByRole("menuitemradio", { name: "无", checked: true })).toBeTruthy();
  fireEvent.click(screen.getByRole("menuitemradio", { name: "20 m" }));
  expect(setGrid).toHaveBeenLastCalledWith(20);
});

it("按工程保存命名视角，重新打开菜单可恢复各格相机、分隔及最大化", async () => {
  const first = render(<ViewMenu projectId="a" />);
  fireEvent.click(await openSubmenu());
  fireEvent.change(screen.getByRole("textbox", { name: "视角名称" }), { target: { value: "舞台总览" } });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  expect(readViewportBookmarks("a")[0]).toMatchObject({
    name: "舞台总览", view,
    activeCellId: "quadTopRight", maximizedCellId: "quadTopRight",
  });
  first.unmount();

  render(<ViewMenu projectId="a" />);
  state = { ...state, maximizedCellId: "quadBottomLeft" };
  await openSubmenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "舞台总览" }));
  expect(engine.applySavedView).toHaveBeenCalledWith(expect.objectContaining({
    layout: "quad", split: view.split, cells: { quadTopRight: expect.objectContaining({ alpha: 0.8, orthographic: true }) },
  }));
  expect(engine.toggleMaximizeCell).toHaveBeenNthCalledWith(1, "quadBottomLeft");
  expect(engine.toggleMaximizeCell).toHaveBeenNthCalledWith(2, "quadTopRight");
  expect(engine.setActiveCell).toHaveBeenCalledWith("quadTopRight");
  expect(readViewportBookmarks("b")).toEqual([]);
});
