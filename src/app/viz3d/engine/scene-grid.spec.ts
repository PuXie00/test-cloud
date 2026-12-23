import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { expect, it } from "vitest";
import { SceneManager } from "./SceneManager";
import { THEME_FALLBACK } from "./ThemeBridge";

it("隐藏地面网格后可恢复原尺寸或更换尺寸，切换主题时保持隐藏", () => {
  const engine = new NullEngine();
  const manager = new SceneManager(engine, THEME_FALLBACK);
  const grid = () => manager.scene.getMeshByName("viz3d-ground-grid")!;
  try {
    const initial = grid();
    manager.setGridSize(0);
    expect(grid().isEnabled()).toBe(false);
    expect(manager.getGridSize()).toBe(0);
    manager.setGridSize(20);
    expect(grid()).toBe(initial);
    expect(grid().isEnabled()).toBe(true);

    manager.setGridSize(0);
    manager.applyColors(THEME_FALLBACK);
    expect(grid().isEnabled()).toBe(false);
    manager.setGridSize(40);
    expect(grid().isEnabled()).toBe(true);
    expect(manager.getGridSize()).toBe(40);
  } finally {
    manager.dispose();
    engine.dispose();
  }
});
