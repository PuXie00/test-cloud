import type { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera";
import { Camera } from "@babylonjs/core/Cameras/camera";
import type { ArcRotateCameraKeyboardMoveInput } from "@babylonjs/core/Cameras/Inputs/arcRotateCameraKeyboardMoveInput";
import type { ArcRotateCameraPointersInput } from "@babylonjs/core/Cameras/Inputs/arcRotateCameraPointersInput";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import type { IKeyboardEvent, IPointerEvent } from "@babylonjs/core/Events/deviceInputEvents";
import { KeyboardEventTypes, KeyboardInfo } from "@babylonjs/core/Events/keyboardEvents";
import { Scene } from "@babylonjs/core/scene";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SavedView } from "../types";
import { ViewportManager } from "./ViewportManager";

const SLOT = { left: 0, top: 0, width: 800, height: 600 };

/** 走一遍 Babylon 的鼠标拖转：Alt+中键按下、拖动、松开，再逐帧把惯性滑完 */
const mouseOrbit = (camera: ArcRotateCamera, dx: number, dy: number): void => {
  const pointers = camera.inputs.attached.pointers as ArcRotateCameraPointersInput;
  const altMiddle = { button: 1, altKey: true, ctrlKey: false, shiftKey: false } as IPointerEvent;
  pointers.onButtonDown(altMiddle);
  pointers.onTouch(null, dx, dy);
  pointers.onButtonUp(altMiddle);
  for (let frame = 0; frame < 300; frame += 1) camera.update();
};

const anglesOf = (camera: ArcRotateCamera) => ({ alpha: camera.alpha, beta: camera.beta });

