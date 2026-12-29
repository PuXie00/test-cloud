import { useRef } from "react";
export { hasAdditiveSelectionModifier as isAdditiveClick } from "../../../hooks/selection-range";

/** 按下后横向移动超过这个距离才算拖动，松手时不再当作一次单击 */
export const DRAG_CLICK_THRESHOLD_PX = 3;
/** 手指点的时候会抖，横移超过这么多才算拖，不然点一下就把位姿带偏了 */
const TOUCH_DRAG_THRESHOLD_PX = 14;
export const dragThresholdOf = (event: { pointerType?: string }): number =>
  event.pointerType === "touch" ? TOUCH_DRAG_THRESHOLD_PX : DRAG_CLICK_THRESHOLD_PX;

/**
 * 拖完松手浏览器还会在这个块上补一次 click，别让它改选中：
 * 按下时清掉记号，拖过了就记下，自己的 click 先问一下是不是拖完补的。
 */
export const useDragClickGuard = () => {
  const draggedRef = useRef(false);
  return {
    pressStarted: () => {
      draggedRef.current = false;
    },
    dragEnded: () => {
      draggedRef.current = true;
    },
    consumeDragClick: (): boolean => {
      const dragged = draggedRef.current;
      draggedRef.current = false;
      return dragged;
    },
  };
};

/** 两次按下隔得这么近、这么快才算双击；500 毫秒和系统默认的双击一致 */
const DOUBLE_PRESS_MS = 500;
const DOUBLE_PRESS_MOUSE_PX = 5;
const DOUBLE_PRESS_TOUCH_PX = 20;

/**
 * 按下时自己认双击：第一下会把游标挪到指针底下，第二下就落在游标上，浏览器的 dblclick 到不了轨道；
 * 触屏也常常没有 dblclick。中间拖过就调 cancel，不和下一次按下凑成双击。
 */
export const useDoublePress = () => {
  const lastRef = useRef<{ at: number; x: number; y: number } | null>(null);
  return {
    press: (event: Pick<PointerEvent, "timeStamp" | "clientX" | "clientY" | "pointerType">): boolean => {
      const near = event.pointerType === "touch" ? DOUBLE_PRESS_TOUCH_PX : DOUBLE_PRESS_MOUSE_PX;
      const last = lastRef.current;
      const double =
        last !== null &&
        event.timeStamp - last.at < DOUBLE_PRESS_MS &&
        Math.abs(event.clientX - last.x) < near &&
        Math.abs(event.clientY - last.y) < near;
      lastRef.current = double ? null : { at: event.timeStamp, x: event.clientX, y: event.clientY };
      return double;
    },
    cancel: () => {
      lastRef.current = null;
    },
  };
};

/** 框选松手后浏览器还会补一次 click（落在哪个元素上说不准），整个窗口吞掉这一次 */
export const suppressNextClick = (view: Window) => {
  const stop = (event: MouseEvent) => {
    event.stopPropagation();
    event.preventDefault();
  };
  view.addEventListener("click", stop, { capture: true, once: true });
  view.setTimeout(() => view.removeEventListener("click", stop, { capture: true }), 0);
};
