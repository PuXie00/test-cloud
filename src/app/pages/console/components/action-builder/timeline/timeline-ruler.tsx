import { followDragPointer } from "./follow-drag-pointer";
import { targetWindow } from "@/app/display/target-window";
import { cn } from "@/app/components/ui/utils";
import { TIME_STEP_MS, TIMELINE_PAD_LEFT, formatTime, msToPx, pxToMs } from "./timeline-data";
import { computeNiceTimeTicks, type TimelineTick } from "./timeline-ticks";
import { clampCursorMs, usedBandScreenRect, viewPxFromMs } from "./timeline-view-extent";
import { momentLanes, type PoseMoment } from "./pose-moments";
import { isAdditiveClick } from "./suppress-click";
import { useTimeDrag } from "./use-time-drag";

/** 前后两下离得不到这么近，上下错开画 */
const LANE_GAP_PX = 4;
const MOMENT_PAD_PX = 9;
const NO_IDS: ReadonlySet<string> = new Set();

type TimelineRulerProps = {
  occupiedEndMs: number;
  viewStartMs: number;
  viewEndMs: number;
  cursorMs: number;
  contentWidth: number;
  pxPerSecond: number;
  onCursorChange: (ms: number) => void;
  /** 鼠标拖动指针（可吸附）；不传时用 onCursorChange */
  onScrub?: (ms: number) => void;
  /** 按下标尺交给时间轴处理（跳游标并拖、贴边自动滚、Shift 拖选时间段）；不传时标尺自己拖游标 */
  onScrubStart?: (event: React.PointerEvent<HTMLDivElement>) => void;
  /** 一下一下的位姿：错峰到的并成一条。点它选中，拖它整批挪 */
  moments?: readonly PoseMoment[];
  selectedIds?: ReadonlySet<string>;
  onMomentPick?: (moment: PoseMoment, additive: boolean) => void;
  /** 不传时不能拖 */
  onMomentMove?: (moment: PoseMoment, deltaMs: number) => void;
  onMomentMoveEnd?: () => void;
  /** Shift 拖出来的时间段 */
  rangeMs?: { startMs: number; endMs: number } | null;
  /** 标尺外框，时间轴用它判断按下的位置是不是真在标尺里 */
  containerRef?: React.Ref<HTMLDivElement>;
};

const tickHeight = (kind: TimelineTick["kind"]): string => {
  if (kind === "major") return "h-3";
  if (kind === "minor") return "h-2";
  return "h-1";
};

const tickColor = (kind: TimelineTick["kind"]): string => {
  if (kind === "major") return "bg-muted-foreground/70";
  if (kind === "minor") return "bg-border";
  return "bg-border/50";
};

export const TimelineRulerReadout = ({
  cursorMs,
  occupiedEndMs,
  whole,
}: {
  cursorMs: number;
  /** 不传时只写游标时刻：单帧几时到位要准备时才知道 */
  occupiedEndMs?: number;
  /** 选中的模型从头到尾的全部动作块 */
  whole?: { selected: boolean; onSelect: () => void };
}) => (
  <div className="flex h-8 shrink-0 items-center justify-end bg-muted px-2 any-pointer-coarse:h-10">
    {whole ? (
      <button
        type="button"
        aria-pressed={whole.selected}
        title="选中的模型从头到尾的全部动作"
        onClick={whole.onSelect}
        className={cn(
          "relative mr-auto h-6 rounded-sm px-2 text-body-sm any-pointer-coarse:before:absolute any-pointer-coarse:before:-inset-2",
          whole.selected
            ? "bg-primary font-semibold text-primary-foreground"
            : "bg-accent text-foreground hover:text-primary",
        )}
      >
        全程
      </button>
    ) : null}
    <span className="font-mono text-mono-sm tabular-nums text-muted-foreground">
      {formatTime(cursorMs)}
      {occupiedEndMs === undefined ? null : (
        <>
          <span className="text-muted-foreground/50"> / </span>
          {formatTime(occupiedEndMs)}
        </>
      )}
    </span>
  </div>
);

