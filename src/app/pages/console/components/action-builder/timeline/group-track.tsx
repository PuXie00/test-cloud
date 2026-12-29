import { useMemo, useState } from "react";
import { cn } from "@/app/components/ui/utils";
import { presetLabelOf } from "@/app/project/action-sequence/preset-registry";
import type { ResolvedActionSequence, ResolvedMotionSegment } from "@/app/project/action-sequence/resolve-sequence";
import { departsSeparately, isSingleFrame } from "@/app/project/action-sequence/single-frame-shape";
import type { ActionSequenceConfig, InstructionBlock, SequenceRefBlock } from "@/app/project/action-sequence/types";
import type { InvalidTimelineTargets } from "@/app/project/action-sequence/validate-sequence";
import { CommandEventMarker } from "./command-event-marker";
import { MomentMark } from "./moment-mark";
import { momentLanes, poseMoments, type PoseMoment } from "./pose-moments";
import { PresetProjection } from "./preset-projection";
import { INVALID_STRIPES, isHolding, segmentTint } from "./segment-band";
import { SequenceRefBar } from "./sequence-ref-bar";
import { isAdditiveClick } from "./suppress-click";
import { formatTime, msToPx, pxToMs } from "./timeline-data";
import { blockObjectIds, blockSpanMs } from "./timeline-snap";
import { viewPxFromMs } from "./timeline-view-extent";
import type { TrackGroup } from "./track-groups";
import { useTimeDrag } from "./use-time-drag";

/** 时刻两边各多这么宽也算点中 */
const CELL_PAD_PX = 14;
const SMALL_CELL_PAD_PX = 11;
/** 前后两下离得不到这么近，上下错开画 */
const LANE_GAP_PX = 10;
/** 预设的横条够宽才写名字 */
const PRESET_LABEL_MIN_PX = 60;

export type MomentMove = (moment: PoseMoment, deltaMs: number) => void;

export type GroupTrackProps = {
  group: TrackGroup;
  sequence: ActionSequenceConfig;
  resolved: ResolvedActionSequence;
  /** 关键帧属于哪个块 */
  blockIdByRef: ReadonlyMap<string, string | null>;
  /** 单帧：时刻是出发时刻 */
  singleFrame: boolean;
  moments: readonly PoseMoment[];
  selectedIds: ReadonlySet<string>;
  /** 选中的模型：共用的预设只挑了其中几台时，画成选了一部分 */
  selectedObjectIds: readonly number[];
  selectedSegmentKeys: ReadonlySet<string>;
  invalidTargets?: InvalidTimelineTargets;
  sequenceNameOf?: (sequenceId: number) => string | undefined;
  viewStartMs: number;
  pxPerSecond: number;
  contentWidth: number;
  onPickMoment: (moment: PoseMoment, additive: boolean) => void;
  /** 点前后两下之间的运动 */
  onPickSegments: (segments: ResolvedMotionSegment[], additive: boolean) => void;
  onPickBlocks: (blockIds: string[], additive: boolean) => void;
  /** 引用里的一下 */
  onPickInner: (ref: SequenceRefBlock, moment: PoseMoment) => void;
  onOpenSequence?: (sequenceId: number) => void;
  /** 拖一格；不传时不能拖 */
  onMomentMove?: MomentMove;
  /** 拖错峰的一格的右端：拉开或收拢 */
  onMomentStretch?: MomentMove;
  onMomentDragEnd?: () => void;
  onPresetMove: (blockId: string, atMs: number) => void;
  onPresetResize: (blockId: string, startMs: number, endMs: number, edge?: "start" | "end") => void;
  onPresetMoveEnd?: () => void;
};

type Span = { startMs: number; endMs: number };
/** 这一行上运动从哪来、到哪去：一下位姿、一个预设或一个引用 */
type Stop = Span & { blockIds: string[] };
type Band = { key: string; length: number; segments: ResolvedMotionSegment[] };

/**
 * 从同一处出发、到同一处的运动并成一条。
 * 按两端的块认，不按时刻：前后两下重叠的波浪、中间少一下的模型都不会漏；跨得长的垫在下面
 */
const bandsOf = (
  stops: readonly Stop[],
  segments: readonly ResolvedMotionSegment[],
  blockIdByRef: ReadonlyMap<string, string | null>,
): Band[] => {
  const stopOf = new Map(stops.flatMap((stop, index) => stop.blockIds.map((id) => [id, index] as const)));
  const bands = new Map<string, Band>();
  for (const segment of segments) {
    const from = stopOf.get(blockIdByRef.get(segment.fromRef) ?? "");
    const to = stopOf.get(blockIdByRef.get(segment.toRef) ?? "");
    if (from === undefined || to === undefined) continue;
    const key = `${from}-${to}`;
    const band = bands.get(key);
    if (band) band.segments.push(segment);
    else bands.set(key, { key, length: to - from, segments: [segment] });
  }
  return [...bands.values()].sort((a, b) => b.length - a.length);
};

