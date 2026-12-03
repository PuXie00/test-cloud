import { describe, expect, it } from "vitest";
import {
  DRAG_THRESHOLD_PX,
  isOverDragThreshold,
  resolvePointerDownKind,
  resolveViewportDragFinish,
  shouldFinishViewportDrag,
  ViewportTouchGesture,
} from "./viewport-pointer-gestures";

describe("双指相机手势", () => {
  const point = (pointerId: number, x: number, y = 0) => ({ pointerId, clientX: x, clientY: y });
  it("按当前两指的中点和间距计算平移、缩放，最后一指离开后才恢复普通选择", () => {
    const gesture = new ViewportTouchGesture();
    gesture.start(point(1, 0));
    expect(gesture.move(point(1, 10))).toBeNull();
    gesture.start(point(2, 40));
    expect(gesture.move(point(2, 70))).toEqual({ dx: 15, dy: 0, zoomFactor: 0.5 });
    gesture.end(1);
    expect(gesture.navigating).toBe(true);
    expect(gesture.move(point(2, 80))).toBeNull();
    gesture.end(2);
    expect(gesture.navigating).toBe(false);
  });

  it("第三指加入时暂停，恢复双指时从当前位置继续", () => {
    const gesture = new ViewportTouchGesture();
    gesture.start(point(1, 10));
    gesture.start(point(2, 50));
    gesture.start(point(3, 80));
    expect(gesture.move(point(2, 70))).toBeNull();
    gesture.end(3);
    expect(gesture.move(point(2, 90))?.zoomFactor).toBe(0.75);
    gesture.reset();
    expect(gesture.navigating).toBe(false);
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

  it("box-selects replace without shift and additive with shift", () => {
    expect(resolveViewportDragFinish({ additive: false, toggle: true, dx: 6, dy: 0 })).toEqual({
      kind: "boxSelect",
      mode: "replace",
    });
    expect(resolveViewportDragFinish({ additive: true, toggle: false, dx: 0, dy: 6 })).toEqual({
      kind: "boxSelect",
      mode: "additive",
    });
  });
});
