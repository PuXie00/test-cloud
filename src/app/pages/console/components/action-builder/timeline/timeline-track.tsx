import { presetLabelOf } from "@/app/project/action-sequence/preset-registry";
import type {
  DynamicPresetBlock,
  InstructionBlock,
  KeyframePose,
  SequenceRefBlock,
  StaticPresetBlock,
} from "@/app/project/action-sequence/types";
import type { ResolvedMotionSegment, ResolvedPosePoint } from "@/app/project/action-sequence/resolve-sequence";
import type { InvalidTimelineTargets } from "@/app/project/action-sequence/validate-sequence";
import { isBlockSelected, type SequenceSelection } from "../sequence-selection";
import { CommandEventMarker } from "./command-event-marker";
import { PoseMarker } from "./pose-marker";
import { PresetProjection } from "./preset-projection";
import { isHolding, SegmentBand } from "./segment-band";
import { SequenceRefBar } from "./sequence-ref-bar";
import type { ControlledObject } from "./timeline-data";

export type TimelineTrackPose = {
  id: string;
  atMs: number;
  pose: KeyframePose;
  label?: string;
  isInitialPose: boolean;
  /** 有轴不设定（这一帧经过） */
  partial?: boolean;
};

export type TimelineTrackProps = {
  objectId: number;
  objectName: string;
  objectColor?: string;
  /** 没有行程尽头的转动轴 */
  rotary?: ControlledObject["rotary"];
  poses: TimelineTrackPose[];
  commands: InstructionBlock[];
  staticPresets: StaticPresetBlock[];
  dynamicPresets: DynamicPresetBlock[];
  /** 这一行用到的引用（引用的另一条序列） */
  sequenceRefs?: SequenceRefBlock[];
  readOnlyRefs?: boolean;
  /** 被引用序列现在的名字；删了的为 undefined */
  sequenceNameOf?: (sequenceId: number) => string | undefined;
  /** 双击引用：打开被引用的序列 */
  onOpenSequence?: (sequenceId: number) => void;
  resolvedInitialPose?: ResolvedPosePoint;
  generatedTicksByPreset: Record<string, number[]>;
  segments: ResolvedMotionSegment[];
  /** 单帧：位姿的时刻是出发时刻 */
  singleFrame?: boolean;
  selection: SequenceSelection;
  /** 两端都选中的运动区间 */
  selectedSegmentKeys: ReadonlySet<string>;
  viewStartMs: number;
  contentWidth: number;
  pxPerSecond: number;
  /** additive：Ctrl/⌘ 单击加选或减选 */
  onBlockSelect: (blockId: string, additive: boolean) => void;
  onSegmentSelect: (segment: ResolvedMotionSegment, additive: boolean) => void;
  /** 拖运动区间：startMs 是区间起点想去的时刻 */
  onSegmentMove?: (segment: ResolvedMotionSegment, startMs: number) => void;
  onPoseMove: (blockId: string, atMs: number) => void;
  onPresetMove: (blockId: string, atMs: number) => void;
  onDynamicPresetResize: (
    blockId: string,
    startMs: number,
    endMs: number,
    edge?: "start" | "end",
  ) => void;
  onBlockMoveEnd?: () => void;
  /** 双击位姿：选中这一时刻的整列位姿 */
  onPoseColumnSelect?: (atMs: number, additive: boolean) => void;
  invalidTargets?: InvalidTimelineTargets;
};

const presetLabel = (block: StaticPresetBlock | DynamicPresetBlock): string =>
  block.label ?? presetLabelOf(block.presetId);

const presetInitialPoseAtMs = (
  initial: ResolvedPosePoint | undefined,
  blockId: string,
): number | undefined => (initial?.sourceBlockId === blockId ? initial.atMs : undefined);

/** 这一段转动轴转多少，俯视顺时针为正 */
const segmentTurn = (segment: ResolvedMotionSegment, { axis, sign }: NonNullable<ControlledObject["rotary"]>): number => {
  const travel = segment.toPose[axis] - segment.fromPose[axis];
  return Math.abs(travel) < 0.05 ? 0 : travel * sign;
};