describe("ViewportManager 单 / 双 / 四视图", () => {
  let babylon: NullEngine;
  let scene: Scene;
  let manager: ViewportManager;

  beforeEach(() => {
    babylon = new NullEngine();
    scene = new Scene(babylon);
    manager = new ViewportManager(scene);
  });

  afterEach(() => {
    manager.dispose();
    scene.dispose();
    babylon.dispose();
  });

  it("四视图主透视格在左上，其余右上顶、左下前、右下右", () => {
    manager.setLayout("quad");
    const cells = manager.getState().cells;
    expect(cells.map((cell) => [cell.id, cell.preset, cell.orthographic])).toEqual([
      ["main", "persp", false],
      ["quadTopRight", "top", true],
      ["quadBottomLeft", "front", true],
      ["quadBottomRight", "side", true],
    ]);
    expect(cells[0]!.rect).toEqual({ left: 0, top: 0, width: 0.5, height: 0.5 });
    expect(cells[1]!.rect).toEqual({ left: 0.5, top: 0, width: 0.5, height: 0.5 });
  });

  it("切布局不重置任何一格的相机", () => {
    const main = manager.getCell("main").camera;
    main.alpha = 1.1;
    main.radius = 33;
    manager.setLayout("quad");
    manager.getCell("quadTopRight").setFocalLength(85);
    manager.setLayout("dual");
    manager.setLayout("single");
    manager.setLayout("quad");
    expect(manager.getCell("main").camera).toBe(main);
    expect(main.alpha).toBeCloseTo(1.1);
    expect(main.radius).toBeCloseTo(33);
    expect(manager.getCell("quadTopRight").getFocalLength()).toBe(85);
  });

  it("每格自己切视角和透视 / 正交，互不影响", () => {
    manager.setLayout("quad");
    manager.setCellView("quadTopRight", "left");
    manager.setCellOrthographic("main", true);
    manager.setCellOrthographic("quadBottomLeft", false);

    const byId = new Map(manager.getState().cells.map((cell) => [cell.id, cell]));
    expect(byId.get("quadTopRight")).toMatchObject({ preset: "left", orthographic: true });
    expect(byId.get("main")).toMatchObject({ preset: "persp", orthographic: true });
    // 正交预设切成透视：保持角度，预设变回透视
    expect(byId.get("quadBottomLeft")).toMatchObject({ preset: "persp", orthographic: false });
    expect(byId.get("quadBottomRight")).toMatchObject({ preset: "side", orthographic: true });
    expect(manager.getCell("main").camera.mode).toBe(Camera.ORTHOGRAPHIC_CAMERA);
  });

  it("正交格之间切视角：旧视角的旋转锁不把新视角夹回去", () => {
    manager.setLayout("quad");
    manager.setCellView("quadBottomLeft", "side");
    manager.setActiveCell("quadBottomLeft");
    manager.render(scene, SLOT);
    const camera = manager.getCell("quadBottomLeft").camera;
    expect(camera.position.x).toBeCloseTo(14);
    expect(camera.position.z).toBeCloseTo(0);
    manager.setCellView("quadBottomLeft", "top");
    manager.render(scene, SLOT);
    expect(camera.position.y).toBeGreaterThan(13);
  });

  it("正交格锁旋转，透视格可转", () => {
    manager.setLayout("quad");
    const top = manager.getCell("quadTopRight").camera;
    expect(top.lowerAlphaLimit).toBe(top.upperAlphaLimit);
    const main = manager.getCell("main").camera;
    expect(main.lowerAlphaLimit).toBeNull();
  });

  it.each(["top", "persp"] as const)("%s 视图触摸平移后按比例缩放，重画保留构图", (preset) => {
    manager.setCellView("main", preset);
    manager.render(scene, SLOT);
    const cell = manager.getCell("main");
    const before = cell.getSavedView();
    cell.panTouch(40, 25, SLOT.height);
    cell.zoomTouch(0.5);
    manager.render(scene, SLOT);
    const after = cell.getSavedView();
    expect(after.target).not.toEqual(before.target);
    expect(after.zoomRadius).toBeCloseTo(before.zoomRadius * 0.5);
    if (preset === "top") expect(after.orthoHalfHeight).toBeCloseTo(before.orthoHalfHeight * 0.5);
  });

  it.each(["persp", "iso"] as const)("%s 视图双指转视角和鼠标 Alt+中键拖转同向同量，但手停就停", (preset) => {
    manager.setCellView("main", preset);
    const cell = manager.getCell("main");
    const { camera } = cell;
    const start = anglesOf(camera);
    mouseOrbit(camera, 30, -20);
    const mouse = { alpha: camera.alpha - start.alpha, beta: camera.beta - start.beta };
    // 鼠标每像素 0.01 弧度：右拖 alpha 变小，上拖 beta 变大
    expect(mouse.alpha).toBeCloseTo(-0.3, 2);
    expect(mouse.beta).toBeCloseTo(0.2, 2);

    camera.alpha = start.alpha;
    camera.beta = start.beta;
    expect(cell.orbitTouch(30, -20)).toBe(true);
    expect(camera.alpha - start.alpha).toBeCloseTo(mouse.alpha, 3);
    expect(camera.beta - start.beta).toBeCloseTo(mouse.beta, 3);
    // 不带惯性：之后的帧不再接着转
    const stopped = anglesOf(camera);
    for (let frame = 0; frame < 30; frame += 1) camera.update();
    expect(anglesOf(camera)).toEqual(stopped);
    expect(cell.getPreset()).toBe(preset);
    expect(cell.isOrthographic()).toBe(false);
  });

  it("双指转视角和鼠标一样受俯仰上下限约束", () => {
    const cell = manager.getCell("main");
    cell.orbitTouch(0, 100_000);
    expect(cell.camera.beta).toBe(cell.camera.lowerBetaLimit);
    cell.orbitTouch(0, -100_000);
    expect(cell.camera.beta).toBe(cell.camera.upperBetaLimit);
  });

  it.each(["top", "front", "side"] as const)("%s 固定视角鼠标转不动，双指也不转，视图不变", (preset) => {
    manager.setCellView("main", preset);
    const cell = manager.getCell("main");
    const start = anglesOf(cell.camera);
    mouseOrbit(cell.camera, 30, -20);
    expect(cell.camera.alpha).toBeCloseTo(start.alpha, 9);
    expect(cell.camera.beta).toBeCloseTo(start.beta, 9);

    expect(cell.orbitTouch(30, -20)).toBe(false);
    expect(cell.camera.alpha).toBeCloseTo(start.alpha, 9);
    expect(cell.camera.beta).toBeCloseTo(start.beta, 9);
    expect(cell.getPreset()).toBe(preset);
    expect(cell.isOrthographic()).toBe(true);
  });

  it("固定视角切成透视后，双指和鼠标一样能转，视图都变成透视", () => {
    manager.setCellView("main", "front");
    manager.setCellOrthographic("main", false);
    const cell = manager.getCell("main");
    const { camera } = cell;
    const start = anglesOf(camera);
    mouseOrbit(camera, 30, 0);
    const mouseAlpha = camera.alpha - start.alpha;
    expect(mouseAlpha).toBeCloseTo(-0.3, 2);

    camera.alpha = start.alpha;
    expect(cell.orbitTouch(30, 0)).toBe(true);
    expect(camera.alpha - start.alpha).toBeCloseTo(mouseAlpha, 3);
    expect(camera.beta).toBeCloseTo(start.beta, 9);
    expect(cell.getPreset()).toBe("persp");
  });

  it("相机不再接方向键（留给按键点动），+ - 缩放键照旧", () => {
    const { camera } = manager.getCell("main");
    const keyboard = camera.inputs.attached.keyboard as ArcRotateCameraKeyboardMoveInput;
    const press = (keyCode: number) => {
      const event = { keyCode, ctrlKey: false, altKey: false, metaKey: false, preventDefault: () => {} };
      scene.onKeyboardObservable.notifyObservers(new KeyboardInfo(KeyboardEventTypes.KEYDOWN, event as IKeyboardEvent));
      for (let frame = 0; frame < 30; frame += 1) camera.update();
      scene.onKeyboardObservable.notifyObservers(new KeyboardInfo(KeyboardEventTypes.KEYUP, event as IKeyboardEvent));
      for (let frame = 0; frame < 300; frame += 1) camera.update();
    };
    const start = anglesOf(camera);
    for (const keyCode of [37, 38, 39, 40]) press(keyCode);
    expect(anglesOf(camera)).toEqual(start);
    expect([keyboard.keysUp, keyboard.keysDown, keyboard.keysLeft, keyboard.keysRight]).toEqual([[], [], [], []]);
    expect(keyboard.keysZoomIn).toEqual([187, 107]);
    expect(keyboard.keysZoomOut).toEqual([189, 109]);

    // 对照：同样按法，把 ↑ 键交还给相机就会转
    keyboard.keysUp = [38];
    press(38);
    expect(camera.beta).not.toBeCloseTo(start.beta, 3);
  });

  describe("双指转视角与聚焦过渡", () => {
    const FOCUS = { x: 5, y: 1, z: -3 };
    /** 过渡早该播完的时刻 */
    const afterFocus = () => performance.now() + 10_000;
    const expectTarget = (cell: ReturnType<ViewportManager["getCell"]>, expected: typeof FOCUS) => {
      const { target } = cell.getPose();
      for (const axis of ["x", "y", "z"] as const) expect(target[axis]).toBeCloseTo(expected[axis], 9);
    };

    it("过渡进行中双指转：停掉过渡，照常转", () => {
      const cell = manager.getCell("main");
      const start = anglesOf(cell.camera);
      cell.focusAnimated(FOCUS, 6, 3);
      expect(cell.orbitTouch(30, -20)).toBe(true);
      expect(cell.camera.alpha).toBeCloseTo(start.alpha - 0.3);
      expect(cell.camera.beta).toBeCloseTo(start.beta + 0.2);
      // 过渡停了：之后的帧不再把目标点带去聚焦中心
      cell.tick(afterFocus());
      expectTarget(cell, { x: 0, y: 0, z: 0 });
      expect(cell.camera.alpha).toBeCloseTo(start.alpha - 0.3);
    });

    it.each([
      ["正交固定视角锁旋转", () => manager.setCellView("main", "top"), 30, -20],
      ["跟随物体锁旋转", () => manager.setCellFollowTarget("main", "7"), 30, -20],
      ["手指没动", () => {}, 0, 0],
    ] as const)("%s时双指拖不打断过渡，过渡照常播完", (_, setup, dx, dy) => {
      setup();
      const cell = manager.getCell("main");
      cell.focusAnimated(FOCUS, 6, 3);
      expect(cell.orbitTouch(dx, dy)).toBe(false);
      cell.tick(afterFocus());
      expectTarget(cell, FOCUS);
    });
  });

  it("跟随物体时鼠标转不动，双指也不转", () => {
    manager.setCellFollowTarget("main", "7");
    const cell = manager.getCell("main");
    const start = anglesOf(cell.camera);
    mouseOrbit(cell.camera, 30, -20);
    expect(cell.camera.alpha).toBeCloseTo(start.alpha, 9);
    expect(cell.orbitTouch(30, -20)).toBe(false);
    expect(cell.camera.alpha).toBeCloseTo(start.alpha, 9);
    expect(cell.camera.beta).toBeCloseTo(start.beta, 9);
  });

  it("方向立方体切到底视时保留当前目标和缩放，并稳定显示台口在上", () => {
    const cell = manager.getCell("main");
    const previous = cell.getSavedView();
    cell.applySavedView({ ...previous, target: [12, 2, -9], zoomRadius: 22, orthoHalfHeight: 11 });
    const listener = vi.fn();
    const stop = cell.observeOrientation(listener);
    manager.setCellView("main", "bottom", true);
    manager.render(scene, SLOT);
    const saved = cell.getSavedView();
    expect(saved.target).toEqual([12, 2, -9]);
    expect(saved.orthoHalfHeight).toBeCloseTo(22 * Math.tan(cell.camera.fov / 2));
    expect(cell.isOrthographic()).toBe(true);
    const orientation = listener.mock.lastCall![0];
    expect(orientation.towardCamera.y).toBeCloseTo(-1, 5);
    expect(orientation.up.z).toBeCloseTo(1, 5);
    expect(orientation.right.x).toBeCloseTo(-1, 5);
    stop();
  });

  it("每格方向独立，只旋转很小角度也会通知；取消订阅后不再通知", () => {
    manager.setLayout("dual");
    const main = manager.getCell("main");
    const listener = vi.fn();
    const other = vi.fn();
    const stopMain = main.observeOrientation(listener);
    const stopOther = manager.getCell("dualRight").observeOrientation(other);
    manager.render(scene, SLOT);
    listener.mockClear();
    other.mockClear();
    main.camera.alpha += 0.015;
    manager.render(scene, SLOT);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
    stopMain();
    main.camera.alpha += 0.015;
    manager.render(scene, SLOT);
    expect(listener).toHaveBeenCalledTimes(1);
    stopOther();
  });

  it("按格找相机：拾取落在光标所在格", () => {
    manager.setLayout("quad");
    expect(manager.getCellIdAt(100, 100, SLOT)).toBe("main");
    expect(manager.getCellIdAt(700, 100, SLOT)).toBe("quadTopRight");
    expect(manager.getCellIdAt(100, 500, SLOT)).toBe("quadBottomLeft");
    const target = manager.getPickTarget(700, 500, SLOT);
    expect(target?.cellId).toBe("quadBottomRight");
    expect(target?.camera).toBe(manager.getCell("quadBottomRight").camera);
    expect(target?.screenRect).toEqual({ left: 400, top: 300, width: 400, height: 300 });
  });

  it("当前格最后渲染，其余可见格都画", () => {
    manager.setLayout("quad");
    manager.setActiveCell("quadBottomLeft");
    manager.render(scene, SLOT);
    const order = scene.activeCameras?.map((camera) => camera.name);
    expect(order).toHaveLength(4);
    expect(order?.at(-1)).toBe("viz3d-cell-quadBottomLeft");

    manager.setLayout("single");
    manager.render(scene, SLOT);
    expect(scene.activeCameras?.map((camera) => camera.name)).toEqual(["viz3d-cell-main"]);
    // 切到单视图，当前格不在其中就回到主格
    expect(manager.getActiveCellId()).toBe("main");
  });

  it("各格视口按格子位置设置（GL 坐标自下而上）", () => {
    manager.setLayout("quad");
    manager.setSplit({ x: 0.25, y: 0.5 });
    manager.render(scene, SLOT);
    const topLeft = manager.getCell("main").camera.viewport;
    expect([topLeft.x, topLeft.y, topLeft.width, topLeft.height]).toEqual([0, 0.5, 0.25, 0.5]);
    const bottomRight = manager.getCell("quadBottomRight").camera.viewport;
    expect([bottomRight.x, bottomRight.y, bottomRight.width, bottomRight.height]).toEqual([
      0.25, 0, 0.75, 0.5,
    ]);
  });

  it("最大化一格，再调一次还原；切布局也会还原", () => {
    manager.setLayout("quad");
    manager.toggleMaximize("quadBottomRight");
    expect(manager.getVisibleCellIds()).toEqual(["quadBottomRight"]);
    expect(manager.getActiveCellId()).toBe("quadBottomRight");
    expect(manager.getState().cells[0]!.rect).toEqual({ left: 0, top: 0, width: 1, height: 1 });
    manager.toggleMaximize("quadBottomRight");
    expect(manager.getVisibleCellIds()).toHaveLength(4);

    manager.toggleMaximize("quadTopRight");
    manager.setLayout("quad");
    expect(manager.getMaximizedCellId()).toBeNull();
  });

  it("屏幕标签固定在主透视格，不随当前格跳；最大化别的格时在放大的那格", () => {
    expect(manager.getLabelCellId()).toBe("main");
    manager.setLayout("dual");
    manager.setActiveCell("dualRight");
    expect(manager.getLabelCellId()).toBe("main");
    manager.setLayout("quad");
    manager.setActiveCell("quadBottomRight");
    expect(manager.getLabelCellId()).toBe("main");
    manager.toggleMaximize("quadBottomLeft");
    expect(manager.getLabelCellId()).toBe("quadBottomLeft");
    manager.toggleMaximize("quadBottomLeft");
    manager.toggleMaximize("main");
    expect(manager.getLabelCellId()).toBe("main");
  });

  it("单视图不能最大化", () => {
    manager.toggleMaximize("main");
    expect(manager.getMaximizedCellId()).toBeNull();
  });

  it("跟随按格设置，跟随时也锁旋转", () => {
    manager.setLayout("dual");
    manager.setCellFollowTarget("main", "7");
    const following: string[] = [];
    manager.forEachFollowingCell((cell, objectId) => following.push(`${cell.id}:${objectId}`));
    expect(following).toEqual(["main:7"]);
    const main = manager.getCell("main").camera;
    expect(main.lowerAlphaLimit).toBe(main.upperAlphaLimit);
    manager.setCellFollowTarget("main", null);
    expect(main.lowerAlphaLimit).toBeNull();
  });

  it("视图落盘再恢复：主格在顶层，其余格和布局、分隔都还原", () => {
    manager.setLayout("quad");
    manager.setSplit({ x: 0.4, y: 0.5 });
    manager.setCellView("quadTopRight", "back");
    manager.getCell("main").camera.alpha = 0.7;
    const saved: SavedView = { ...manager.getSavedView(), gridSize: 20 };
    expect(saved.preset).toBe("persp");
    expect(saved.alpha).toBeCloseTo(0.7);
    expect(saved.cells?.quadTopRight?.preset).toBe("back");
    expect(saved.layout).toBe("quad");
    expect(saved.split).toEqual({ x: 0.4, y: 0.5 });

    const restored = new ViewportManager(scene);
    restored.applySavedView(saved);
    expect(restored.getLayout()).toBe("quad");
    expect(restored.getSplit()).toEqual({ x: 0.4, y: 0.5 });
    expect(restored.getCell("quadTopRight").getPreset()).toBe("back");
    expect(restored.getCell("main").camera.alpha).toBeCloseTo(0.7);
    restored.dispose();
  });

  it("旧工程视图（只有主格）照常恢复，其余格保持默认", () => {
    const legacy: SavedView = {
      target: [1, 0, 2],
      alpha: 0.3,
      beta: 1,
      zoomRadius: 20,
      orthoHalfHeight: 10,
      preset: "top",
      focalLengthMm: 50,
      gridSize: 20,
    };
    manager.applySavedView(legacy);
    expect(manager.getLayout()).toBe("single");
    expect(manager.getCell("main").getPreset()).toBe("top");
    expect(manager.getCell("main").isOrthographic()).toBe(true);
    expect(manager.getCell("quadBottomLeft").getPreset()).toBe("front");
  });

  it("恢复手动切换的正交投影与缩放", () => {
    manager.setCellOrthographic("main", true);
    const saved: SavedView = { ...manager.getSavedView(), gridSize: 20 };
    expect(saved.preset).toBe("persp");
    expect(saved.orthographic).toBe(true);
    manager.setCellOrthographic("main", false);
    manager.applySavedView(saved);
    expect(manager.getCell("main").isOrthographic()).toBe(true);
    expect(manager.getSavedView().orthoHalfHeight).toBeCloseTo(saved.orthoHalfHeight);
  });

  it("保存后再套同一份视图不打断最大化", () => {
    manager.setLayout("quad");
    manager.toggleMaximize("quadTopRight");
    const saved: SavedView = { ...manager.getSavedView(), gridSize: 20 };
    manager.applySavedView(saved);
    expect(manager.getMaximizedCellId()).toBe("quadTopRight");
  });
});
