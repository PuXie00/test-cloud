import { targetWindow } from "./target-window";

const LOCK_PX = 6;

export const twoFingerCenter = ({ touches: [a, b] }: TouchEvent) =>
  ({ x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 });

/** 双指先往哪边动就锁定哪边；还没动够时返回 null */
export const twoFingerAxis = (dx: number, dy: number): "x" | "y" | null =>
  Math.hypot(dx, dy) < LOCK_PX ? null : Math.abs(dy) > Math.abs(dx) ? "y" : "x";

/** 跟着手指滚动。滚动位置会取整，返回没滚进去的零头，留到下次再滚，慢慢滑才不会不动。 */
export const scrollWithFingers = (scroller: Element, dy: number): number => {
  const goal = scroller.scrollTop - dy;
  scroller.scrollTop = goal;
  const rest = scroller.scrollTop - goal;
  // 差得多是滚到头了，不留
  return Math.abs(rest) < 1 ? rest : 0;
};

/** 手指所在的滚动区。ownsFinger：单指在这里有自己的操作（拖行、改数值、框选） */
const scrollAreaOf = (target: Element, view: Window) => {
  let ownsFinger = false;
  for (let el: Element | null = target; el; el = el.parentElement) {
    const { overflowY, touchAction } = view.getComputedStyle(el);
    // 推子、滑杆自己管手指，两根手指可以各按各的
    if (touchAction === "none") return null;
    if (touchAction && touchAction !== "auto" && touchAction !== "manipulation") ownsFinger = true;
    if (/^(auto|scroll)$/.test(overflowY) && el.scrollHeight > el.clientHeight) return { scroller: el, ownsFinger };
  }
  return null;
};

/**
 * 双指在列表、面板里上下滑就滚动，手停就停。浏览器自带的双指滚动要滑很远才动，斜一点还会不动，所以自己滚。
 * 单指有自己操作的地方，第二根手指一落下就撤掉已经按出来的操作，滚动不会带着拖行或改数。
 * 点动键（data-hold-to-move）上的手指不算，按住点动不会变成滚动。
 */
export function enableTwoFingerScroll(view: Window) {
  const presses = new Map<number, PointerEvent>();
  let scroller: Element | null = null;
  let last = { x: 0, y: 0 };
  let scrolling = false;

  const press = (event: PointerEvent) => {
    if (event.pointerType !== "touch") return;
    if (event.isPrimary) presses.clear();
    presses.set(event.pointerId, event);
  };
  const lift = (event: PointerEvent) => { presses.delete(event.pointerId); };
  const cancelPresses = () => {
    for (const { target, pointerId, isPrimary } of [...presses.values()]) {
      target?.dispatchEvent(new (targetWindow(target).PointerEvent)("pointercancel", {
        pointerId, pointerType: "touch", isPrimary, bubbles: true,
      }));
    }
    presses.clear();
  };
  const stop = () => { scroller = null; scrolling = false; };

  const start = (event: TouchEvent) => {
    stop();
    // 时间轴自己处理双指，已经拦下了
    if (event.touches.length !== 2 || event.defaultPrevented) return;
    const targets = Array.from(event.touches, (touch) => touch.target as Element);
    if (targets.some((target) => target.closest("[data-hold-to-move]"))) return;
    const [a, b] = targets.map((target) => scrollAreaOf(target, view));
    if (!a || !b || a.scroller !== b.scroller) return;
    scroller = a.scroller;
    last = twoFingerCenter(event);
    if (a.ownsFinger || b.ownsFinger) cancelPresses();
  };
  const move = (event: TouchEvent) => {
    if (!scroller || event.touches.length !== 2) return;
    // 已经在单指滚动，浏览器会接着滚
    if (!event.cancelable) return stop();
    const next = twoFingerCenter(event);
    const dy = next.y - last.y;
    if (!scrolling) {
      const axis = twoFingerAxis(next.x - last.x, dy);
      if (axis === "x") return stop();
      event.preventDefault();
      if (!axis) return;
      scrolling = true;
      cancelPresses();
    }
    event.preventDefault();
    last = { x: next.x, y: next.y - scrollWithFingers(scroller, dy) };
  };
  const end = () => stop();

  view.addEventListener("pointerdown", press, true);
  view.addEventListener("pointerup", lift, true);
  view.addEventListener("pointercancel", lift, true);
  view.addEventListener("touchstart", start, { passive: true });
  view.addEventListener("touchmove", move, { capture: true, passive: false });
  view.addEventListener("touchend", end, true);
  view.addEventListener("touchcancel", end, true);
  return () => {
    view.removeEventListener("pointerdown", press, true);
    view.removeEventListener("pointerup", lift, true);
    view.removeEventListener("pointercancel", lift, true);
    view.removeEventListener("touchstart", start);
    view.removeEventListener("touchmove", move, true);
    view.removeEventListener("touchend", end, true);
    view.removeEventListener("touchcancel", end, true);
  };
}
