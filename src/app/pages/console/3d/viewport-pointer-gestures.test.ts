import { describe, expect, it } from "vitest";
import {
  DRAG_THRESHOLD_PX,
  isOverDragThreshold,
  resolvePointerDownKind,
  resolveViewportDragFinish,
  shouldFinishViewportDrag,
  ViewportTouchGesture,
} from "./viewport-pointer-gestures";

const point = (pointerId: number, x: number, y = 0) => ({ pointerId, clientX: x, clientY: y });

describe("双指相机手势", () => {
  it("记着正按下的手指，抬起后清掉：长按弹菜单时要重新捕获它们", () => {
    const gesture = new ViewportTouchGesture();
    gesture.start(point(7, 0));
    expect(gesture.pressedIds).toEqual([7]);
    gesture.end(7);
    expect(gesture.pressedIds).toEqual([]);
  });

  it("按当前两指的中点转视角、按间距缩放，最后一指离开后才恢复普通选择", () => {
    const gesture = new ViewportTouchGesture();
    expect(gesture.start(point(1, 0))).toBeNull();
    expect(gesture.move(point(1, 10))).toBeNull();
    expect(gesture.start(point(2, 40))).toBe("orbitZoom");
    expect(gesture.move(point(2, 70))).toEqual({ kind: "orbitZoom", dx: 15, dy: 0, zoomFactor: 0.5 });
    gesture.end(1);
    expect(gesture.navigating).toBe(true);
    expect(gesture.move(point(2, 80))).toBeNull();
    gesture.end(2);
    expect(gesture.navigating).toBe(false);
  });

  it("双指中途抬起一指再放下，接着转动缩放，不重新开始", () => {
    const gesture = new ViewportTouchGesture();
    gesture.start(point(1, 10));
    gesture.start(point(2, 50));
    gesture.end(2);
    expect(gesture.start(point(2, 50))).toBeNull();
    expect(gesture.move(point(2, 90))).toEqual({ kind: "orbitZoom", dx: 20, dy: 0, zoomFactor: 0.5 });
  });
});

describe("三指平移手势", () => {
  const panGesture = () => {
    const gesture = new ViewportTouchGesture();
    gesture.start(point(1, 0));
    gesture.start(point(2, 40));
    expect(gesture.start(point(3, 80))).toBe("pan");
    return gesture;
  };

  it("第三根手指落下改为平移，按三指中心点的位移移动", () => {
    const gesture = panGesture();
    expect(gesture).toMatchObject({ navigating: true, panning: true });
    // 三指一起右移 30、下移 12：中心点也移 30、12，分摊到每根手指的移动上
    const frames = [
      gesture.move(point(1, 30, 12)),
      gesture.move(point(2, 70, 12)),
      gesture.move(point(3, 110, 12)),
    ];
    expect(frames).toEqual(Array(3).fill({ kind: "pan", dx: 10, dy: 4 }));
    // 只有一根手指动：中心点移它的三分之一
    expect(gesture.move(point(1, 0, 12))).toEqual({ kind: "pan", dx: -10, dy: 0 });
  });

  it("中途抬起一两根手指只停住，不变成双指转动缩放或单指操作，全部抬起后重新识别", () => {
    const gesture = panGesture();
    gesture.end(3);
    expect(gesture.move(point(1, 20))).toBeNull();
    expect(gesture.move(point(2, 90))).toBeNull();
    gesture.end(2);
    expect(gesture.move(point(1, 40))).toBeNull();
    expect(gesture).toMatchObject({ navigating: true, panning: true });
    gesture.end(1);
    expect(gesture).toMatchObject({ navigating: false, panning: false });

    expect(gesture.start(point(4, 0))).toBeNull();
    expect(gesture.navigating).toBe(false);
    expect(gesture.start(point(5, 40))).toBe("orbitZoom");
    expect(gesture.move(point(5, 60))?.kind).toBe("orbitZoom");
  });

  it("抬起的手指再放下凑够三指接着平移，不再算一次新的平移开始", () => {
    const gesture = panGesture();
    gesture.end(2);
    expect(gesture.start(point(2, 40))).toBeNull();
    expect(gesture.move(point(2, 70))).toEqual({ kind: "pan", dx: 10, dy: 0 });
  });

  it("多于三指时按所有手指的中心点平移", () => {
    const gesture = panGesture();
    expect(gesture.start(point(4, 120))).toBeNull();
    expect(gesture.move(point(4, 160, -20))).toEqual({ kind: "pan", dx: 10, dy: -5 });
  });

  it("窗口失焦等重置后回到初始状态", () => {
    const gesture = panGesture();
    gesture.reset();
    expect(gesture).toMatchObject({ navigating: false, panning: false });
    expect(gesture.start(point(1, 0))).toBeNull();
    expect(gesture.move(point(1, 10))).toBeNull();
  });
});