export const TimelineTrack = ({
  objectId,
  objectName,
  objectColor,
  rotary,
  poses,
  commands,
  staticPresets,
  dynamicPresets,
  sequenceRefs = [],
  readOnlyRefs = false,
  sequenceNameOf,
  onOpenSequence,
  resolvedInitialPose,
  generatedTicksByPreset,
  segments,
  singleFrame = false,
  selection,
  selectedSegmentKeys,
  viewStartMs,
  contentWidth,
  pxPerSecond,
  onBlockSelect,
  onSegmentSelect,
  onSegmentMove,
  onPoseMove,
  onPresetMove,
  onDynamicPresetResize,
  onBlockMoveEnd,
  onPoseColumnSelect,
  invalidTargets,
}: TimelineTrackProps) => (
    <div
      data-track-object-id={String(objectId)}
      className="relative h-9 shrink-0 any-pointer-coarse:h-10"
      style={{ width: contentWidth }}
      title={objectName}
    >
      {segments.map((segment) => (
        <SegmentBand
          key={segment.key}
          objectId={segment.objectId}
          fromRef={segment.fromRef}
          toRef={segment.toRef}
          startMs={segment.startMs}
          endMs={segment.endMs}
          selected={selectedSegmentKeys.has(segment.key)}
          color={objectColor}
          holding={isHolding(segment)}
          turn={rotary ? segmentTurn(segment, rotary) : 0}
          invalid={invalidTargets?.segmentKeys.has(segment.key) ?? false}
          invalidMessage={invalidTargets?.segmentMessage.get(segment.key)}
          viewStartMs={viewStartMs}
          pxPerSecond={pxPerSecond}
          onSelect={(additive) => onSegmentSelect(segment, additive)}
          onMove={onSegmentMove ? (startMs) => onSegmentMove(segment, startMs) : undefined}
          onMoveEnd={onBlockMoveEnd}
        />
      ))}
      {dynamicPresets.map((block) => (
        <PresetProjection
          key={block.id}
          blockId={block.id}
          kind="dynamic-preset"
          label={presetLabel(block)}
          startMs={block.startMs}
          endMs={block.endMs}
          generatedAtMs={generatedTicksByPreset[block.id] ?? []}
          initialPoseAtMs={presetInitialPoseAtMs(resolvedInitialPose, block.id)}
          selected={isBlockSelected(selection, block.id)}
          invalid={invalidTargets?.blockIds.has(block.id) ?? false}
          invalidMessage={invalidTargets?.blockMessage.get(block.id)}
          viewStartMs={viewStartMs}
          pxPerSecond={pxPerSecond}
          onSelect={(additive) => onBlockSelect(block.id, additive)}
          onMove={(nextAtMs) => onPresetMove(block.id, nextAtMs)}
          onMoveEnd={onBlockMoveEnd}
          onResize={(nextStart, nextEnd, edge) =>
            onDynamicPresetResize(block.id, nextStart, nextEnd, edge)
          }
        />
      ))}
      {sequenceRefs.map((block) => {
        const current = sequenceNameOf?.(block.sequenceId);
        return (
          <SequenceRefBar
            key={block.id}
            blockId={block.id}
            name={block.label ?? current ?? block.content.name}
            detached={sequenceNameOf !== undefined && current === undefined}
            atMs={block.atMs}
            durationMs={block.durationMs}
            selected={isBlockSelected(selection, block.id)}
            invalid={invalidTargets?.blockIds.has(block.id) ?? false}
            invalidMessage={invalidTargets?.blockMessage.get(block.id)}
            viewStartMs={viewStartMs}
            pxPerSecond={pxPerSecond}
            onSelect={(additive) => onBlockSelect(block.id, additive)}
            onMove={readOnlyRefs ? undefined : (nextAtMs) => onPresetMove(block.id, nextAtMs)}
            onMoveEnd={onBlockMoveEnd}
            onOpen={!readOnlyRefs && onOpenSequence && current !== undefined ? () => onOpenSequence(block.sequenceId) : undefined}
          />
        );
      })}
      {staticPresets.map((block) => (
        <PresetProjection
          key={block.id}
          blockId={block.id}
          kind="static-preset"
          label={presetLabel(block)}
          atMs={block.atMs}
          initialPoseAtMs={presetInitialPoseAtMs(resolvedInitialPose, block.id)}
          selected={isBlockSelected(selection, block.id)}
          invalid={invalidTargets?.blockIds.has(block.id) ?? false}
          invalidMessage={invalidTargets?.blockMessage.get(block.id)}
          viewStartMs={viewStartMs}
          pxPerSecond={pxPerSecond}
          onSelect={(additive) => onBlockSelect(block.id, additive)}
          onMove={(nextAtMs) => onPresetMove(block.id, nextAtMs)}
          onMoveEnd={onBlockMoveEnd}
        />
      ))}
      {poses.map((pose) => (
        <PoseMarker
          key={pose.id}
          blockId={pose.id}
          atMs={pose.atMs}
          label={pose.label}
          isInitialPose={pose.isInitialPose}
          partial={pose.partial}
          departure={singleFrame}
          selected={isBlockSelected(selection, pose.id)}
          invalid={invalidTargets?.blockIds.has(pose.id) ?? false}
          invalidMessage={invalidTargets?.blockMessage.get(pose.id)}
          viewStartMs={viewStartMs}
          pxPerSecond={pxPerSecond}
          onSelect={(additive) => onBlockSelect(pose.id, additive)}
          onMove={(nextAtMs) => onPoseMove(pose.id, nextAtMs)}
          onMoveEnd={onBlockMoveEnd}
          onSelectColumn={
            onPoseColumnSelect ? (additive) => onPoseColumnSelect(pose.atMs, additive) : undefined
          }
        />
      ))}
      {commands.map((command) => (
        <CommandEventMarker
          key={command.id}
          blockId={command.id}
          atMs={command.atMs}
          enabled={command.instr.enabled}
          selected={isBlockSelected(selection, command.id)}
          invalid={invalidTargets?.blockIds.has(command.id) ?? false}
          invalidMessage={invalidTargets?.blockMessage.get(command.id)}
          viewStartMs={viewStartMs}
          pxPerSecond={pxPerSecond}
          onSelect={(additive) => onBlockSelect(command.id, additive)}
        />
      ))}
    </div>
);
