import type { PointerEvent as ReactPointerEvent } from "react";
import { targetWindow } from "@/app/display/target-window";

/** 要早于节目行的按住预览（400ms）。 */
const TOUCH_HOLD_MS = 250;
/** 系统长按约 500ms 就弹右键菜单，行刚亮起来不及移动。晚这么多再弹，仍早于菜单组件自己的 700ms。 */
const MENU_DELAY_MS = 180;
const TOUCH_MOVE_PX = 6;

/** 长按已经弹出右键菜单时，手指再动是在选菜单，不拖这一行。 */
export const isRowMenuOpen = (row: Element) =>
  !!row.closest('[data-slot="context-menu-trigger"][data-state="open"]');

/**
 * 可拖动的列表行，手指落下后分清是滚动列表还是拖动这一行：
 * 上下滑归列表滚动，横着拖立即拿起，按住片刻（行亮起）后往哪个方向都能拖。行要设 touch-pan-y。
 */
export const startTouchRowGesture = (row: HTMLElement, startX: number, startY: number) => {
  let held = false;
  let openMenu: (() => void) | undefined;
  let menuTimer: ReturnType<typeof setTimeout> | undefined;
  const timer = setTimeout(() => {
    held = true;
    row.dataset.touchHeld = "";
  }, TOUCH_HOLD_MS);
  const holdMenu = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const { target, clientX, clientY } = event;
    openMenu = () => {
      end();
      target?.dispatchEvent(new (targetWindow(row).MouseEvent)("contextmenu", {
        bubbles: true, cancelable: true, clientX, clientY,
      }));
    };
    menuTimer = setTimeout(openMenu, MENU_DELAY_MS);
  };
  row.addEventListener("contextmenu", holdMenu, true);
  const end = () => {
    clearTimeout(timer);
    clearTimeout(menuTimer);
    openMenu = undefined;
    row.removeEventListener("contextmenu", holdMenu, true);
    delete row.dataset.touchHeld;
  };
  return {
    isHeld: () => held,
    /** 还没动够时返回 null */
    read: (x: number, y: number): "scroll" | "drag" | null => {
      const dx = Math.abs(x - startX);
      const dy = Math.abs(y - startY);
      if (Math.hypot(dx, dy) < TOUCH_MOVE_PX) return null;
      return held || dx > dy ? "drag" : "scroll";
    },
    end,
    /** 没移动就抬手：长按菜单还没弹的，现在弹 */
    release: () => (openMenu ?? end)(),
  };
};

/** 用指针事件拖动的行：确定是拖动后才调用 onDrag，之后到抬手都不让列表跟着滚。 */
export const watchTouchRow = (event: ReactPointerEvent<HTMLElement>, onDrag: () => void) => {
  if (!event.isPrimary) return;
  const row = event.currentTarget;
  const doc = row.ownerDocument;
  const { pointerId } = event;
  const gesture = startTouchRowGesture(row, event.clientX, event.clientY);
  let dragging = false;

  const stop = (finish = gesture.end) => {
    finish();
    doc.removeEventListener("pointermove", move, true);
    doc.removeEventListener("pointerup", release, true);
    doc.removeEventListener("pointercancel", release, true);
    doc.removeEventListener("touchmove", keepStill, true);
  };
  const move = (next: PointerEvent) => {
    if (dragging || next.pointerId !== pointerId) return;
    if (isRowMenuOpen(row)) return stop();
    const intent = gesture.read(next.clientX, next.clientY);
    if (!intent) return;
    if (intent === "scroll") return stop();
    gesture.end();
    dragging = true;
    onDrag();
  };
  const release = (next: PointerEvent) => {
    if (next.pointerId === pointerId) stop(next.type === "pointerup" ? gesture.release : gesture.end);
  };
  // 只有拦下 touchmove，浏览器才不会把上下拖动当成滚动
  const keepStill = (next: TouchEvent) => {
    if ((dragging || gesture.isHeld()) && next.cancelable) next.preventDefault();
  };
  doc.addEventListener("pointermove", move, true);
  doc.addEventListener("pointerup", release, true);
  doc.addEventListener("pointercancel", release, true);
  doc.addEventListener("touchmove", keepStill, { capture: true, passive: false });
};
