/** Window listeners also work in detached display windows. Other fingers cannot move or finish this drag. */
export const followDragPointer = (
  view: Window,
  pointerId: number,
  onMove: (event: PointerEvent) => void,
  onUp?: (event: PointerEvent) => void,
  onCancel?: () => void,
): (() => void) => {
  const move = (event: PointerEvent) => {
    if (event.pointerId === pointerId) onMove(event);
  };
  const up = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    stop();
    onUp?.(event);
  };
  const cancel = () => {
    stop();
    onCancel?.();
  };
  const pointerCancel = (event: PointerEvent) => {
    if (event.pointerId === pointerId) cancel();
  };
  const stop = () => {
    view.removeEventListener("pointermove", move);
    view.removeEventListener("pointerup", up);
    view.removeEventListener("pointercancel", pointerCancel);
    view.removeEventListener("blur", cancel);
  };
  view.addEventListener("pointermove", move);
  view.addEventListener("pointerup", up);
  view.addEventListener("pointercancel", pointerCancel);
  view.addEventListener("blur", cancel);
  return stop;
};
