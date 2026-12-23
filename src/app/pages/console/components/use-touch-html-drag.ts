import { useEffect, useRef, type TouchEvent as ReactTouchEvent } from "react";
import { isRowMenuOpen, startTouchRowGesture } from "@/app/components/ics/touch-row-gesture";
import { targetWindow } from "@/app/display/target-window";

export const isNestedDragControl = (source: HTMLElement, target: EventTarget | null) => {
  if (!(target instanceof targetWindow(source).Element)) return false;
  const control = target.closest("button, input, select, textarea, a, [role=button], [contenteditable=true]");
  return !!control && control !== source && source.contains(control);
};

/**
 * Use the existing HTML drag sources and drop targets for a finger in the same display.
 * inList: the source is a row of a scrolling list, so vertical swipes keep scrolling it.
 */
export const useTouchHtmlDrag = ({ inList = false }: { inList?: boolean } = {}) => {
  const cancelCurrent = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelCurrent.current?.(), []);

  return (start: ReactTouchEvent<HTMLElement>) => {
    cancelCurrent.current?.();
    const source = start.currentTarget;
    if (!source.draggable || start.touches.length !== 1 || isNestedDragControl(source, start.target)) return;
    const doc = source.ownerDocument;
    const view = targetWindow(source);
    const first = start.touches[0];
    let point = first;
    let transfer: DataTransfer | undefined;
    let over: Element | null = null;
    let preview: HTMLElement | undefined;
    let frame = 0;
    let finished = false;
    const gesture = inList ? startTouchRowGesture(source, first.clientX, first.clientY) : null;

    const send = (target: Element, type: string, relatedTarget?: Element | null) =>
      target.dispatchEvent(new view.DragEvent(type, {
        bubbles: true, cancelable: true, dataTransfer: transfer,
        clientX: point.clientX, clientY: point.clientY, relatedTarget,
      }));

    const updateTarget = () => {
      const target = doc.elementFromPoint(point.clientX, point.clientY);
      if (target !== over) {
        if (over) send(over, "dragleave", target);
        if (target) send(target, "dragenter", over);
        over = target;
      }
      return target && !send(target, "dragover") ? target : null;
    };
    const scrollAtEdge = () => {
      if (!source.isConnected || !source.draggable) return cancel();
      for (let el = over; el; el = el.parentElement) {
        if (!(el instanceof view.HTMLElement)) continue;
        if (el.scrollHeight <= el.clientHeight || !/^(auto|scroll)$/.test(view.getComputedStyle(el).overflowY)) continue;
        const rect = el.getBoundingClientRect();
        const edge = Math.min(30, rect.height / 4);
        const step = point.clientY < rect.top + edge ? -6 : point.clientY > rect.bottom - edge ? 6 : 0;
        const previous = el.scrollTop;
        el.scrollTop += step;
        if (el.scrollTop !== previous) updateTarget();
        break;
      }
      if (!finished) frame = view.requestAnimationFrame(scrollAtEdge);
    };
    const cancel = () => {
      if (finished) return;
      finished = true;
      gesture?.end();
      doc.removeEventListener("touchmove", move, true);
      doc.removeEventListener("touchend", end, true);
      doc.removeEventListener("touchstart", cancel, true);
      doc.removeEventListener("touchcancel", cancel, true);
      source.removeEventListener("dragstart", nativeStart);
      view.removeEventListener("blur", cancel);
      view.cancelAnimationFrame(frame);
      preview?.remove();
      cancelCurrent.current = null;
      if (over) send(over, "dragleave");
      if (transfer) send(source, "dragend");
    };
    const nativeStart = (event: DragEvent) => { if (event.isTrusted) cancel(); };
    const move = (event: TouchEvent) => {
      if (event.touches.length !== 1 || !source.isConnected || !source.draggable) return cancel();
      point = event.touches[0];
      if (!transfer) {
        if (isRowMenuOpen(source) || !event.cancelable) return cancel();
        if (gesture?.isHeld()) event.preventDefault();
        const intent = gesture ? gesture.read(point.clientX, point.clientY)
          : Math.hypot(point.clientX - first.clientX, point.clientY - first.clientY) < 6 ? null : "drag";
        if (!intent) return;
        if (intent === "scroll") return cancel();
        gesture?.end();
        transfer = new view.DataTransfer();
        if (!send(source, "dragstart") || transfer.types.length === 0) return cancel();
        preview = doc.createElement("div");
        preview.className = "pointer-events-none fixed z-[9999] max-w-56 truncate rounded-sm border border-border bg-card px-2 py-1 text-body-sm text-foreground shadow-lg";
        preview.setAttribute("aria-hidden", "true");
        preview.textContent = source.getAttribute("aria-label") || source.title || source.textContent;
        doc.body.appendChild(preview);
        frame = view.requestAnimationFrame(scrollAtEdge);
      }
      event.preventDefault();
      if (preview) {
        preview.style.left = `${point.clientX + 10}px`;
        preview.style.top = `${point.clientY + 10}px`;
      }
      updateTarget();
    };
    const end = (event: TouchEvent) => {
      if (transfer && event.changedTouches[0]?.identifier === first.identifier && source.isConnected && source.draggable) {
        point = event.changedTouches[0];
        event.preventDefault();
        const target = updateTarget();
        if (target) send(target, "drop");
      }
      if (!transfer) gesture?.release();
      cancel();
    };
    cancelCurrent.current = cancel;
    doc.addEventListener("touchstart", cancel, true);
    doc.addEventListener("touchmove", move, { capture: true, passive: false });
    doc.addEventListener("touchend", end, { capture: true, passive: false });
    doc.addEventListener("touchcancel", cancel, true);
    source.addEventListener("dragstart", nativeStart);
    view.addEventListener("blur", cancel);
  };
};
