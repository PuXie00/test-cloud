import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SavedCameraView, ViewportCellId } from "../types";
import { ViewportManager } from "../viewports/ViewportManager";
import { Viz3DEngine } from "./Viz3DEngine";

/** 画布 800×600：四视图左上主格、右上顶、左下前、右下右 */
const CANVAS = { clientWidth: 800, clientHeight: 600 };
const SLOT = { left: 0, top: 0, width: CANVAS.clientWidth, height: CANVAS.clientHeight };

describe("Viz3DEngine 触摸相机手势", () => {
  let babylon: NullEngine;
  let scene: Scene;
  let manager: ViewportManager;
  let engine: Viz3DEngine;

  const anglesById = () =>
    Object.fromEntries(
      manager.getState().cells.map(({ id }) => {
        const { alpha, beta } = manager.getCell(id).camera;
        return [id, { alpha, beta }];
      }),
    );

  const expectSameView = (actual: SavedCameraView, expected: SavedCameraView) => {
    expect(actual).toMatchObject({ preset: expected.preset, orthographic: expected.orthographic });
    actual.target.forEach((value, index) => expect(value).toBeCloseTo(expected.target[index]!, 9));
    for (const key of ["alpha", "beta", "zoomRadius", "orthoHalfHeight"] as const) {
      expect(actual[key]).toBeCloseTo(expected[key], 9);
    }
  };

  beforeEach(() => {
    babylon = new NullEngine();
    scene = new Scene(babylon);
    manager = new ViewportManager(scene);
    engine = Object.assign(Object.create(Viz3DEngine.prototype) as Viz3DEngine, {
      viewportManager: manager,
      canvas: CANVAS,
    });
  });

  afterEach(() => {
    manager.dispose();
    scene.dispose();
    babylon.dispose();
  });

  it("四视图里三指只转第一根手指按下的那一格", () => {
    manager.setLayout("quad");
    // 左下前视图切成透视才能转；主格本来就是透视，用来确认它不跟着转
    manager.setCellOrthographic("quadBottomLeft", false);
    const before = anglesById();
    expect(engine.activateCellAt(100, 500)).toBe("quadBottomLeft");
    engine.orbitTouch(30, -20);
    const after = anglesById();
    expect(after.quadBottomLeft!.alpha).toBeCloseTo(before.quadBottomLeft!.alpha - 0.3);
    expect(after.quadBottomLeft!.beta).toBeCloseTo(before.quadBottomLeft!.beta + 0.2);
    for (const id of ["main", "quadTopRight", "quadBottomRight"]) {
      expect(after[id]).toEqual(before[id]);
    }
  });

  it("手指按在固定视角格里时三指不转任何一格", () => {
    manager.setLayout("quad");
    const before = anglesById();
    expect(engine.activateCellAt(700, 100)).toBe("quadTopRight");
    engine.orbitTouch(30, -20);
    expect(anglesById()).toEqual(before);
  });

  it.each([
    ["single", "main", 400, 300],
    ["dual", "dualRight", 600, 300],
  ] as const)("%s 布局第三根手指落下时，%s 格退回双指平移缩放之前", (layout, cellId, x, y) => {
    manager.setLayout(layout);
    manager.render(scene, SLOT);
    expect(engine.activateCellAt(x, y)).toBe(cellId);
    const cell = manager.getCell(cellId as ViewportCellId);
    const before = cell.getSavedView();
    const undo = engine.captureTouchView();
    engine.panAndZoomTouch(40, 25, 0.5);
    engine.panAndZoomTouch(-10, 5, 0.8);
    expect(cell.getSavedView().zoomRadius).toBeCloseTo(before.zoomRadius * 0.4);
    // 撤回时当前格已换走，也只退回记下的那一格
    manager.setActiveCell("main");
    undo!();
    expectSameView(cell.getSavedView(), before);
  });
});