const spanText = ({ startMs, endMs }: Span): string =>
  startMs === endMs ? formatTime(startMs) : `${formatTime(startMs)}–${formatTime(endMs)}`;

/** 同一刻的同一种使能指令并成一个 */
const commandBatches = (commands: readonly InstructionBlock[]): InstructionBlock[][] => {
  const batches = new Map<string, InstructionBlock[]>();
  for (const block of commands) {
    const key = `${block.atMs}:${block.instr.enabled}`;
    batches.set(key, [...(batches.get(key) ?? []), block]);
  }
  return [...batches.values()];
};

/** 收起的一组模型：一行画出整组的运动、各下位姿、预设和引用，点一格就选中这组的这一下 */
export const GroupTrack = ({
  group,
  sequence,
  resolved,
  blockIdByRef,
  singleFrame,
  moments,
  selectedIds,
  selectedObjectIds,
  selectedSegmentKeys,
  invalidTargets,
  sequenceNameOf,
  viewStartMs,
  pxPerSecond,
  contentWidth,
  onPickMoment,
  onPickSegments,
  onPickBlocks,
  onPickInner,
  onOpenSequence,
  onMomentMove,
  onMomentStretch,
  onMomentDragEnd,
  onPresetMove,
  onPresetResize,
  onPresetMoveEnd,
}: GroupTrackProps) => {
  const timeDrag = useTimeDrag(pxPerSecond);
  // 拖动时在这一格上写实际落在的时刻；拖动会改时刻，所以按块认
  const [draggedId, setDraggedId] = useState<string | null>(null);
  // 播放时每帧都重画，这些只在动作变了时重算
  const { members, dynamicPresets, refs, commands, bands } = useMemo(() => {
    const ids = new Set(group.objectIds);
    const mine = sequence.blocks.filter((block) => blockObjectIds(block).some((id) => ids.has(id)));
    const presets = mine.filter((block) => block.kind === "dynamic-preset");
    const references = mine.filter((block) => block.kind === "sequence-ref");
    const stops: Stop[] = [
      ...moments.map(({ startMs, endMs, blocks }) => ({ startMs, endMs, blockIds: blocks.map((block) => block.id) })),
      ...[...presets, ...references].map((block) => ({ ...blockSpanMs(block), blockIds: [block.id] })),
    ].sort((a, b) => a.startMs - b.startMs);
    const segments = resolved.segments.filter((segment) => segment.configurable && ids.has(segment.objectId));
    return {
      members: ids,
      dynamicPresets: presets,
      refs: references.map((block) => ({
        block,
        moments: poseMoments(block.content, group.objectIds),
        shape: isSingleFrame(block.content) && departsSeparately(block.content) ? ("depart" as const) : ("arrive" as const),
      })),
      commands: commandBatches(mine.filter((block) => block.kind === "instruction")),
      bands: bandsOf(stops, segments, blockIdByRef),
    };
  }, [group, sequence, resolved, blockIdByRef, moments]);
  const chosen = new Set(selectedObjectIds);
  const lanes = momentLanes(moments, pxToMs(LANE_GAP_PX, pxPerSecond));
  const x = (ms: number) => viewPxFromMs(ms, viewStartMs, pxPerSecond);

  const startDrag = (event: React.PointerEvent<HTMLElement>, moment: PoseMoment, onMove: MomentMove | undefined) =>
    timeDrag.start(
      event,
      onMove && {
        onMove: (deltaMs) => {
          setDraggedId(moment.blocks[0]!.id);
          onMove(moment, deltaMs);
        },
        onEnd: () => {
          setDraggedId(null);
          onMomentDragEnd?.();
        },
      },
    );

  return (
    <div
      data-track-group={group.name}
      className="relative h-9 shrink-0 any-pointer-coarse:h-10"
      style={{ width: contentWidth }}
    >
      {/* 前后两处（各下位姿、预设、引用）之间的运动 */}
      {bands.map(({ key, segments: inside }) => {
        const over = inside.filter((segment) => invalidTargets?.segmentKeys.has(segment.key));
        const selected = inside.some((segment) => selectedSegmentKeys.has(segment.key));
        const moving = inside.filter((segment) => !isHolding(segment));
        const shown = moving.length > 0 ? moving : inside;
        const startMs = Math.min(...shown.map((segment) => segment.startMs));
        const endMs = Math.max(...shown.map((segment) => segment.endMs));
        const overCount = new Set(over.map((segment) => segment.objectId)).size;
        return (
          <button
            key={key}
            type="button"
            tabIndex={-1}
            data-marquee-start=""
            data-group-band=""
            aria-label={`${group.name} ${formatTime(startMs)} 到 ${formatTime(endMs)} s 的运动`}
            aria-pressed={selected}
            data-invalid={overCount > 0 ? "true" : undefined}
            title={overCount > 0 ? `${overCount} 台：${invalidTargets?.segmentMessage.get(over[0]!.key) ?? ""}` : undefined}
            onClick={(event) => {
              event.stopPropagation();
              onPickSegments(inside, isAdditiveClick(event));
            }}
            onContextMenu={() => {
              if (!selected) onPickSegments(inside, false);
            }}
            className={cn(
              "absolute top-1/2 z-0 h-5 -translate-y-1/2 rounded-sm",
              overCount > 0 ? "bg-warning/75" : selected ? "bg-primary/75" : "bg-secondary/15",
            )}
            style={{
              left: x(startMs),
              width: Math.max(msToPx(endMs - startMs, pxPerSecond), 1),
              ...(overCount > 0
                ? { backgroundImage: INVALID_STRIPES }
                : selected ? {} : segmentTint(group.color, moving.length === 0)),
            }}
          />
        );
      })}

      {dynamicPresets.map((block) => {
        const widthPx = msToPx(block.endMs - block.startMs, pxPerSecond);
        const label = block.label ?? presetLabelOf(block.presetId);
        return (
          <span key={block.id} className="contents">
            <PresetProjection
              blockId={block.id}
              kind="dynamic-preset"
              label={label}
              startMs={block.startMs}
              endMs={block.endMs}
              selected={selectedIds.has(block.id)}
              invalid={invalidTargets?.blockIds.has(block.id) ?? false}
              invalidMessage={invalidTargets?.blockMessage.get(block.id)}
              viewStartMs={viewStartMs}
              pxPerSecond={pxPerSecond}
              onSelect={(additive) => onPickBlocks([block.id], additive)}
              onMove={(atMs) => onPresetMove(block.id, atMs)}
              onMoveEnd={onPresetMoveEnd}
              onResize={(startMs, endMs, edge) => onPresetResize(block.id, startMs, endMs, edge)}
            />
            {widthPx > PRESET_LABEL_MIN_PX ? (
              <span
                aria-hidden
                className="pointer-events-none absolute top-1/2 z-10 -translate-y-1/2 truncate px-2.5 text-[11px] text-foreground/90"
                style={{ left: x(block.startMs), width: widthPx }}
              >
                {label}
              </span>
            ) : null}
          </span>
        );
      })}

      {refs.map(({ block, moments: inner, shape }) => {
        const current = sequenceNameOf?.(block.sequenceId);
        return (
          <span key={block.id} className="contents">
            <SequenceRefBar
              compact
              blockId={block.id}
              name={block.label ?? current ?? block.content.name}
              detached={sequenceNameOf !== undefined && current === undefined}
              atMs={block.atMs}
              durationMs={block.durationMs}
              selected={selectedIds.has(block.id)}
              invalid={invalidTargets?.blockIds.has(block.id) ?? false}
              invalidMessage={invalidTargets?.blockMessage.get(block.id)}
              viewStartMs={viewStartMs}
              pxPerSecond={pxPerSecond}
              onSelect={(additive) => onPickBlocks([block.id], additive)}
              onMove={(atMs) => onPresetMove(block.id, atMs)}
              onMoveEnd={onPresetMoveEnd}
              onOpen={onOpenSequence && current !== undefined ? () => onOpenSequence(block.sequenceId) : undefined}
            />
            {inner.map((moment) => {
              const widthPx = msToPx(moment.endMs - moment.startMs, pxPerSecond);
              const at = { startMs: block.atMs + moment.startMs, endMs: block.atMs + moment.endMs };
              return (
                <button
                  key={moment.blocks[0]!.id}
                  type="button"
                  data-ref-moment=""
                  aria-label={`${group.name} 引用里 ${spanText(at)} s`}
                  title={`${group.name} · ${spanText(at)} s`}
                  onPointerDown={(event) => {
                    if (event.button === 0) event.stopPropagation();
                  }}
                  onClick={(event) => {
                    event.stopPropagation();
                    onPickInner(block, moment);
                  }}
                  className="absolute bottom-0 z-[11] flex h-6 items-center justify-center"
                  style={{ left: x(at.startMs) - SMALL_CELL_PAD_PX, width: widthPx + SMALL_CELL_PAD_PX * 2 }}
                >
                  <MomentMark small hollow selected="none" shape={shape} widthPx={widthPx} />
                </button>
              );
            })}
          </span>
        );
      })}

      {moments.map((moment, index) => {
        const lane = lanes[index]!;
        const laneClass = lane === null ? "inset-y-0" : lane === 0 ? "top-0 h-1/2" : "bottom-0 h-1/2";
        const picked = moment.blocks.filter((block) => selectedIds.has(block.id));
        // 共用的预设只挑了这组里的几台
        const partly = picked.some(
          (block) => block.objectIds.length > 1 && chosen.size > 0 &&
            block.objectIds.some((id) => members.has(id) && !chosen.has(id)),
        );
        const selected = picked.length === 0 ? "none" : picked.length === moment.blocks.length && !partly ? "all" : "some";
        const presets = moment.blocks.filter((block) => block.objectIds.length > 1);
        const over = moment.blocks.filter((block) => invalidTargets?.blockIds.has(block.id));
        const widthPx = msToPx(moment.endMs - moment.startMs, pxPerSecond);
        const name = `${group.name} · ${moment.name ? `${moment.name} ` : ""}${spanText(moment)} s`;
        return (
          <span key={moment.blocks[0]!.id} className="contents">
            <button
              type="button"
              data-group-moment={String(moment.startMs)}
              aria-label={name}
              aria-pressed={picked.length > 0}
              data-invalid={over.length > 0 ? "true" : undefined}
              title={over.length > 0 ? `${over.length} 台：${invalidTargets?.blockMessage.get(over[0]!.id) ?? ""}` : name}
              onPointerDown={(event) => startDrag(event, moment, onMomentMove)}
              onClick={(event) => {
                event.stopPropagation();
                if (!timeDrag.consumeDragClick()) onPickMoment(moment, isAdditiveClick(event));
              }}
              onContextMenu={() => {
                if (picked.length === 0) onPickMoment(moment, false);
              }}
              className={cn(
                "absolute z-10 flex items-center justify-center",
                laneClass,
                onMomentMove && "cursor-grab active:cursor-grabbing",
              )}
              style={{ left: x(moment.startMs) - CELL_PAD_PX, width: widthPx + CELL_PAD_PX * 2 }}
            >
              <MomentMark
                small={lane !== null}
                widthPx={widthPx}
                selected={selected}
                shape={singleFrame ? "depart" : "arrive"}
                preset={presets.length === moment.blocks.length}
                hollow={presets.some((block) => block.objectIds.some((id) => !members.has(id)))}
                invalid={over.length > 0}
              />
              {moment.blocks.some((block) => block.id === draggedId) ? (
                <span className="pointer-events-none absolute -top-5 left-1/2 z-40 -translate-x-1/2 whitespace-nowrap rounded-sm bg-card px-1.5 py-0.5 font-mono text-mono-sm tabular-nums text-foreground">
                  {spanText(moment)}
                </span>
              ) : null}
            </button>
            {onMomentStretch && selected === "all" && moment.endMs > moment.startMs ? (
              <span
                role="slider"
                aria-label={`${group.name} 错峰拉开或收拢`}
                aria-valuenow={moment.endMs - moment.startMs}
                data-group-stretch=""
                onPointerDown={(event) => startDrag(event, moment, onMomentStretch)}
                onClick={(event) => event.stopPropagation()}
                className={cn(
                  "absolute z-[12] flex w-4 touch-none cursor-ew-resize items-center justify-center any-pointer-coarse:w-6",
                  laneClass,
                )}
                style={{ left: x(moment.endMs) + CELL_PAD_PX - 5 }}
              >
                <span className={cn("w-1 rounded-full bg-primary", lane === null ? "h-5" : "h-4")} aria-hidden />
              </span>
            ) : null}
          </span>
        );
      })}

      {commands.map((batch) => (
        <CommandEventMarker
          key={batch[0]!.id}
          blockId={batch[0]!.id}
          atMs={batch[0]!.atMs}
          enabled={batch[0]!.instr.enabled}
          selected={batch.some((block) => selectedIds.has(block.id))}
          invalid={batch.some((block) => invalidTargets?.blockIds.has(block.id))}
          invalidMessage={invalidTargets?.blockMessage.get(batch[0]!.id)}
          viewStartMs={viewStartMs}
          pxPerSecond={pxPerSecond}
          onSelect={(additive) => onPickBlocks(batch.map((block) => block.id), additive)}
        />
      ))}
    </div>
  );
};