describe("resolvePointerDownKind", () => {
  it("routes left to boxSelect, middle to camera, others ignore", () => {
    expect(resolvePointerDownKind(0)).toBe("boxSelect");
    expect(resolvePointerDownKind(1)).toBe("camera");
    expect(resolvePointerDownKind(2)).toBe("ignore");
  });
});

describe("isOverDragThreshold", () => {
  it("treats movement within 5px as a click", () => {
    expect(isOverDragThreshold(DRAG_THRESHOLD_PX, 0)).toBe(false);
    expect(isOverDragThreshold(0, DRAG_THRESHOLD_PX)).toBe(false);
    expect(isOverDragThreshold(DRAG_THRESHOLD_PX + 1, 0)).toBe(true);
    expect(isOverDragThreshold(0, DRAG_THRESHOLD_PX + 1)).toBe(true);
    expect(isOverDragThreshold(-6, 0)).toBe(true);
    expect(isOverDragThreshold(0, -6)).toBe(true);
  });
});

describe("shouldFinishViewportDrag", () => {
  it("only finishes on primary button up", () => {
    expect(shouldFinishViewportDrag(0)).toBe(true);
    expect(shouldFinishViewportDrag(1)).toBe(false);
    expect(shouldFinishViewportDrag(2)).toBe(false);
  });
});

describe("resolveViewportDragFinish", () => {
  it("picks single on click; shift+click still picks single", () => {
    expect(resolveViewportDragFinish({ additive: false, toggle: false, dx: 0, dy: 0 })).toEqual({
      kind: "pick",
      mode: "single",
    });
    expect(resolveViewportDragFinish({ additive: true, toggle: false, dx: 3, dy: 3 })).toEqual({
      kind: "pick",
      mode: "single",
    });
  });

  it("toggles the clicked model when Ctrl or Command is held", () => {
    expect(resolveViewportDragFinish({ additive: false, toggle: true, dx: 2, dy: 1 })).toEqual({
      kind: "pick",
      mode: "toggle",
    });
  });

  it("uses Alt for single-target deselection and ignores Alt-drag", () => {
    const modifiers = { additive: true, toggle: true, deselect: true };
    expect(resolveViewportDragFinish({ ...modifiers, dx: 1, dy: -2 })).toEqual({
      kind: "pick",
      mode: "deselect",
    });
    expect(resolveViewportDragFinish({ ...modifiers, dx: 6, dy: 0 })).toEqual({ kind: "ignore" });
  });

  it("box-selects replace without modifiers, toggles with Ctrl or the Select key, adds with shift", () => {
    expect(resolveViewportDragFinish({ additive: false, toggle: false, dx: 6, dy: 0 })).toEqual({
      kind: "boxSelect",
      mode: "replace",
    });
    expect(resolveViewportDragFinish({ additive: false, toggle: true, dx: 6, dy: 0 })).toEqual({
      kind: "boxSelect",
      mode: "toggle",
    });
    expect(resolveViewportDragFinish({ additive: true, toggle: false, dx: 0, dy: 6 })).toEqual({
      kind: "boxSelect",
      mode: "additive",
    });
  });
});