export const TimelineRuler = ({
  occupiedEndMs,
  viewStartMs,
  viewEndMs,
  cursorMs,
  contentWidth,
  pxPerSecond,
  onCursorChange,
  onScrub = onCursorChange,
  onScrubStart,
  moments = [],
  selectedIds = NO_IDS,
  onMomentPick,
  onMomentMove,
  onMomentMoveEnd,
  rangeMs = null,
  containerRef,
}: TimelineRulerProps) => {
  const timeDrag = useTimeDrag(pxPerSecond);
  const lanes = momentLanes(moments, pxToMs(LANE_GAP_PX, pxPerSecond));
  const { ticks } = computeNiceTimeTicks(pxPerSecond, viewEndMs, viewStartMs);
  const used = usedBandScreenRect(occupiedEndMs, viewStartMs, pxPerSecond);

  const msFromClientX = (clientX: number, target: HTMLElement) => {
    const rect = target.getBoundingClientRect();
    return clampCursorMs(viewStartMs + pxToMs(clientX - rect.left, pxPerSecond));
  };

  const handleScrubStart = (event: React.PointerEvent<HTMLDivElement>) => {
    const view = targetWindow(event.currentTarget);
    if (onScrubStart) {
      onScrubStart(event);
      return;
    }
    if (event.button !== 0) return;
    event.preventDefault();
    const target = event.currentTarget;
    if (typeof target.setPointerCapture === "function" && event.pointerId != null) {
      target.setPointerCapture(event.pointerId);
    }
    onScrub(msFromClientX(event.clientX, target));

    const handleMove = (moveEvent: PointerEvent) => {
      onScrub(msFromClientX(moveEvent.clientX, target));
    };
    const handleUp = () => {
      if (typeof target.releasePointerCapture === "function" && event.pointerId != null) {
        try {
          target.releasePointerCapture(event.pointerId);
        } catch {
          /* jsdom */
        }
      }
    };
    followDragPointer(view, event.pointerId, handleMove, handleUp, handleUp);
  };

  return (
    // 往下滚时轨道从标尺底下过：标尺要盖住轨道里的位姿（z-10）和区间外框（z-20），只在游标头（z-30）下面
    <div
      ref={containerRef}
      data-testid="timeline-ruler"
      className="sticky top-0 z-[25] h-8 shrink-0 touch-none any-pointer-coarse:h-10 bg-muted"
      style={{ width: TIMELINE_PAD_LEFT + contentWidth }}
    >
      {used ? (
        <div
          data-timeline-used-band=""
          className="pointer-events-none absolute inset-y-0 bg-input-background"
          style={{ left: used.leftPx, width: used.widthPx }}
          aria-hidden
        />
      ) : null}
      <div
        data-timeline-unused-band=""
        className="pointer-events-none absolute inset-y-0 bg-background"
        style={{ left: used ? used.leftPx + used.widthPx : 0, right: 0 }}
        aria-hidden
      />
      <div
        className="relative h-full shrink-0 cursor-ew-resize"
        style={{ marginLeft: TIMELINE_PAD_LEFT, width: contentWidth }}
        onPointerDown={handleScrubStart}
        role="slider"
        aria-label="时间标尺（秒）"
        aria-valuemin={0}
        aria-valuemax={Math.max(viewEndMs, cursorMs)}
        aria-valuenow={cursorMs}
        tabIndex={0}
        onKeyDown={(event) => {
          // Alt+←/→ 是跳关键帧，由编辑区处理
          if (event.altKey) return;
          const step = event.shiftKey ? TIME_STEP_MS * 10 : TIME_STEP_MS;
          if (event.key === "ArrowRight") {
            event.preventDefault();
            onCursorChange(clampCursorMs(cursorMs + step));
          }
          if (event.key === "ArrowLeft") {
            event.preventDefault();
            onCursorChange(clampCursorMs(cursorMs - step));
          }
        }}
      >
        <div className="relative h-full w-full">
          {rangeMs ? (
            <div
              data-testid="timeline-ruler-range"
              className="pointer-events-none absolute inset-y-0 bg-primary/20"
              style={{
                left: viewPxFromMs(Math.min(rangeMs.startMs, rangeMs.endMs), viewStartMs, pxPerSecond),
                width: msToPx(Math.abs(rangeMs.endMs - rangeMs.startMs), pxPerSecond),
              }}
              aria-hidden
            />
          ) : null}
          {ticks.map((tick) => (
            <div
              key={`${tick.kind}-${tick.ms}`}
              className="absolute bottom-0 flex w-0 flex-col items-center justify-end"
              style={{ left: viewPxFromMs(tick.ms, viewStartMs, pxPerSecond) }}
              data-testid={
                tick.kind === "major"
                  ? tick.ms === 0
                    ? "timeline-zero-tick"
                    : "timeline-ruler-tick"
                  : undefined
              }
              data-tick-ms={String(tick.ms)}
            >
              {tick.kind === "major" && tick.label !== undefined && (
                <span className="whitespace-nowrap pb-0.5 font-mono text-[10px] tabular-nums text-muted-foreground">
                  {tick.label}
                </span>
              )}
              <div
                className={`w-px ${tickHeight(tick.kind)} ${tickColor(tick.kind)}`}
                aria-hidden
              />
            </div>
          ))}
          {moments.map((moment, index) => {
            if (moment.endMs < viewStartMs || moment.startMs > viewEndMs) return null;
            const lane = lanes[index]!;
            const active = moment.blocks.some((block) => selectedIds.has(block.id));
            const at =
              moment.startMs === moment.endMs
                ? formatTime(moment.startMs)
                : `${formatTime(moment.startMs)}–${formatTime(moment.endMs)}`;
            const label = `${moment.name ? `${moment.name} ` : ""}${at} s`;
            return (
              <button
                key={moment.blocks[0]!.id}
                type="button"
                tabIndex={-1}
                data-testid="timeline-ruler-moment"
                data-at-ms={String(moment.startMs)}
                aria-label={`时刻 ${label}`}
                aria-pressed={active}
                title={label}
                onPointerDown={(event) =>
                  timeDrag.start(
                    event,
                    onMomentMove && {
                      onMove: (deltaMs) => onMomentMove(moment, deltaMs),
                      onEnd: () => onMomentMoveEnd?.(),
                    },
                  )
                }
                onClick={(event) => {
                  event.stopPropagation();
                  if (!timeDrag.consumeDragClick()) onMomentPick?.(moment, isAdditiveClick(event));
                }}
                onContextMenu={() => {
                  if (!active) onMomentPick?.(moment, false);
                }}
                className={cn(
                  "group absolute z-[1] flex items-center px-1 any-pointer-coarse:before:absolute any-pointer-coarse:before:-inset-x-2 any-pointer-coarse:before:inset-y-0",
                  onMomentMove && "cursor-grab active:cursor-grabbing",
                  lane === null
                    ? "bottom-0 h-4 any-pointer-coarse:h-6"
                    : lane === 0
                      ? "bottom-2 h-2 any-pointer-coarse:bottom-3 any-pointer-coarse:h-3"
                      : "bottom-0 h-2 any-pointer-coarse:h-3",
                )}
                style={{
                  left: viewPxFromMs(moment.startMs, viewStartMs, pxPerSecond) - MOMENT_PAD_PX,
                  width: msToPx(moment.endMs - moment.startMs, pxPerSecond) + MOMENT_PAD_PX * 2,
                }}
              >
                <span
                  aria-hidden
                  className={cn(
                    "w-full [clip-path:polygon(5px_0,calc(100%-5px)_0,100%_50%,calc(100%-5px)_100%,5px_100%,0_50%)]",
                    lane === null ? "h-[9px]" : "h-[7px]",
                    active ? "bg-primary" : "bg-muted-foreground/80 group-hover:bg-foreground",
                  )}
                />
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
