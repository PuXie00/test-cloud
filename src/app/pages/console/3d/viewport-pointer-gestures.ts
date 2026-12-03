import type { SelectionMode } from "@/app/viz3d/types";

export const PRIMARY_POINTER_BUTTON = 0;
export const MIDDLE_POINTER_BUTTON = 1;
export const DRAG_THRESHOLD_PX = 5;

type TouchPoint = { pointerId: number; clientX: number; clientY: number };

/** Once a second finger joins, neither finger can select or edit until both lift. */
export class ViewportTouchGesture {
  private readonly points = new Map<number, { x: number; y: number }>();
  navigating = false;

  start({ pointerId, clientX, clientY }: TouchPoint): void {
    this.points.set(pointerId, { x: clientX, y: clientY });
    if (this.points.size > 1) this.navigating = true;
  }

  move({ pointerId, clientX, clientY }: TouchPoint) {
    const previous = this.points.get(pointerId);
    if (!previous) return null;
    this.points.set(pointerId, { x: clientX, y: clientY });
    if (this.points.size !== 2) return null;
    const other = [...this.points].find(([id]) => id !== pointerId)![1];
    const before = Math.hypot(previous.x - other.x, previous.y - other.y);
    const after = Math.hypot(clientX - other.x, clientY - other.y);
    return {
      dx: (clientX - previous.x) / 2,
      dy: (clientY - previous.y) / 2,
      zoomFactor: before > 2 && after > 2 ? before / after : 1,
    };
  }

  end(pointerId: number): void {
    this.points.delete(pointerId);
    if (this.points.size === 0) this.navigating = false;
  }

  reset(): void {
    this.points.clear();
    this.navigating = false;
  }
}

export type ViewportPointerDownKind = "camera" | "boxSelect" | "ignore";

export type ViewportDragFinish =
  | { kind: "pick"; mode: SelectionMode }
  | { kind: "boxSelect"; mode: "replace" | "additive" }
  | { kind: "ignore" };

export const resolvePointerDownKind = (button: number): ViewportPointerDownKind => {
  if (button === MIDDLE_POINTER_BUTTON) return "camera";
  if (button === PRIMARY_POINTER_BUTTON) return "boxSelect";
  return "ignore";
};

export const isOverDragThreshold = (dx: number, dy: number): boolean =>
  Math.abs(dx) > DRAG_THRESHOLD_PX || Math.abs(dy) > DRAG_THRESHOLD_PX;

export const shouldFinishViewportDrag = (button: number): boolean =>
  button === PRIMARY_POINTER_BUTTON;

export const resolveViewportDragFinish = (input: {
  additive: boolean;
  toggle: boolean;
  deselect?: boolean;
  dx: number;
  dy: number;
}): ViewportDragFinish => {
  const moved = isOverDragThreshold(input.dx, input.dy);
  if (input.deselect) {
    return moved ? { kind: "ignore" } : { kind: "pick", mode: "deselect" };
  }
  if (!moved) {
    return { kind: "pick", mode: input.toggle ? "toggle" : "single" };
  }
  return {
    kind: "boxSelect",
    mode: input.additive ? "additive" : "replace",
  };
};
