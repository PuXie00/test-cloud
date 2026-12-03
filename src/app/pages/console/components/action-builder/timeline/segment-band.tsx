import { targetWindow } from "@/app/display/target-window";
import { useState, type MouseEvent, type PointerEvent } from "react";
import { cn } from "@/app/components/ui/utils";
import { formatTime, msToPx } from "./timeline-data";
import { viewPxFromMs } from "./timeline-view-extent";
import { DRAG_CLICK_THRESHOLD_PX, isAdditiveClick, useDragClickGuard } from "./suppress-click";
import { useTimelineEdgeScroll } from "./timeline-edge-scroll";

export type SegmentBandProps = {
  objectId: number;
  fromRef: string;
  toRef: string;
  startMs: number;
  endMs: number;
  selected: boolean;
  invalid?: boolean;
  invalidMessage?: string;
  viewStartMs: number;
  pxPerSecond: number;
  /** additive：Ctrl/⌘ 单击加选或减选 */
  onSelect: (additive: boolean) => void;
  /** 拖动区间：startMs 是区间起点想去的时刻；不传时不能拖 */
  onMove?: (startMs: number) => void;
  onMoveEnd?: () => void;
};

export const SegmentBand = ({
  objectId,
  fromRef,
  toRef,
  startMs,
  endMs,
  selected,
  invalid = false,
  invalidMessage,
  viewStartMs,
  pxPerSecond,
  onSelect,
  onMove,
  onMoveEnd,
}: SegmentBandProps) => {
  const durationMs = endMs - startMs;
  // 拖动时标签显示区间起点实际所在的时刻
  const [dragging, setDragging] = useState(false);
  const dragClick = useDragClickGuard();
  const beginEdgeScroll = useTimelineEdgeScroll();

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (dragClick.consumeDragClick()) return;
    onSelect(isAdditiveClick(event));
  };

  // 按住 Shift 拖动交给时间轴框选；直接拖动是平移
  const handlePointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    const view = targetWindow(event.currentTarget);
    if (event.button !== 0 || event.shiftKey || !onMove) return;
    event.stopPropagation();
    dragClick.pressStarted();
    const startX = event.clientX;
    const initialStartMs = startMs;
    let moved = false;
    let lastClientX = startX;

    const handleMove = (moveEvent: Pick<globalThis.PointerEvent, "clientX">) => {
      lastClientX = moveEvent.clientX;
      const dx = moveEvent.clientX - startX;
      if (!moved && Math.abs(dx) < DRAG_CLICK_THRESHOLD_PX) return;
      moved = true;
      setDragging(true);
      onMove(
        Math.max(0, initialStartMs + Math.round((dx / pxPerSecond) * 1000) + edgeScroll.shiftMs()),
      );
    };

    const handleUp = () => {
      view.removeEventListener("pointermove", handleMove);
      view.removeEventListener("pointerup", handleUp);
      view.removeEventListener("pointercancel", handleUp);
      view.removeEventListener("blur", handleUp);
      edgeScroll.end();
      if (!moved) return;
      setDragging(false);
      dragClick.dragEnded();
      onMoveEnd?.();
    };

    view.addEventListener("pointermove", handleMove);
    view.addEventListener("pointerup", handleUp);
    view.addEventListener("pointercancel", handleUp);
    view.addEventListener("blur", handleUp);
    const edgeScroll = beginEdgeScroll(() => handleMove({ clientX: lastClientX }));
  };

  return (
    <button
      type="button"
      aria-label={`运动区间 ${objectId} ${durationMs}ms`}
      title={invalid ? (invalidMessage ?? "") : ""}
      aria-pressed={selected}
      aria-invalid={invalid || undefined}
      data-invalid={invalid ? "true" : undefined}
      data-from-ref={fromRef}
      data-to-ref={toRef}
      data-marquee-start=""
      tabIndex={0}
      onClick={handleClick}
      onPointerDown={handlePointerDown}
      className={cn(
        "absolute top-1/2 flex h-5 -translate-y-1/2 items-center justify-center overflow-visible rounded-sm px-1",
        // 区间平时压在位姿下面；拖动时抬到和标尺同层（在它后面渲染，所以盖得住），
        // 第一行的时刻标签不被标尺挡住，两端的位姿仍在上面
        dragging ? "z-10" : "z-0",
        onMove && "cursor-grab active:cursor-grabbing",
        invalid
          ? selected
            ? "bg-warning/75 text-warning"
            : "bg-warning/75 text-warning"
          : selected
            ? " bg-primary/75"
            : "bg-secondary/15 text-muted-foreground",
      )}
      style={{
        left: viewPxFromMs(startMs, viewStartMs, pxPerSecond),
        width: Math.max(msToPx(durationMs, pxPerSecond), 1),
      }}
    >
      {dragging && (
        <span className="pointer-events-none absolute -top-5 left-0 z-40 rounded-sm bg-card px-1.5 py-0.5 font-mono text-mono-sm tabular-nums text-foreground">
          {formatTime(startMs)}
        </span>
      )}
    </button>
  );
};
