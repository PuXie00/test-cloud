type Point = { x: number; y: number };

/** The DnD end event exposes a measured rectangle, not the actual release event. */
export const trackStructureDragPointer = (doc: Document, activator: PointerEvent) => {
  const events = ["pointermove", "pointerup", "pointercancel"] as const;
  let point: Point | null = { x: activator.clientX, y: activator.clientY };
  let released: Point | null = null;
  const update = (event: PointerEvent) => {
    if (event.pointerId !== activator.pointerId) return;
    if (event.type === "pointercancel") {
      point = null;
      released = null;
      return;
    }
    point = { x: event.clientX, y: event.clientY };
    if (event.type === "pointerup" && event.button === activator.button) released = point;
  };
  for (const name of events) doc.addEventListener(name, update, true);
  return {
    point: () => point,
    releasePoint: () => released,
    stop: () => {
      for (const name of events) doc.removeEventListener(name, update, true);
    },
  };
};
