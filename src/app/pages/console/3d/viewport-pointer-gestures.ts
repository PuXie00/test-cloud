import type { BoxSelectMode } from "@/app/viz3d/picking/box-select-screen";
import type { SelectionMode } from "@/app/viz3d/types";

export const PRIMARY_POINTER_BUTTON = 0;
export const MIDDLE_POINTER_BUTTON = 1;
export const DRAG_THRESHOLD_PX = 5;

type TouchPoint = { pointerId: number; clientX: number; clientY: number };

/** 三根及以上手指一起拖动时平移视角 */
export const PAN_TOUCH_POINTS = 3;

/** 手指落下后手势进入的新阶段：第二根手指开始转视角（捏合缩放），第三根手指开始平移 */
export type ViewportTouchTransition = "orbitZoom" | "pan";

export type ViewportTouchFrame =
  | { kind: "orbitZoom"; dx: number; dy: number; zoomFactor: number }
  | { kind: "pan"; dx: number; dy: number };

/**
 * Once a second finger joins, neither finger can select or edit until all lift.
 * 第三根手指落下后只平移，直到手指全部抬起：中途抬起一两根只是停住，不退回双指或单指操作。
 */
export class ViewportTouchGesture {
  private readonly points = new Map<number, { x: number; y: number }>();
  navigating = false;
  panning = false;

  /** 正按在画布上的手指 */
  get pressedIds(): number[] {
    return [...this.points.keys()];
  }

  start({ pointerId, clientX, clientY }: TouchPoint): ViewportTouchTransition | null {
    this.points.set(pointerId, { x: clientX, y: clientY });
    if (!this.panning && this.points.size >= PAN_TOUCH_POINTS) {
      this.navigating = true;
      this.panning = true;
      return "pan";
    }
    if (!this.navigating && this.points.size > 1) {
      this.navigating = true;
      return "orbitZoom";
    }
    return null;
  }

  move({ pointerId, clientX, clientY }: TouchPoint): ViewportTouchFrame | null {
    const previous = this.points.get(pointerId);
    if (!previous) return null;
    this.points.set(pointerId, { x: clientX, y: clientY });
    const count = this.points.size;
    if (this.panning) {
      // 按各指中心点的位移平移：一根手指移动时，中心点移动它位移的 1/n
      if (count < PAN_TOUCH_POINTS) return null;
      return { kind: "pan", dx: (clientX - previous.x) / count, dy: (clientY - previous.y) / count };
    }
    if (count !== 2) return null;
    const other = [...this.points].find(([id]) => id !== pointerId)![1];
    const before = Math.hypot(previous.x - other.x, previous.y - other.y);
    const after = Math.hypot(clientX - other.x, clientY - other.y);
    return {
      kind: "orbitZoom",
      dx: (clientX - previous.x) / 2,
      dy: (clientY - previous.y) / 2,
      zoomFactor: before > 2 && after > 2 ? before / after : 1,
    };
  }

  end(pointerId: number): void {
    this.points.delete(pointerId);
    if (this.points.size === 0) {
      this.navigating = false;
      this.panning = false;
    }
  }

  reset(): void {
    this.points.clear();
    this.navigating = false;
    this.panning = false;
  }
}

export type ViewportPointerDownKind = "camera" | "boxSelect" | "ignore";

export type ViewportDragFinish =
  | { kind: "pick"; mode: SelectionMode }
  | { kind: "boxSelect"; mode: BoxSelectMode }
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
    // Ctrl 或「选择」键和逐个点一样增减，Shift 只加
    mode: input.toggle ? "toggle" : input.additive ? "additive" : "replace",
  };
};
