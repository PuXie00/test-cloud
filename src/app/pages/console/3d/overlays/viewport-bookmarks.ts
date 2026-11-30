import { isSavedView, normalizeSavedView } from "@/app/project/saved-view";
import type { SavedView, ViewportCellId } from "@/app/viz3d/types";
import { isViewportCellId, LAYOUT_CELL_IDS, VIEWPORT_CELL_IDS } from "@/app/viz3d/viewports/ViewportLayout";
import type { Viz3DEngine } from "@/app/viz3d";

export type ViewportBookmark = {
  name: string;
  view: SavedView;
  activeCellId: ViewportCellId;
  maximizedCellId: ViewportCellId | null;
};

export const VIEWPORT_NAME_LIMIT = 40;
const storageKey = (projectId: string) => `console.viewport.bookmarks.${projectId}`;

export function readViewportBookmarks(projectId: string): ViewportBookmark[] {
  try {
    const data: unknown = JSON.parse(window.localStorage.getItem(storageKey(projectId)) ?? "[]");
    if (!Array.isArray(data)) return [];
    const bookmarks = new Map<string, ViewportBookmark>();
    for (const entry of data) {
      if (!entry || typeof entry.name !== "string" || !isSavedView(entry.view)) continue;
      const name = entry.name.trim();
      if (!name || name.length > VIEWPORT_NAME_LIMIT || bookmarks.has(name)) continue;
      const view = normalizeSavedView(entry.view);
      const layout = view.layout ?? "single";
      const cells = LAYOUT_CELL_IDS[layout];
      const active = entry.activeCellId;
      const maximized = entry.maximizedCellId;
      bookmarks.set(name, {
        name,
        view,
        activeCellId: isViewportCellId(active) && cells.includes(active) ? active : "main",
        maximizedCellId: layout !== "single" && isViewportCellId(maximized) && cells.includes(maximized)
          ? maximized
          : null,
      });
    }
    return [...bookmarks.values()];
  } catch {
    return [];
  }
}

export function writeViewportBookmarks(projectId: string, bookmarks: ViewportBookmark[]): void {
  window.localStorage.setItem(storageKey(projectId), JSON.stringify(bookmarks));
}

export function captureViewportBookmark(engine: Viz3DEngine): Omit<ViewportBookmark, "name"> | null {
  const view = engine.getSavedView();
  const state = engine.getViewportState();
  if (!view || !state) return null;
  return { view, activeCellId: state.activeCellId, maximizedCellId: state.maximizedCellId };
}

export function applyViewportBookmark(engine: Viz3DEngine, bookmark: ViewportBookmark): void {
  // 恢复固定观察位置时，取消可能覆盖相机目标的实时跟随。
  for (const id of VIEWPORT_CELL_IDS) engine.setCellFollowTarget(id, null);
  engine.applySavedView(bookmark.view);
  const maximized = engine.getViewportState()?.maximizedCellId;
  if (maximized !== bookmark.maximizedCellId) {
    if (maximized) engine.toggleMaximizeCell(maximized);
    if (bookmark.maximizedCellId) engine.toggleMaximizeCell(bookmark.maximizedCellId);
  }
  engine.setActiveCell(bookmark.activeCellId);
}
