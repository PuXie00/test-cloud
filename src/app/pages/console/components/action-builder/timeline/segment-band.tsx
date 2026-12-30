import { followDragPointer } from "./follow-drag-pointer";
import { targetWindow } from "@/app/display/target-window";
import { useState, type CSSProperties, type MouseEvent, type PointerEvent } from "react";
import { RotateCcw, RotateCw } from "lucide-react";
import { cn } from "@/app/components/ui/utils";
import { turnAmountText } from "../../rotary-turn-control";
import { formatTime, msToPx, VIRTUAL_AXIS_IDS } from "./timeline-data";
import { viewPxFromMs } from "./timeline-view-extent";
import { dragThresholdOf, isAdditiveClick, useDragClickGuard } from "./suppress-click";
import { useTimelineEdgeScroll } from "./timeline-edge-scroll";
import type { ResolvedMotionSegment } from "@/app/project/action-sequence/resolve-sequence";

/** 运动的区间用多浓的物体颜色，停着的多淡 */
const MOVING_PERCENT = 62;
const HOLDING_PERCENT = 18;

/** 有问题的区间在告警色上加斜纹：物体颜色可能就是橙色，不能只靠颜色认 */
export const INVALID_STRIPES =
  "repeating-linear-gradient(-45deg, transparent 0 4px, color-mix(in srgb, var(--background) 45%, transparent) 4px 8px)";

/** 各轴两端一样、也没有带着速度经过，就是停着 */
export const isHolding = ({ fromPose, toPose, axes }: ResolvedMotionSegment): boolean =>
  VIRTUAL_AXIS_IDS.every(
    (axis) => fromPose[axis] === toPose[axis] && !axes?.[axis].startSpeed && !axes?.[axis].endSpeed,
  );

/** 运动按物体颜色着色，停着的画淡 */
export const segmentTint = (color: string | undefined, holding: boolean): CSSProperties =>
  color
    ? { backgroundColor: `color-mix(in srgb, ${color} ${holding ? HOLDING_PERCENT : MOVING_PERCENT}%, transparent)` }
    : {};

/** 图标加两边留白、每个字大约多宽，放不下就不写 */
const TURN_ICON_PX = 34;
const TURN_CHAR_PX = 8;

export type SegmentBandProps = {
  objectId: number;
  fromRef: string;
  toRef: string;
  startMs: number;
  endMs: number;
  selected: boolean;
  /** 物体颜色；选中、有问题时让位给那两种颜色 */
  color?: string;
  /** 这一段停着不动，画淡 */
  holding?: boolean;
  /** 转动轴这一段转多少，俯视顺时针为正；放得下才写 */
  turn?: number;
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
  color,
  holding = false,
  turn = 0,
  invalid = false,
  invalidMessage,
  viewStartMs,
  pxPerSecond,
  onSelect,
  onMove,
  onMoveEnd,
}: SegmentBandProps) => {
  const durationMs = endMs - startMs;
  const turnText = turn === 0 ? "" : turnAmountText(turn);
  const showTurn = turnText !== "" && msToPx(durationMs, pxPerSecond) >= TURN_ICON_PX + turnText.length * TURN_CHAR_PX;
  const TurnIcon = turn > 0 ? RotateCw : RotateCcw;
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
      if (!moved && Math.abs(dx) < dragThresholdOf(event)) return;
      moved = true;
      setDragging(true);
      onMove(
        Math.max(0, initialStartMs + Math.round((dx / pxPerSecond) * 1000) + edgeScroll.shiftMs()),
      );
    };

    const handleUp = () => {
      edgeScroll.end();
      if (!moved) return;
      setDragging(false);
      dragClick.dragEnded();
      onMoveEnd?.();
    };

    followDragPointer(view, event.pointerId, handleMove, handleUp, handleUp);
    const edgeScroll = beginEdgeScroll(event.pointerId, () => handleMove({ clientX: lastClientX }));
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
        ...(invalid ? { backgroundImage: INVALID_STRIPES } : selected ? {} : segmentTint(color, holding)),
      }}
    >
      {showTurn && (
        <span
          data-testid="segment-turn"
          className="pointer-events-none flex items-center gap-0.5 text-mono-sm font-semibold tabular-nums text-foreground"
        >
          <TurnIcon className="size-3 shrink-0" aria-hidden />
          {turnText}
        </span>
      )}
      {dragging && (
        <span className="pointer-events-none absolute -top-5 left-0 z-40 rounded-sm bg-card px-1.5 py-0.5 font-mono text-mono-sm tabular-nums text-foreground">
          {formatTime(startMs)}
        </span>
      )}
    </button>
  );
};
