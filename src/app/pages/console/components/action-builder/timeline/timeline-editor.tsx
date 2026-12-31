import { followDragPointer } from "./follow-drag-pointer";
import { useDisplayDocument } from "@/app/display/display-document";
import { scrollWithFingers, twoFingerAxis, twoFingerCenter } from "@/app/display/two-finger-scroll";
import { TOUCH_AVAILABLE_QUERY, useMediaQuery } from "@/app/display/use-media-query";
import { panel } from "@/app/panel/panel-events";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/app/components/ui/utils";
import type {
  ActionSequenceConfig,
  DynamicPresetBlock,
  PoseBlock,
  InstructionBlock,
  SequenceRefBlock,
  StaticPresetBlock,
  TimelineBlock,
  TimelineMarker,
} from "@/app/project/action-sequence/types";
import type { VirtualAxisId } from "@/app/project/project-document-types";
import { objectLineColor } from "../../../hooks/object-color";
import { resolveSelectionMode } from "../../../hooks/selection-range";
import { ObjectColorBar } from "../../object-color-marks";
import { blocksToMove, type Followers } from "../batch-ops";
import { sortedMarkers } from "../marker-ops";
import type { SharedPick } from "../pose-edit-store";
import type { PosePick } from "../use-pose-pick";
import { unsetAxesOf } from "@/app/project/action-sequence/keyframe-pose";
import {
  uncontrolledAxesOf,
  type ResolvedActionSequence,
  type ResolvedMotionSegment,
} from "@/app/project/action-sequence/resolve-sequence";
import { presetLabelOf } from "@/app/project/action-sequence/preset-registry";
import { isSingleFrame } from "@/app/project/action-sequence/single-frame-shape";
import type { InvalidTimelineTargets } from "@/app/project/action-sequence/validate-sequence";
import {
  segmentEndpointBlockIds,
  segmentSelection,
  selectedSegmentsOf,
  selectionBlockIds,
  selectionFromBlockIds,
  selectionMarkerIds,
  toggleBlockSelection,
  toggleMarkerSelection,
  toggleSegmentSelection,
  type ObjectFollow,
  type SequenceSelection,
} from "../sequence-selection";
import { MARKER_LANE_HEIGHT_PX, TimelineMarkerLane } from "./timeline-markers";
import { dragThresholdOf, isAdditiveClick, suppressNextClick, useDoublePress } from "./suppress-click";
import {
  formatTime,
  msToPx,
  pxToMs,
  snapTimeMs,
  TIME_STEP_MS,
  TIMELINE_PAD_LEFT,
  TRACK_LABEL_WIDTH,
  type ControlledObject as TimelineControlledObject,
} from "./timeline-data";
import { TimelineEdgeScrollContext, useEdgeScrollController } from "./timeline-edge-scroll";
import { TimelineHScroll } from "./timeline-h-scroll";
import { blockObjectIds, blockSpanMs, snapSpanStart, snapTargetTimes, snapToTargets } from "./timeline-snap";
import { isSequenceRefDrag, readSequenceRefDrag } from "../content-library/library-dnd";
import { GroupTrack } from "./group-track";
import { poseMoments, rulerMoments, sameMomentsFor, wholeRunOf, type PoseMoment, type TimeSpan } from "./pose-moments";
import { collectMarqueeBlockIds, collectTimeRangeBlockIds, columnBlockIds } from "./timeline-marquee";
import { computeNiceTimeTicks } from "./timeline-ticks";
import { TimelineRuler, TimelineRulerReadout } from "./timeline-ruler";
import {
  COLLAPSE_TRACK_COUNT,
  trackGroups,
  trackRowIndexOf,
  trackRows,
  type NamedGroup,
  type TrackGroup,
  type TrackRow,
} from "./track-groups";
import type { ReportLocation } from "../editor-dock/sequence-motion-report";
import { visibleGeneratedAtMs } from "./preset-ticks";
import { TimelineTrack } from "./timeline-track";
import {
  buildAxisCurves,
  fitCurveScales,
  visibleCurveObjectIds,
  type AxisCurve,
  type CurveGraph,
  type CurveKey,
  type CurveScales,
  type TimelineViewMode,
} from "./curve-data";
import {
  CurveObjectList,
  CurveScaleGutter,
  curvePlotLayout,
  TimelineCurves,
} from "./timeline-curves";
import { TrackCurveUnderlay } from "./track-curve-underlay";
import {
  canvasWidthPx,
  clampCursorMs,
  MARQUEE_THRESHOLD_PX,
  panViewStartMs,
  PLAYHEAD_GRAB_HALF_PX,
  TIMELINE_H_SCROLL_HEIGHT_PX,
  totEndMs,
  usedBandScreenRect,
  viewPxFromMs,
  viewStartForCursorZoom,
  fitAllPxPerSecond,
  followPlayheadViewStart,
  revealCursorViewStart,
  viewWindowEndMs,
  viewportDurationMs,
} from "./timeline-view-extent";

export type TimelineEditorProps = {
  sequence: ActionSequenceConfig;
  resolved: ResolvedActionSequence;
  objects: TimelineControlledObject[];
  selection: SequenceSelection;
  cursorMs: number;
  isPlaying?: boolean;
  timelinePxPerSecond: number;
  /** follow：轨道上点选时物体选中怎么跟（见 ObjectFollow）；不传时物体不跟 */
  onSelectionChange: (selection: SequenceSelection, follow?: ObjectFollow) => void;
  onCursorChange: (ms: number) => void;
  onScrubbingChange?: (scrubbing: boolean) => void;
  onPoseMove: (blockId: string, atMs: number) => void;
  onPresetMove: (blockId: string, atMs: number) => void;
  /** 挪一批：deltaMs 相对拖动开始；松手 onBlocksShiftEnd */
  onBlocksShift?: (blockIds: string[], deltaMs: number) => void;
  /** 拉开或收拢错峰的一批：第一批不动，总共错开 spanMs */
  onBlocksStretch?: (blockIds: string[], spanMs: number) => void;
  onBlocksShiftEnd?: () => void;
  /** 挪这些块时后面的跟不跟：跟着走的不当吸附目标 */
  followersOf?: (blockIds: readonly string[]) => Followers;
  onDynamicPresetResize: (blockId: string, startMs: number, endMs: number) => void;
  onTimelinePxPerSecondChange: (pxPerSecond: number) => void;
  invalidTargets?: InvalidTimelineTargets;
  /** 与 3D 同步的物体选中，左侧物体列表据此显示选中 */
  selectedObjectIds?: readonly number[];
  /** 点左侧物体名；rowObjectIds 为列表顺序，供 Shift 连选 */
  onObjectClick?: (
    objectId: number,
    event: Pick<React.MouseEvent<HTMLElement>, "ctrlKey" | "metaKey" | "shiftKey">,
    rowObjectIds: readonly number[],
  ) => void;
  /** 点一格、点时刻、点组名、点全程：模型、位姿、游标一起定；不传时不分组，标尺上也不画时刻 */
  onPick?: (pick: PosePick) => void;
  /** 存过的快捷分组：成员一样时用它的名字，只含一组里的几台时在那组下面占一行 */
  namedGroups?: readonly NamedGroup[];
  /** 拖动块和指针时吸附到指针、其它行的块、序列起止和整秒；拖的时候按住 Alt 临时不吸 */
  snapEnabled?: boolean;
  /** 变化时缩放到全部 */
  fitRequestId?: number;
  /** id 变化时缩放到这一段并从它的开头显示（通道过渡：所选过渡，前后各露一点来源动作） */
  focusRange?: { id: number; startMs: number; endMs: number };
  /** 变化时把跑到视野外的指针移回视野（跳关键帧） */
  revealCursorRequestId?: number;
  reportLocation?: ReportLocation | null;
  /** 拖标记：deltaMs 相对拖动开始 */
  onMarkersShift?: (markerIds: string[], deltaMs: number) => void;
  onMarkersShiftEnd?: () => void;
  /** 双击标记改名 */
  onMarkerRename?: (marker: TimelineMarker) => void;
  /** 轨道或曲线视图；缺省轨道 */
  viewMode?: TimelineViewMode;
  /** 曲线视图看的虚轴 */
  curveAxis?: VirtualAxisId;
  /** 曲线视图看位置还是速度 */
  curveGraph?: CurveGraph;
  /** 轨道视图只选了一个物体时，把它的曲线（curveAxis、curveGraph）铺在轨道区背后 */
  curveUnderlay?: boolean;
  /** 曲线上拖位姿的值：这些位姿的这根轴加 deltaValue（相对拖动开始） */
  onPoseAxisDrag?: (blockIds: string[], axis: VirtualAxisId, deltaValue: number) => void;
  onPoseAxisDragEnd?: () => void;
  /** 双击轨道上没有位姿的地方：在那个时刻给这一行的模型加位姿（吸附开着时对齐） */
  onCreatePoseAt?: (objectIds: readonly number[], atMs: number) => void;
  /**
   * 整体缩放：选中两段以上运动区间时选区有外框，拖右边改总时长（durationMs 相对拖动开始的选区）；
   * 松手调 onScaleSelectionEnd。不传时没有拖柄
   */
  onScaleSelection?: (blockIds: string[], durationMs: number) => void;
  onScaleSelectionEnd?: () => void;
  /** 动作序列库里序列现在的名字（引用的横条上显示）；引用的序列删了时查不到 */
  sequenceNames?: ReadonlyMap<number, string>;
  /** 通道过渡中的来源只供点选，不能拖动、打开或框选。 */
  readOnlyRefs?: boolean;
  /** 双击引用的横条：打开被引用的序列 */
  onOpenSequence?: (sequenceId: number) => void;
  /** 从动作序列库拖一条序列到轨道上：在落点引用它（吸附开着时对齐） */
  onDropSequence?: (sequenceId: number, atMs: number) => void;
};

const NO_OBJECT_IDS: readonly number[] = [];
const NO_GROUPS: readonly NamedGroup[] = [];

/** 一行多高；和轨道、名字的 h-9 any-pointer-coarse:h-10 对应 */
const TRACK_ROW_HEIGHT = 36;
const TOUCH_TRACK_ROW_HEIGHT = 40;
/** 同时选着的时刻不多时，在轨道里标出它们在哪 */
const SHOWN_MOMENT_LIMIT = 3;
const SHARED_SKIPPED_TOAST_ID = "whole-run-shared";

const collectSequenceObjectIds = (sequence: ActionSequenceConfig): number[] => {
  const objectIds = new Set<number>();
  for (const block of sequence.blocks) {
    if ("objectId" in block) objectIds.add(block.objectId);
    if ("orderedObjectIds" in block) {
      block.orderedObjectIds.forEach((objectId) => objectIds.add(objectId));
    }
  }
  return [...objectIds].filter((id) => Number.isFinite(id)).sort((a, b) => a - b);
};

const authoredPosesFor = (sequence: ActionSequenceConfig, objectId: number): PoseBlock[] =>
  sequence.blocks.filter(
    (block): block is PoseBlock => block.kind === "pose" && block.objectId === objectId,
  );

const commandsFor = (sequence: ActionSequenceConfig, objectId: number): InstructionBlock[] =>
  sequence.blocks.filter(
    (block): block is InstructionBlock => block.kind === "instruction" && block.objectId === objectId,
  );

const staticPresetsFor = (sequence: ActionSequenceConfig, objectId: number): StaticPresetBlock[] =>
  sequence.blocks.filter(
    (block): block is StaticPresetBlock =>
      block.kind === "static-preset" && block.orderedObjectIds.includes(objectId),
  );

const dynamicPresetsFor = (sequence: ActionSequenceConfig, objectId: number): DynamicPresetBlock[] =>
  sequence.blocks.filter(
    (block): block is DynamicPresetBlock =>
      block.kind === "dynamic-preset" && block.orderedObjectIds.includes(objectId),
  );

const sequenceRefsFor = (sequence: ActionSequenceConfig, objectId: number): SequenceRefBlock[] =>
  sequence.blocks.filter(
    (block): block is SequenceRefBlock =>
      block.kind === "sequence-ref" && block.orderedObjectIds.includes(objectId),
  );

const blockOriginMs = (block: TimelineBlock): number =>
  block.kind === "dynamic-preset" ? block.startMs : block.atMs;

/** 按行滚动的滚轮（deltaMode 1）一行算这么多像素 */
const WHEEL_LINE_PX = 16;

/** 拖动时换算时刻用的横向范围：left 处是视图起点，right 是时间区右边 */
type DragFrame = { left: number; right: number };

type MarqueeDrag = {
  startClientX: number;
  startClientY: number;
  currentClientX: number;
  currentClientY: number;
  boxing: boolean;
};

export const TimelineEditor = ({
  sequence,
  resolved,
  objects,
  selection,
  cursorMs,
  isPlaying = false,
  timelinePxPerSecond,
  onSelectionChange,
  onCursorChange,
  onScrubbingChange,
  onPoseMove,
  onPresetMove,
  onBlocksShift: shiftBlocks,
  onBlocksStretch,
  onBlocksShiftEnd,
  followersOf,
  onDynamicPresetResize,
  onTimelinePxPerSecondChange,
  invalidTargets,
  selectedObjectIds = NO_OBJECT_IDS,
  onObjectClick,
  onPick,
  namedGroups = NO_GROUPS,
  snapEnabled = true,
  fitRequestId = 0,
  focusRange,
  revealCursorRequestId = 0,
  reportLocation = null,
  onMarkersShift,
  onMarkersShiftEnd,
  onMarkerRename,
  viewMode = "tracks",
  curveAxis = "v1",
  curveGraph = "position",
  curveUnderlay = false,
  onPoseAxisDrag,
  onPoseAxisDragEnd,
  onCreatePoseAt,
  onScaleSelection,
  onScaleSelectionEnd,
  sequenceNames,
  readOnlyRefs = false,
  onOpenSequence,
  onDropSequence,
}: TimelineEditorProps) => {
  const onBlocksShift = readOnlyRefs ? undefined : shiftBlocks;
  const view = useDisplayDocument().defaultView ?? window;
  const viewportRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const labelNamesRef = useRef<HTMLDivElement>(null);
  const tracksRef = useRef<HTMLDivElement>(null);
  const rulerRef = useRef<HTMLDivElement>(null);
  const doublePress = useDoublePress();
  const groupDragOriginRef = useRef<ActionSequenceConfig | null>(null);
  // 一次拖动里只在开始时改一次选中；拖区间时记下这次拖的块和区间原来的起点
  const dragSelectedRef = useRef(false);
  const segmentDragRef = useRef<{ blockIds: string[]; originStartMs: number } | null>(null);
  const markerDragRef = useRef<{ markerIds: string[]; originAtMs: number } | null>(null);
  const momentDragRef = useRef<{ blockIds: string[]; targets: number[] } | null>(null);
  const rowHeight = useMediaQuery(TOUCH_AVAILABLE_QUERY) ? TOUCH_TRACK_ROW_HEIGHT : TRACK_ROW_HEIGHT;
  const curvesRef = useRef<HTMLDivElement>(null);
  // 曲线上拖值：这次拖的位姿和被拖关键帧原来的值
  const curveDragRef = useRef<{ blockIds: string[]; originValue: number } | null>(null);
  const [curveAreaHeight, setCurveAreaHeight] = useState(0);
  // 拖值时纵轴刻度不动，松手再按曲线适配
  const [frozenCurveScales, setFrozenCurveScales] = useState<CurveScales | null>(null);
  const curveMode = viewMode === "curves";
  const [viewportWidth, setViewportWidth] = useState(0);
  const [viewStartMs, setViewStartMs] = useState(0);
  // 拖动、贴边滚动在两次渲染之间也要读写视图起点：这份总是最新的
  const viewStartRef = useRef(viewStartMs);
  viewStartRef.current = viewStartMs;
  const setViewStart = useCallback((ms: number) => {
    viewStartRef.current = ms;
    setViewStartMs(ms);
  }, []);
  const pxPerSecondRef = useRef(timelinePxPerSecond);
  pxPerSecondRef.current = timelinePxPerSecond;
  const [marqueeKeyDown, setMarqueeKeyDown] = useState(false);
  const panelSelectHeld = useSyncExternalStore(panel.subscribeSelectHeld, panel.isSelectHeld);
  const [rangeSelectMs, setRangeSelectMs] = useState<{ startMs: number; endMs: number } | null>(null);
  // 从动作序列库拖序列过来时落点的时刻
  const [dropAtMs, setDropAtMs] = useState<number | null>(null);
  const [marquee, setMarquee] = useState<MarqueeDrag | null>(null);
  const [snapIndicatorMs, setSnapIndicatorMs] = useState<number | null>(null);
  const endPlayheadDrag = useRef<(() => void) | null>(null);
  useLayoutEffect(() => () => endPlayheadDrag.current?.(), [sequence.id]);
  // 拖动时按住 Alt 不吸附：捕获阶段先记下，块自己的拖动处理再读到
  const altHeldRef = useRef(false);
  const occupiedEndMs = resolved.totalMs;
  const pxPerSecond = timelinePxPerSecond;

  useEffect(() => {
    const track = (event: PointerEvent | KeyboardEvent) => {
      altHeldRef.current = event.altKey;
    };
    // touch-action 必须在手指落下前确定。按住修饰键时允许纵向框选，松手恢复轨道滚动。
    const trackKeys = (event: KeyboardEvent) => {
      track(event);
      setMarqueeKeyDown(event.shiftKey || event.ctrlKey || event.metaKey);
    };
    const clearKeys = () => {
      altHeldRef.current = false;
      setMarqueeKeyDown(false);
    };
    const clearIndicator = () => setSnapIndicatorMs(null);
    view.addEventListener("pointerdown", track, { capture: true });
    view.addEventListener("pointermove", track, { capture: true });
    view.addEventListener("keydown", trackKeys, { capture: true });
    view.addEventListener("keyup", trackKeys, { capture: true });
    view.addEventListener("blur", clearKeys);
    view.addEventListener("pointerup", clearIndicator);
    return () => {
      view.removeEventListener("pointerdown", track, { capture: true });
      view.removeEventListener("pointermove", track, { capture: true });
      view.removeEventListener("keydown", trackKeys, { capture: true });
      view.removeEventListener("keyup", trackKeys, { capture: true });
      view.removeEventListener("blur", clearKeys);
      view.removeEventListener("pointerup", clearIndicator);
    };
  }, [view]);

  useEffect(() => {
    setViewStart(0);
  }, [sequence.id, setViewStart]);

  useEffect(() => {
    const el = scrollRef.current;
    const Observer = el?.ownerDocument.defaultView?.ResizeObserver ?? globalThis.ResizeObserver;
    if (!el || !Observer) return;
    const update = () => setViewportWidth(el.clientWidth);
    update();
    const observer = new Observer(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const el = curvesRef.current;
    const Observer = el?.ownerDocument.defaultView?.ResizeObserver ?? globalThis.ResizeObserver;
    if (!curveMode || !el || !Observer) return;
    const update = () => setCurveAreaHeight(el.clientHeight);
    update();
    const observer = new Observer(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [curveMode]);

  const viewportMs = viewportDurationMs(viewportWidth, pxPerSecond);
  const viewEndMs = viewWindowEndMs(viewStartMs, viewportMs);
  const tot = totEndMs(occupiedEndMs, viewEndMs, viewportMs);
  const canvasWidth = canvasWidthPx(viewportWidth);
  const contentWidth = Math.max(canvasWidth - TIMELINE_PAD_LEFT, 1);
  const used = usedBandScreenRect(occupiedEndMs, viewStartMs, pxPerSecond);

  const markers = useMemo(() => sortedMarkers(sequence), [sequence]);
  const singleFrame = useMemo(() => isSingleFrame(sequence), [sequence]);
  const selectedMarkerIds = selectionMarkerIds(selection);

  // 缩放到全部：从 0 开始，整条序列和所有标记铺满时间区
  const fitEndMs = Math.max(occupiedEndMs, markers.at(-1)?.atMs ?? 0);
  const fitStateRef = useRef({ totalMs: fitEndMs, viewportWidth, onTimelinePxPerSecondChange, pxPerSecond });
  fitStateRef.current = { totalMs: fitEndMs, viewportWidth, onTimelinePxPerSecondChange, pxPerSecond };
  // 「适合窗口」改的缩放不按游标对齐（从 0 开始铺满）
  const skipZoomAnchorRef = useRef(false);
  useEffect(() => {
    if (fitRequestId === 0) return;
    const { totalMs, viewportWidth: width, onTimelinePxPerSecondChange: setPx, pxPerSecond: currentPx } =
      fitStateRef.current;
    const nextPx = fitAllPxPerSecond(totalMs, width);
    if (nextPx !== currentPx) skipZoomAnchorRef.current = true;
    setPx(nextPx);
    setViewStart(0);
  }, [fitRequestId, setViewStart]);

  // 缩放到给定的一段：这一段铺满时间区，从它的开头显示
  const focusId = focusRange?.id;
  const focusRangeRef = useRef(focusRange);
  focusRangeRef.current = focusRange;
  useEffect(() => {
    const range = focusRangeRef.current;
    if (focusId === undefined || !range) return;
    const { viewportWidth: width, onTimelinePxPerSecondChange: setPx, pxPerSecond: currentPx } = fitStateRef.current;
    const nextPx = fitAllPxPerSecond(range.endMs - range.startMs, width);
    if (nextPx !== currentPx) skipZoomAnchorRef.current = true;
    setPx(nextPx);
    setViewStart(range.startMs);
  }, [focusId, setViewStart]);

  // 缩放（工具栏滑条、− +）以游标为准：游标在视野里时它在屏幕上的位置不变，不在视野里时缩放完放到中间
  const zoomStateRef = useRef({ pxPerSecond, cursorMs, viewportWidth });
  useLayoutEffect(() => {
    const previous = zoomStateRef.current;
    zoomStateRef.current = { pxPerSecond, cursorMs, viewportWidth };
    if (previous.pxPerSecond === pxPerSecond) return;
    if (skipZoomAnchorRef.current) {
      skipZoomAnchorRef.current = false;
      return;
    }
    setViewStart(
      viewStartForCursorZoom({
        cursorMs,
        viewStartMs: viewStartRef.current,
        viewportWidthPx: viewportWidth,
        previousPxPerSecond: previous.pxPerSecond,
        nextPxPerSecond: pxPerSecond,
      }),
    );
  }, [pxPerSecond, cursorMs, viewportWidth, setViewStart]);

  // 跳关键帧后指针在视野外时移回视野中间
  const revealStateRef = useRef({ cursorMs, viewportMs });
  revealStateRef.current = { cursorMs, viewportMs };
  useEffect(() => {
    if (revealCursorRequestId === 0) return;
    const { cursorMs: target, viewportMs: span } = revealStateRef.current;
    setViewStartMs((current) =>
      revealCursorViewStart({ cursorMs: target, viewStartMs: current, viewportMs: span }),
    );
  }, [revealCursorRequestId]);

  useEffect(() => {
    if (!isPlaying) return;
    setViewStartMs((current) =>
      followPlayheadViewStart({
        cursorMs,
        viewStartMs: current,
        viewportMs,
      }),
    );
  }, [isPlaying, cursorMs, viewportMs]);
  const majorTicks = useMemo(
    () =>
      computeNiceTimeTicks(pxPerSecond, viewEndMs, viewStartMs).ticks.filter(
        (tick) => tick.kind === "major",
      ),
    [pxPerSecond, viewEndMs, viewStartMs],
  );

  const objectNameById = useMemo(() => {
    const names = new Map<number, string>();
    for (const object of objects) names.set(object.id, object.name);
    return names;
  }, [objects]);

  const objectIdsInRowOrder = useMemo(() => collectSequenceObjectIds(sequence), [sequence]);

  const objectsById = useMemo(
    () => new Map(objects.map((object) => [object.id, object])),
    [objects],
  );
  const visibleCurveIds = useMemo(
    () => visibleCurveObjectIds(objectIdsInRowOrder, selectedObjectIds),
    [objectIdsInRowOrder, selectedObjectIds],
  );
  const curves = useMemo(
    () =>
      curveMode
        ? buildAxisCurves({ resolved, objectIds: visibleCurveIds, axis: curveAxis, objects })
        : [],
    [curveMode, resolved, visibleCurveIds, curveAxis, objects],
  );
  const fittedCurveScales = useMemo(() => fitCurveScales(curves), [curves]);
  const underlayObjectId =
    !curveMode &&
    curveUnderlay &&
    selectedObjectIds.length === 1 &&
    objectIdsInRowOrder.includes(selectedObjectIds[0]!)
      ? selectedObjectIds[0]!
      : null;
  const underlayCurve = useMemo(
    () =>
      underlayObjectId === null
        ? null
        : (buildAxisCurves({ resolved, objectIds: [underlayObjectId], axis: curveAxis, objects })[0] ??
          null),
    [underlayObjectId, resolved, curveAxis, objects],
  );
  // 选中的块所属的物体：曲线加粗，靠选中区分是哪条（不靠悬停，触屏也能用）
  const emphasizedObjectIds = useMemo(() => {
    const ids = new Set(selectionBlockIds(selection));
    return [
      ...new Set(sequence.blocks.filter((block) => ids.has(block.id)).flatMap(blockObjectIds)),
    ];
  }, [selection, sequence]);
  const curveScales = frozenCurveScales ?? fittedCurveScales;
  const curveRange = curveScales[curveGraph];
  const curveLayout = curvePlotLayout(curveAreaHeight);

  const rows = useMemo(
    () =>
      objectIdsInRowOrder.map((objectId) => {
        const initial = resolved.initialPoseByObject.get(objectId);
        const uncontrolled = uncontrolledAxesOf(resolved, objectId);
        const dynamicPresets = dynamicPresetsFor(sequence, objectId);
        const generatedTicksByPreset: Record<string, number[]> = {};
        for (const block of dynamicPresets) {
          generatedTicksByPreset[block.id] = visibleGeneratedAtMs(resolved.poses, objectId, block.id);
        }
        return {
          objectId,
          objectName: objectNameById.get(objectId) ?? `模型 ${objectId}`,
          poses: authoredPosesFor(sequence, objectId).map((block) => ({
            id: block.id,
            atMs: block.atMs,
            pose: block.pose,
            label: block.label,
            isInitialPose: initial?.sourceRef === block.id,
            // 序列整体不控制的轴不算“经过”
            partial: unsetAxesOf(block.pose).some((axis) => !uncontrolled.includes(axis)),
          })),
          commands: commandsFor(sequence, objectId),
          staticPresets: staticPresetsFor(sequence, objectId),
          dynamicPresets,
          sequenceRefs: sequenceRefsFor(sequence, objectId),
          resolvedInitialPose: initial,
          generatedTicksByPreset,
          segments: resolved.segments.filter(
            (segment) => segment.objectId === objectId && segment.configurable,
          ),
        };
      }),
    [objectIdsInRowOrder, objectNameById, resolved, sequence],
  );

  const selectedSegmentKeys = useMemo(() => {
    const segments = selectedSegmentsOf(resolved, selection);
    return new Set(segments.map((segment) => segment.key));
  }, [resolved, selection]);

  // 一屏放不下时按组收起，点组名左边的箭头展开
  const rowByObjectId = useMemo(() => new Map(rows.map((row) => [row.objectId, row])), [rows]);
  const groups = useMemo(
    () => trackGroups(objectIdsInRowOrder, objectsById, namedGroups),
    [objectIdsInRowOrder, objectsById, namedGroups],
  );
  const [toggledGroups, setToggledGroups] = useState<ReadonlySet<string>>(new Set());
  const collapsed = onPick !== undefined && !readOnlyRefs && objectIdsInRowOrder.length > COLLAPSE_TRACK_COUNT;
  const displayRows = useMemo(
    (): TrackRow[] =>
      collapsed
        ? trackRows(groups, namedGroups, toggledGroups)
        : objectIdsInRowOrder.map((objectId) => ({ kind: "object", objectId, nested: false })),
    [collapsed, groups, namedGroups, toggledGroups, objectIdsInRowOrder],
  );
  const rowIndexOf = useMemo(() => trackRowIndexOf(displayRows), [displayRows]);
  const rowObjectIds = useMemo(
    () => displayRows.flatMap((row) => (row.kind === "object" ? [row.objectId] : [])),
    [displayRows],
  );
  const groupMoments = useMemo(
    () =>
      new Map(
        displayRows.flatMap((row) =>
          row.kind === "group" ? [[row.group.key, poseMoments(sequence, row.group.objectIds)] as const] : [],
        ),
      ),
    [displayRows, sequence],
  );
  const blockIdByRef = useMemo(
    () => new Map(resolved.poses.map((point) => [point.sourceRef, point.sourceBlockId ?? null])),
    [resolved],
  );
  const selectedIds = useMemo(() => new Set(selectionBlockIds(selection)), [selection]);
  // 标尺上的时刻：选着模型时是它们的，没选就是全部。只按时间归，依次出场的才能单独点其中一批
  const moments = useMemo(() => {
    if (!onPick || readOnlyRefs) return [];
    const own = selectedObjectIds.length > 0 ? poseMoments(sequence, selectedObjectIds, { byTime: true }) : [];
    return own.length > 0 ? own : rulerMoments(sequence);
  }, [onPick, readOnlyRefs, sequence, selectedObjectIds]);
  const activeMoments = useMemo(
    () => moments.filter((moment) => moment.blocks.some((block) => selectedIds.has(block.id))),
    [moments, selectedIds],
  );
  const wholeRun = useMemo(
    () => wholeRunOf(sequence, selectedObjectIds.length > 0 ? selectedObjectIds : objectIdsInRowOrder),
    [sequence, selectedObjectIds, objectIdsInRowOrder],
  );

  // 选中两段以上运动区间：选区外框（最早到最晚、选中物体所在的行），右边拖柄整体缩放
  const scaleFrame = useMemo(() => {
    if (readOnlyRefs || curveMode || !onScaleSelection || selectedSegmentKeys.size < 2) return null;
    const ids = new Set(selectionBlockIds(selection));
    const blocks = sequence.blocks.filter((block) => ids.has(block.id));
    if (blocks.length === 0) return null;
    const startMs = Math.min(...blocks.map(blockOriginMs));
    const endMs = Math.max(...blocks.map((block) => blockSpanMs(block).endMs));
    const rowIndices = blocks
      .flatMap(blockObjectIds)
      .flatMap((objectId) => rowIndexOf.get(objectId) ?? []);
    if (endMs <= startMs || rowIndices.length === 0) return null;
    return { startMs, endMs, firstRow: Math.min(...rowIndices), lastRow: Math.max(...rowIndices) };
  }, [readOnlyRefs, curveMode, onScaleSelection, selectedSegmentKeys, selection, sequence, rowIndexOf]);
  const [scaleDrag, setScaleDrag] = useState<{ originDurationMs: number } | null>(null);

  /** follow 为 null 时只改块的选中，物体不跟 */
  const selectAndFollow = (next: SequenceSelection, follow: ObjectFollow | null) => {
    if (follow) onSelectionChange(next, follow);
    else onSelectionChange(next);
  };

  const marqueeBlockIds = (ids: string[], additive: boolean) =>
    selectionFromBlockIds(additive ? [...selectionBlockIds(selection), ...ids] : ids);

  /** follow 为 false：曲线视图里点选，物体选中不跟（曲线按选中的物体显示） */
  const handleBlockSelect = (blockId: string, additive: boolean, follow = true) => {
    selectAndFollow(
      additive ? toggleBlockSelection(selection, blockId) : { kind: "block", blockId },
      follow ? (additive ? "add" : "replace") : null,
    );
  };

  /** 点区间等于选中它两端的块 */
  const handleSegmentSelect = (
    segment: ResolvedMotionSegment,
    additive: boolean,
    follow = true,
  ) => {
    selectAndFollow(
      additive
        ? toggleSegmentSelection(resolved, selection, segment)
        : segmentSelection(resolved, segment),
      follow ? (additive ? "add" : "replace") : null,
    );
  };

  /** 时间区的横向范围（左边去掉内边距） */
  const scrollFrame = (): DragFrame | null => {
    const rect = scrollRef.current?.getBoundingClientRect();
    return rect ? { left: rect.left + TIMELINE_PAD_LEFT, right: rect.right } : null;
  };

  /** 指针所在的时刻；clampToFrame 时出了左右边按边上算（拖游标时游标停在边上，视图贴边滚） */
  const frameMs = (frame: DragFrame, clientX: number, clampToFrame = false): number => {
    const x =
      clampToFrame && frame.right - frame.left > 1
        ? Math.min(Math.max(clientX, frame.left), frame.right - 1)
        : clientX;
    return clampCursorMs(viewStartRef.current + pxToMs(x - frame.left, pxPerSecond));
  };

  const clientToMs = (clientX: number): number => {
    const frame = scrollFrame();
    return frame ? frameMs(frame, clientX) : 0;
  };

  // 拖到时间区左右边上时视图自己滚（拖游标、拖块、拖标记、Shift 拖选时间段）
  const beginEdgeScroll = useEdgeScrollController({
    getBounds: scrollFrame,
    getViewStartMs: () => viewStartRef.current,
    setViewStartMs: setViewStart,
    pxPerSecond,
  });

  const clientToRow = (clientY: number): number => {
    // 轨道区跟着滚动区走，取到的上沿已经带着滚动量
    const top = tracksRef.current?.getBoundingClientRect().top;
    return top === undefined ? 0 : Math.max(0, Math.floor((clientY - top) / rowHeight));
  };

  /** 磁吸：关掉或按住 Alt 时原样返回；indicate 为 true 时在吸附处画竖线 */
  const applySnap = (ms: number, targets: readonly number[], indicate = true): number => {
    if (!snapEnabled || altHeldRef.current) {
      if (indicate) setSnapIndicatorMs(null);
      return ms;
    }
    const result = snapToTargets(ms, targets, pxPerSecond);
    if (indicate) setSnapIndicatorMs(result.snappedTo);
    return result.ms;
  };

  /** 指针吸到块的时刻、序列起止和整秒 */
  const snapCursor = (ms: number, indicate = true): number =>
    applySnap(ms, snapTargetTimes({ sequence, totalMs: occupiedEndMs }), indicate);

  /** 双击轨道上没有位姿的地方加位姿：空白处、两下之间的运动都算。第二下多半按在游标上，所以在捕获阶段认 */
  const handleTracksDoublePress = (event: React.PointerEvent<HTMLDivElement>): boolean => {
    if (event.button !== 0 || !onCreatePoseAt || curveMode || readOnlyRefs) return false;
    if (event.shiftKey || isAdditiveClick(event) || !(event.target instanceof view.Element)) return false;
    const onTracks = tracksRef.current?.contains(event.target) || event.target.closest("[data-playhead-grab]");
    const button = event.target.closest("button, [role='button']");
    if (!onTracks || (button && !button.hasAttribute("data-marquee-start"))) {
      doublePress.cancel();
      return false;
    }
    if (!doublePress.press(event.nativeEvent)) return false;
    const row = displayRows[clientToRow(event.clientY)];
    if (!row) return false;
    onCreatePoseAt(
      row.kind === "group" ? row.group.objectIds : [row.objectId],
      snapCursor(clientToMs(event.clientX), false),
    );
    // 松手补的那次 click 会改选脚下的运动区间，新加的位姿就白选了
    if (button) followDragPointer(view, event.pointerId, () => {}, () => suppressNextClick(view));
    return true;
  };

  const handleScrollPointerDownCapture = (event: React.PointerEvent<HTMLDivElement>) => {
    const ruler = rulerRef.current;
    const rulerRect = ruler?.getBoundingClientRect();
    // 手指按在标尺下沿几像素内时，浏览器会把它吸到标尺上；按下的位置在轨道里，就交给轨道
    const pulledToRuler =
      !curveMode && ruler && rulerRect && rulerRect.height > 0 && event.clientY > rulerRect.bottom &&
      event.target instanceof view.Node && ruler.contains(event.target);
    if (!pulledToRuler && !handleTracksDoublePress(event)) return;
    event.preventDefault();
    event.stopPropagation();
    if (pulledToRuler) handleTracksPointerDown(event);
  };

  /** 拖块时不吸这些块所在行的块，吸指针 */
  const blockSnapTargets = (blockIds: ReadonlySet<string>): number[] =>
    snapTargetTimes({
      sequence,
      totalMs: occupiedEndMs,
      cursorMs,
      excludeObjectIds: new Set(
        sequence.blocks.filter((block) => blockIds.has(block.id)).flatMap(blockObjectIds),
      ),
    });

  /**
   * 拖游标：指针出了左右边时游标停在边上，视图贴边滚、游标跟着走。
   * frame 是按下处的横向范围（标尺用自己的，轨道里的游标用时间区的）
   */
  const startPlayheadDrag = (event: React.PointerEvent<Element>, frame: DragFrame | null) => {
    if (endPlayheadDrag.current) return;
    const { pointerId } = event;
    let lastClientX = event.clientX;
    const update = () => {
      const current = frame ?? scrollFrame();
      if (current) onCursorChange(snapCursor(frameMs(current, lastClientX, true)));
    };
    const handleMove = (moveEvent: PointerEvent) => {
      lastClientX = moveEvent.clientX;
      update();
    };
    const edgeScroll = beginEdgeScroll(event.pointerId, update);
    const end = () => {
      endPlayheadDrag.current = null;
      stopListening();
      edgeScroll.end();
      onScrubbingChange?.(false);
    };
    const stopListening = followDragPointer(view, pointerId, handleMove, end, end);
    endPlayheadDrag.current = end;
    onScrubbingChange?.(true);
  };

  const handlePlayheadDrag = (event: React.PointerEvent<Element>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    startPlayheadDrag(event, null);
  };

  /** 游标头：拖动游标；Shift 或面板「选择」键按住时和标尺一样拖选时间段 */
  const handlePlayheadHeadDown = (event: React.PointerEvent<Element>) => {
    const frame = scrollFrame();
    if (event.button === 0 && frame && !readOnlyRefs && (event.shiftKey || panel.isSelectHeld())) {
      event.preventDefault();
      startRangeSelect(frame, event, isAdditiveClick(event));
      return;
    }
    handlePlayheadDrag(event);
  };

  /** 标尺内层的横向范围：left 处是视图起点 */
  const rulerFrame = (target: HTMLElement): DragFrame => {
    const rect = target.getBoundingClientRect();
    return { left: rect.left, right: rect.right };
  };

  /** Shift 拖标尺：选中这段时间里所有物体的块；加 Ctrl/⌘ 加选。视图贴边滚 */
  const startRangeSelect = (frame: DragFrame, event: React.PointerEvent, additive: boolean) => {
    const startMs = frameMs(frame, event.clientX);
    let lastClientX = event.clientX;
    const currentMs = () => frameMs(frame, lastClientX, true);
    setRangeSelectMs({ startMs, endMs: startMs });
    const update = () => setRangeSelectMs({ startMs, endMs: currentMs() });
    const handleMove = (moveEvent: PointerEvent) => {
      lastClientX = moveEvent.clientX;
      update();
    };
    const clear = () => {
      edgeScroll.end();
      setRangeSelectMs(null);
    };
    const handleUp = () => {
      clear();
      const endMs = currentMs();
      if (endMs === startMs) return;
      const hits = collectTimeRangeBlockIds(sequence, { startMs, endMs });
      const ids = additive ? [...selectionBlockIds(selection), ...hits] : hits;
      onSelectionChange(selectionFromBlockIds(ids), additive ? "add" : "replace");
    };
    const edgeScroll = beginEdgeScroll(event.pointerId, update);
    followDragPointer(view, event.pointerId, handleMove, handleUp, clear);
  };

  /** 按下标尺：游标跳过去接着拖；Shift 拖选时间段 */
  const handleRulerPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const frame = rulerFrame(event.currentTarget);
    if (!readOnlyRefs && (event.shiftKey || panel.isSelectHeld())) {
      startRangeSelect(frame, event, isAdditiveClick(event));
      return;
    }
    onCursorChange(snapCursor(frameMs(frame, event.clientX)));
    startPlayheadDrag(event, frame);
  };

  /** 选中这一时刻所有物体的位姿（整列）；additive 时加选，已经整列选中的再点去掉 */
  const handleColumnSelect = (atMs: number, additive: boolean) => {
    const ids = columnBlockIds(sequence, atMs);
    if (ids.length === 0) return;
    if (!additive) {
      onSelectionChange(selectionFromBlockIds(ids), "replace");
      return;
    }
    const current = selectionBlockIds(selection);
    const whole = ids.every((id) => current.includes(id));
    onSelectionChange(
      selectionFromBlockIds(whole ? current.filter((id) => !ids.includes(id)) : [...current, ...ids]),
      "add",
    );
  };

  const momentIds = (moment: PoseMoment): string[] => moment.blocks.map((block) => block.id);
  const ownersOf = (blockIds: readonly string[]): number[] => {
    const ids = new Set(blockIds);
    return [...new Set(sequence.blocks.filter((block) => ids.has(block.id)).flatMap(blockObjectIds))];
  };
  /** 只点到共用预设里的几台：右侧先问一起改还是拆开 */
  const sharedPresetOf = (blockIds: readonly string[], objectIds: readonly number[], span: TimeSpan): SharedPick | null => {
    const ids = new Set(blockIds);
    const block = sequence.blocks.find(
      (item) =>
        ids.has(item.id) && (item.kind === "static-preset" || item.kind === "dynamic-preset") &&
        item.orderedObjectIds.some((id) => !objectIds.includes(id)),
    );
    if (block?.kind !== "static-preset" && block?.kind !== "dynamic-preset") return null;
    const label = block.label ?? presetLabelOf(block.presetId);
    return { blockId: block.id, objectIds: [...objectIds], startMs: span.startMs, endMs: span.endMs, label };
  };

  /** 加选：没全选上就加，全选上了就去掉；模型跟着选中的块走。focus 是这一格所在的组，3D 里和原来选的一起露出来 */
  const togglePick = (blockIds: readonly string[], objectIds: readonly number[], focus?: readonly number[]) => {
    const whole = blockIds.every((id) => selectedIds.has(id));
    const next = whole
      ? [...selectedIds].filter((id) => !blockIds.includes(id))
      : [...new Set([...selectedIds, ...blockIds])];
    const candidates = new Set([...selectedObjectIds, ...objectIds]);
    const picked = new Set(next);
    const owners = [
      ...new Set(
        sequence.blocks.flatMap((block) => {
          if (!picked.has(block.id)) return [];
          // 共用的预设只算选着的那几台
          const own = blockObjectIds(block).filter((id) => candidates.has(id));
          return own.length > 0 ? own : blockObjectIds(block);
        }),
      ),
    ];
    onPick?.({
      objectIds: owners, blockIds: next,
      ...(focus && { focusIds: owners.length > 0 ? [...new Set([...selectedObjectIds, ...focus])] : null }),
    });
  };

  /** 点一格：这一行的这一下 */
  const pickGroupMoment = (group: TrackGroup, moment: PoseMoment, additive: boolean) => {
    const blockIds = momentIds(moment);
    const owners = new Set(moment.blocks.flatMap((block) => block.objectIds));
    const objectIds = group.objectIds.filter((id) => owners.has(id));
    if (additive) {
      togglePick(blockIds, objectIds, group.objectIds);
      return;
    }
    onPick?.({
      objectIds, blockIds, cursorMs: moment.endMs, focusIds: group.objectIds,
      shared: sharedPresetOf(blockIds, group.objectIds, moment),
    });
  };

  /** 点两下之间的运动：这一行的这一段 */
  const pickGroupSegments = (
    group: TrackGroup,
    segments: readonly ResolvedMotionSegment[],
    additive: boolean,
  ) => {
    const whole = segments.every((segment) => selectedSegmentKeys.has(segment.key));
    const changed =
      additive && !whole ? segments.filter((segment) => !selectedSegmentKeys.has(segment.key)) : segments;
    const next = changed.reduce<SequenceSelection>(
      (current, segment) => toggleSegmentSelection(resolved, current, segment),
      additive ? selection : null,
    );
    const kept = additive ? selectedObjectIds : [];
    const objectIds = [...new Set([...kept, ...segments.map((segment) => segment.objectId)])];
    onPick?.({ objectIds, blockIds: [], selection: next, focusIds: [...new Set([...kept, ...group.objectIds])] });
  };

  /** 点动态预设、引用、指令 */
  const pickGroupBlocks = (group: TrackGroup, blockIds: readonly string[], additive: boolean) => {
    const owners = new Set(ownersOf(blockIds));
    const objectIds = group.objectIds.filter((id) => owners.has(id));
    if (additive) {
      togglePick(blockIds, objectIds, group.objectIds);
      return;
    }
    const block = sequence.blocks.find((item) => item.id === blockIds[0]);
    onPick?.({
      objectIds, blockIds, focusIds: group.objectIds,
      shared: block ? sharedPresetOf(blockIds, group.objectIds, blockSpanMs(block)) : null,
    });
  };

  /** 点引用里的一下：它改不了，右侧先问改原动作还是拆开 */
  const pickRefMoment = (group: TrackGroup, ref: SequenceRefBlock, moment: PoseMoment) => {
    const startMs = ref.atMs + moment.startMs;
    const endMs = ref.atMs + moment.endMs;
    const owners = new Set(moment.blocks.flatMap((block) => block.objectIds));
    const objectIds = group.objectIds.filter((id) => owners.has(id));
    const label = ref.label ?? sequenceNames?.get(ref.sequenceId) ?? ref.content.name;
    onPick?.({
      objectIds, blockIds: [ref.id], cursorMs: endMs, focusIds: group.objectIds,
      shared: { blockId: ref.id, objectIds, startMs, endMs, label },
    });
  };

  /** 点标尺上的时刻：选着的模型换到这一下，没选模型就是这一下的全部 */
  const pickRulerMoment = (moment: PoseMoment, additive: boolean) => {
    const blockIds = momentIds(moment);
    const owners = ownersOf(blockIds);
    const own = owners.filter((id) => selectedObjectIds.includes(id));
    const objectIds = own.length > 0 ? own : owners;
    if (additive) {
      togglePick(blockIds, objectIds);
      return;
    }
    onPick?.({
      objectIds, blockIds, cursorMs: moment.endMs,
      ...(own.length === 0 && { focusIds: null }),
      shared: sharedPresetOf(blockIds, objectIds, moment),
    });
  };

  /** 点组名：换成这一组，时刻不变；Ctrl 点加上或去掉，Shift 点连着选几组 */
  const pickGroup = (group: TrackGroup, event: Pick<React.MouseEvent, "ctrlKey" | "metaKey" | "shiftKey">) => {
    const mode = resolveSelectionMode(event);
    let objectIds = group.objectIds;
    if (mode === "toggle") {
      objectIds = group.objectIds.every((id) => selectedObjectIds.includes(id))
        ? selectedObjectIds.filter((id) => !group.objectIds.includes(id))
        : [...new Set([...selectedObjectIds, ...group.objectIds])];
    } else if (mode === "range") {
      const last = selectedObjectIds.at(-1);
      const from = groups.findIndex((item) => last !== undefined && item.objectIds.includes(last));
      const to = groups.findIndex((item) => group.objectIds.every((id) => item.objectIds.includes(id)));
      if (from >= 0 && to >= 0 && from !== to) {
        objectIds = groups.slice(Math.min(from, to), Math.max(from, to) + 1).flatMap((item) => item.objectIds);
      }
    }
    onPick?.({
      objectIds, blockIds: sameMomentsFor(sequence, [...selectedIds], cursorMs, objectIds),
      focusIds: objectIds.length > 0 ? objectIds : null,
    });
  };

  /** 全程：选着的模型从头到尾，没选就是全部 */
  const pickWholeRun = () => {
    const objectIds = selectedObjectIds.length > 0 ? selectedObjectIds : objectIdsInRowOrder;
    onPick?.({ objectIds, blockIds: wholeRun.blockIds });
    if (wholeRun.sharedCount > 0) {
      toast.info(`${wholeRun.sharedCount} 个预设或引用和别的模型共用，没有选上`, { id: SHARED_SKIPPED_TOAST_ID });
    }
  };

  /** 拖一格、拖标尺上的一下：选着的一起走，没选着的先选中它。跟着走的块不当吸附目标 */
  const momentDrag = (moment: PoseMoment, blockIds: readonly string[], pickFirst: () => void) => {
    if (momentDragRef.current) return momentDragRef.current;
    const grouped = momentIds(moment).some((id) => selectedIds.has(id));
    if (!grouped) pickFirst();
    const dragged = grouped ? [...selectedIds] : [...blockIds];
    const moving = blocksToMove(sequence, dragged, followersOf?.(dragged) ?? "none");
    momentDragRef.current = {
      blockIds: dragged,
      targets: snapTargetTimes({
        sequence, totalMs: occupiedEndMs, cursorMs,
        excludeObjectIds: new Set(ownersOf(moving.blockIds)), excludeMarkerIds: new Set(moving.markerIds),
      }),
    };
    return momentDragRef.current;
  };
  const handleMomentMove = (moment: PoseMoment, deltaMs: number, pickFirst: () => void) => {
    if (!onBlocksShift) return;
    const { blockIds, targets } = momentDrag(moment, momentIds(moment), pickFirst);
    const proposedMs = Math.max(0, moment.startMs + deltaMs);
    const startMs = moment.endMs > moment.startMs
      ? snapSpan(proposedMs, moment.endMs - moment.startMs, targets)
      : applySnap(proposedMs, targets);
    onBlocksShift(blockIds, startMs - moment.startMs);
  };
  /** 拖错峰的一格的右端：第一批不动，最后一批到指针这里 */
  const handleMomentStretch = (moment: PoseMoment, deltaMs: number) => {
    const { targets } = momentDrag(moment, momentIds(moment), () => {});
    const endMs = applySnap(Math.max(moment.startMs, moment.endMs + deltaMs), targets);
    onBlocksStretch?.(momentIds(moment), Math.max(0, endMs - moment.startMs));
  };

  // 滚轮上下滚轨道（浏览器自己滚）；Shift+滚轮、触控板横滑左右平移时间；滚轮不缩放
  useEffect(() => {
    const scrollEl = scrollRef.current;
    if (!scrollEl) return;
    const onWheel = (event: WheelEvent) => {
      const horizontal = event.shiftKey
        ? event.deltaX || event.deltaY
        : Math.abs(event.deltaX) > Math.abs(event.deltaY)
          ? event.deltaX
          : 0;
      if (horizontal === 0) return;
      event.preventDefault();
      const unitPx =
        event.deltaMode === 1 ? WHEEL_LINE_PX : event.deltaMode === 2 ? scrollEl.clientWidth : 1;
      setViewStart(panViewStartMs(viewStartRef.current, -horizontal * unitPx, pxPerSecondRef.current));
    };
    scrollEl.addEventListener("wheel", onWheel, { passive: false });
    return () => scrollEl.removeEventListener("wheel", onWheel);
  }, [setViewStart]);

  // 双指在编辑区左右挪时间、上下翻行，先往哪边动就锁定哪边；第二指接触时结束第一指可能启动的块、游标或框选拖动。
  useEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll) return;
    let primary: PointerEvent | null = null;
    let last: { x: number; y: number } | null = null;
    let axis: "x" | "y" | null = null;
    const remember = (event: PointerEvent) => {
      if (event.pointerType === "touch" && event.isPrimary) primary = event;
    };
    const start = (event: TouchEvent) => {
      if (event.touches.length !== 2 || !primary || !event.cancelable) return;
      for (const touch of Array.from(event.touches)) {
        if (!(touch.target instanceof view.Node) || !scroll.contains(touch.target)) return;
      }
      primary.target?.dispatchEvent(new view.PointerEvent("pointercancel", {
        pointerId: primary.pointerId, pointerType: "touch", bubbles: true, isPrimary: true,
      }));
      primary = null;
      last = twoFingerCenter(event);
      axis = null;
      event.preventDefault();
    };
    const move = (event: TouchEvent) => {
      if (!last || event.touches.length !== 2) return;
      event.preventDefault();
      const next = twoFingerCenter(event);
      const dx = next.x - last.x;
      const dy = next.y - last.y;
      axis ??= twoFingerAxis(dx, dy);
      if (!axis) return;
      last = next;
      if (axis === "y") last.y -= scrollWithFingers(scroll, dy);
      else setViewStart(panViewStartMs(viewStartRef.current, dx, pxPerSecondRef.current));
    };
    const end = () => { last = null; primary = null; };
    scroll.addEventListener("pointerdown", remember, true);
    scroll.addEventListener("touchstart", start, { capture: true, passive: false });
    scroll.addEventListener("touchmove", move, { capture: true, passive: false });
    scroll.addEventListener("touchend", end, true);
    scroll.addEventListener("touchcancel", end, true);
    view.addEventListener("blur", end);
    return () => {
      end();
      scroll.removeEventListener("pointerdown", remember, true);
      scroll.removeEventListener("touchstart", start, true);
      scroll.removeEventListener("touchmove", move, true);
      scroll.removeEventListener("touchend", end, true);
      scroll.removeEventListener("touchcancel", end, true);
      view.removeEventListener("blur", end);
    };
  }, [setViewStart, view]);

  const syncLabelScroll = (scrollEl: HTMLDivElement) => {
    const labelsEl = labelNamesRef.current;
    if (labelsEl) labelsEl.scrollTop = scrollEl.scrollTop;
  };

  // 在 3D 里选了物体：时间轴滚到第一个选中物体的那一行。
  // 选中的行已经有一行看得到（比如就是在时间轴里点的）就不滚
  const selectedObjectsKey = selectedObjectIds.join(",");
  useEffect(() => {
    if (curveMode) return;
    const scrollEl = scrollRef.current;
    const labelsEl = labelNamesRef.current;
    if (!scrollEl || !labelsEl || labelsEl.clientHeight <= 0) return;
    const indices = [...new Set(selectedObjectIds.flatMap((id) => rowIndexOf.get(id) ?? []))].sort((a, b) => a - b);
    if (indices.length === 0) return;
    const top = scrollEl.scrollTop;
    const bottom = top + labelsEl.clientHeight;
    const visible = indices.some(
      (index) => index * rowHeight >= top - 1 && (index + 1) * rowHeight <= bottom + 1,
    );
    if (visible) return;
    scrollEl.scrollTop = Math.max(0, (indices[0]! - 1) * rowHeight);
    syncLabelScroll(scrollEl);
  }, [selectedObjectsKey, curveMode]);

  const reportRow = reportLocation ? rowIndexOf.get(reportLocation.objectId) ?? -1 : -1;
  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    const labels = labelNamesRef.current;
    if (!reportLocation || reportRow < 0 || !scroll || !labels || labels.clientHeight <= 0) return;
    const top = reportRow * rowHeight;
    if (top < scroll.scrollTop || top + rowHeight > scroll.scrollTop + labels.clientHeight) {
      scroll.scrollTop = Math.max(0, top - rowHeight);
      labels.scrollTop = scroll.scrollTop;
    }
  }, [reportLocation, reportRow, rowHeight, curveMode]);

  const handleScroll = () => {
    const scrollEl = scrollRef.current;
    if (!scrollEl) return;
    syncLabelScroll(scrollEl);
  };

  // 滚轮和手指都可从模型名称列表翻行。滚轮只滚一次，并保留鼠标的逐行滚动步长。
  useEffect(() => {
    const labels = labelNamesRef.current;
    const scroll = scrollRef.current;
    if (!labels || !scroll) return;
    const wheel = (event: WheelEvent) => {
      if (event.shiftKey || event.deltaY === 0) return;
      event.preventDefault();
      scroll.scrollTop += event.deltaMode === 1 ? event.deltaY * WHEEL_LINE_PX : event.deltaY;
      syncLabelScroll(scroll);
    };
    labels.addEventListener("wheel", wheel, { passive: false });
    return () => labels.removeEventListener("wheel", wheel);
  }, [curveMode]);

  /** 中键拖动只左右平移时间（上下用滚轮） */
  const handleMiddlePanStart = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 1) return;
    event.preventDefault();
    event.stopPropagation();
    let lastX = event.clientX;
    const handleMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - lastX;
      lastX = moveEvent.clientX;
      if (dx !== 0) setViewStart(panViewStartMs(viewStartRef.current, dx, pxPerSecond));
    };
    followDragPointer(view, event.pointerId, handleMove);
  };

  const handleTracksPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const button = event.target instanceof view.Element ? event.target.closest("button") : null;
    // 只读引用和区间由自己的 click 选中。空白处直接定位或拖动游标，不启动框选。
    if (readOnlyRefs) {
      if (button) return;
      onCursorChange(snapCursor(clientToMs(event.clientX)));
      handlePlayheadDrag(event);
      return;
    }
    // 运动区间上按住 Shift 拖也是框选（直接拖是平移，由区间自己处理）；位姿、预设等块有自己的拖动
    if (button && !button.hasAttribute("data-marquee-start")) return;
    const startedOnBand = button !== null;
    const additive = isAdditiveClick(event);
    event.preventDefault();
    const start: MarqueeDrag = {
      startClientX: event.clientX,
      startClientY: event.clientY,
      currentClientX: event.clientX,
      currentClientY: event.clientY,
      boxing: false,
    };
    setMarquee(start);

    const handleMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - start.startClientX;
      const dy = moveEvent.clientY - start.startClientY;
      const boxing = Math.hypot(dx, dy) >= MARQUEE_THRESHOLD_PX;
      if (boxing) doublePress.cancel();
      setMarquee({
        startClientX: start.startClientX,
        startClientY: start.startClientY,
        currentClientX: moveEvent.clientX,
        currentClientY: moveEvent.clientY,
        boxing,
      });
    };

    const handleUp = (upEvent: PointerEvent) => {
      const dx = upEvent.clientX - start.startClientX;
      const dy = upEvent.clientY - start.startClientY;
      const boxing = Math.hypot(dx, dy) >= MARQUEE_THRESHOLD_PX;
      setMarquee(null);
      if (!boxing) {
        // 在运动区间上单击：交给它自己的 click 选中该区间
        if (startedOnBand) return;
        onCursorChange(snapCursor(clientToMs(upEvent.clientX), false));
        onSelectionChange(null);
        return;
      }
      if (startedOnBand) suppressNextClick(view);
      const hits = collectMarqueeBlockIds(
        sequence,
        rowIndexOf,
        {
          startMs: clientToMs(start.startClientX),
          endMs: clientToMs(upEvent.clientX),
          startRow: clientToRow(start.startClientY),
          endRow: clientToRow(upEvent.clientY),
        },
        pxPerSecond,
      );
      onSelectionChange(marqueeBlockIds(hits, additive), "add");
    };

    followDragPointer(view, event.pointerId, handleMove, handleUp, () => setMarquee(null));
  };

  /**
   * 拖选区外框右边：选区起点不动，按新的总时长整体缩放（吸附到其它行的块、游标）。
   * 视图贴边自己滚；每次都相对拖动开始的选区算
   */
  const handleScaleHandlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !onScaleSelection || !scaleFrame) return;
    event.preventDefault();
    event.stopPropagation();
    const blockIds = selectionBlockIds(selection);
    const { startMs, endMs } = scaleFrame;
    const startX = event.clientX;
    let lastClientX = startX;
    let moved = false;
    const handleMove = (moveEvent: Pick<PointerEvent, "clientX">) => {
      lastClientX = moveEvent.clientX;
      const dx = moveEvent.clientX - startX;
      if (!moved && Math.abs(dx) < dragThresholdOf(event)) return;
      if (!moved) setScaleDrag({ originDurationMs: endMs - startMs });
      moved = true;
      const proposedEndMs = endMs + pxToMs(dx, pxPerSecond) + edgeScroll.shiftMs();
      const snappedEndMs = applySnap(
        Math.max(startMs + TIME_STEP_MS, proposedEndMs),
        blockSnapTargets(new Set(blockIds)),
      );
      onScaleSelection(blockIds, Math.max(TIME_STEP_MS, snapTimeMs(snappedEndMs - startMs)));
    };
    const handleUp = () => {
      edgeScroll.end();
      setScaleDrag(null);
      setSnapIndicatorMs(null);
      if (moved) onScaleSelectionEnd?.();
    };
    followDragPointer(view, event.pointerId, handleMove, handleUp, handleUp);
    const edgeScroll = beginEdgeScroll(event.pointerId, () => handleMove({ clientX: lastClientX }));
  };

  /** 一段时间（动态预设、运动区间）整体拖动：起止两端谁近吸谁 */
  const snapSpan = (proposedStartMs: number, durationMs: number, targets: readonly number[]) => {
    if (!snapEnabled || altHeldRef.current) {
      setSnapIndicatorMs(null);
      return proposedStartMs;
    }
    const result = snapSpanStart(proposedStartMs, durationMs, targets, pxPerSecond);
    setSnapIndicatorMs(result.snappedTo);
    return result.ms;
  };

  /** 拖没选中的块时，先选中它（拖完不再补 click） */
  const selectForDrag = (blockId: string) => {
    if (dragSelectedRef.current) return;
    dragSelectedRef.current = true;
    if (!selectionBlockIds(selection).includes(blockId)) {
      onSelectionChange({ kind: "block", blockId }, "replace");
    }
  };

  const handleTimedBlockMove = (
    blockId: string,
    proposedMs: number,
    singleMove: (blockId: string, atMs: number) => void,
  ) => {
    const ids = selectionBlockIds(selection);
    const groupDrag = onBlocksShift !== undefined && ids.length > 1 && ids.includes(blockId);
    if (!groupDrag) selectForDrag(blockId);
    const targets = blockSnapTargets(new Set(groupDrag ? ids : [blockId]));
    const current = sequence.blocks.find((block) => block.id === blockId);
    // 一段时间的块（动态预设、引用）起止两端谁近吸谁
    const span = current ? blockSpanMs(current) : null;
    const atMs =
      span && span.endMs > span.startMs
        ? snapSpan(proposedMs, span.endMs - span.startMs, targets)
        : applySnap(proposedMs, targets);
    if (groupDrag) {
      const origin = groupDragOriginRef.current ?? sequence;
      if (!groupDragOriginRef.current) groupDragOriginRef.current = sequence;
      const originBlock = origin.blocks.find((block) => block.id === blockId);
      if (originBlock === undefined) return;
      onBlocksShift(ids, atMs - blockOriginMs(originBlock));
      return;
    }
    singleMove(blockId, atMs);
  };

  const handleDynamicPresetResize = (
    blockId: string,
    startMs: number,
    endMs: number,
    edge?: "start" | "end",
  ) => {
    selectForDrag(blockId);
    if (edge === undefined) {
      onDynamicPresetResize(blockId, startMs, endMs);
      return;
    }
    const targets = blockSnapTargets(new Set([blockId]));
    if (edge === "start") onDynamicPresetResize(blockId, applySnap(startMs, targets), endMs);
    else onDynamicPresetResize(blockId, startMs, applySnap(endMs, targets));
  };

  /**
   * 拖运动区间等于拖它两端的块：区间已选中时整组选中的块一起走，
   * 没选中时先改成只选中它两端。
   */
  const handleSegmentMove = (segment: ResolvedMotionSegment, proposedStartMs: number) => {
    if (!onBlocksShift) return;
    let drag = segmentDragRef.current;
    if (drag === null) {
      const endpoints = segmentEndpointBlockIds(resolved, segment);
      if (endpoints.length === 0) return;
      const ids = selectionBlockIds(selection);
      const selected = selectedSegmentKeys.has(segment.key);
      if (!selected) onSelectionChange(segmentSelection(resolved, segment), "replace");
      drag = { blockIds: selected ? ids : endpoints, originStartMs: segment.startMs };
      segmentDragRef.current = drag;
    }
    const startMs = snapSpan(
      proposedStartMs,
      segment.durationMs,
      blockSnapTargets(new Set(drag.blockIds)),
    );
    onBlocksShift(drag.blockIds, startMs - drag.originStartMs);
  };

  /** 点标记：选中它并把指针移过去；Ctrl/⌘ 单击加选或减选 */
  const handleMarkerSelect = (marker: TimelineMarker, additive: boolean) => {
    if (additive) {
      onSelectionChange(toggleMarkerSelection(selection, marker.id));
      return;
    }
    onSelectionChange({ kind: "markers", markerIds: [marker.id] });
    onCursorChange(marker.atMs);
  };

  /** 拖标记：标记已选中时选中的一起走，没选中时先只选中它 */
  const handleMarkerMove = (marker: TimelineMarker, proposedMs: number) => {
    if (!onMarkersShift) return;
    let drag = markerDragRef.current;
    if (drag === null) {
      const selected = selectionMarkerIds(selection);
      const grouped = selected.includes(marker.id);
      if (!grouped) onSelectionChange({ kind: "markers", markerIds: [marker.id] });
      drag = { markerIds: grouped ? selected : [marker.id], originAtMs: marker.atMs };
      markerDragRef.current = drag;
    }
    const targets = snapTargetTimes({
      sequence,
      totalMs: occupiedEndMs,
      cursorMs,
      excludeMarkerIds: new Set(drag.markerIds),
    });
    onMarkersShift(drag.markerIds, applySnap(proposedMs, targets) - drag.originAtMs);
  };

  const handleMarkerMoveEnd = () => {
    markerDragRef.current = null;
    setSnapIndicatorMs(null);
    onMarkersShiftEnd?.();
  };

  const handleBlockMoveEnd = () => {
    groupDragOriginRef.current = null;
    dragSelectedRef.current = false;
    segmentDragRef.current = null;
    momentDragRef.current = null;
    setSnapIndicatorMs(null);
    onBlocksShiftEnd?.();
  };

  /**
   * 曲线上拖关键帧的值：关键帧所在位姿已选中时，选中的位姿这根轴一起加同样的增量；
   * 没选中时先只选中它。只改值，不改时间。
   */
  const handleCurveKeyDrag = (curve: AxisCurve, key: CurveKey, value: number) => {
    if (!onPoseAxisDrag || key.blockId === null) return;
    let drag = curveDragRef.current;
    if (drag === null) {
      const ids = selectionBlockIds(selection);
      const grouped = ids.length > 1 && ids.includes(key.blockId);
      if (!ids.includes(key.blockId)) onSelectionChange({ kind: "block", blockId: key.blockId });
      drag = { blockIds: grouped ? ids : [key.blockId], originValue: key.value };
      curveDragRef.current = drag;
      setFrozenCurveScales(curveScales);
    }
    onPoseAxisDrag(drag.blockIds, curve.axis, value - drag.originValue);
  };

  const handleCurveKeyDragEnd = () => {
    if (curveDragRef.current === null) return;
    curveDragRef.current = null;
    setFrozenCurveScales(null);
    onPoseAxisDragEnd?.();
  };

  const handleCurveBackgroundClick = (clientX: number) => {
    onCursorChange(snapCursor(clientToMs(clientX), false));
    onSelectionChange(null);
  };

  /** 点在两个关键帧之间的曲线上：选中这一刻所在的运动区间（预设内部的选中预设） */
  const handleCurveSelect = (curve: AxisCurve, atMs: number, additive: boolean) => {
    const segment = resolved.segments.find(
      (item) => item.objectId === curve.objectId && atMs >= item.startMs && atMs < item.endMs,
    );
    if (!segment) {
      onCursorChange(snapCursor(atMs, false));
      onSelectionChange(null);
      return;
    }
    if (segment.configurable) {
      handleSegmentSelect(segment, additive, false);
      return;
    }
    if (segment.ownerPresetBlockId) handleBlockSelect(segment.ownerPresetBlockId, additive, false);
  };

  const marqueeStyle = (() => {
    if (!marquee?.boxing || !tracksRef.current) return null;
    const rect = tracksRef.current.getBoundingClientRect();
    const left = Math.min(marquee.startClientX, marquee.currentClientX) - rect.left;
    const top = Math.min(marquee.startClientY, marquee.currentClientY) - rect.top;
    const width = Math.abs(marquee.currentClientX - marquee.startClientX);
    const height = Math.abs(marquee.currentClientY - marquee.startClientY);
    return { left, top, width, height };
  })();

  const playheadLeft = TIMELINE_PAD_LEFT + viewPxFromMs(cursorMs, viewStartMs, pxPerSecond);
  const reportedSegment = reportLocation && rowByObjectId.get(reportLocation.objectId)?.segments.find(item => item.key === reportLocation.sourceId);
  const reportedBlock = reportLocation && sequence.blocks.find(item => item.id === reportLocation.sourceId);
  const sourceStart = reportedBlock?.kind === "dynamic-preset" ? reportedBlock.startMs :
    reportedBlock?.atMs ?? reportedSegment?.startMs ?? cursorMs;
  const sourceEnd = reportedBlock?.kind === "dynamic-preset" ? reportedBlock.endMs :
    reportedBlock?.kind === "sequence-ref" ? sourceStart + reportedBlock.durationMs : reportedSegment?.endMs ?? sourceStart;

  return (
    <div
      className="flex min-h-0 flex-1 overflow-hidden bg-card"
      data-testid="timeline-viewport"
      ref={viewportRef}
      onPointerDownCapture={(event) => {
        if (event.pointerType === "touch" && !event.isPrimary) event.stopPropagation();
      }}
    >
      <div
        data-testid="timeline-labels"
        className="flex shrink-0 flex-col overflow-hidden bg-muted"
        style={{ width: TRACK_LABEL_WIDTH }}
      >
        <TimelineRulerReadout
          cursorMs={cursorMs}
          occupiedEndMs={singleFrame ? undefined : occupiedEndMs}
          whole={
            onPick && !readOnlyRefs && !curveMode
              ? {
                  selected:
                    activeMoments.length > 1 && wholeRun.blockIds.length > 1 &&
                    wholeRun.blockIds.every((id) => selectedIds.has(id)),
                  onSelect: pickWholeRun,
                }
              : undefined
          }
        />
        {curveMode ? (
          <div className="flex min-h-0 flex-1 overflow-hidden bg-card">
            <CurveObjectList
              rows={rows}
              curves={curves}
              graph={curveGraph}
              visibleObjectIds={visibleCurveIds}
              selectedObjectIds={selectedObjectIds}
              emphasizedObjectIds={emphasizedObjectIds}
              cursorMs={cursorMs}
              objectsById={objectsById}
              onObjectClick={onObjectClick}
            />
            <CurveScaleGutter
              layout={curveLayout}
              range={curveRange}
              graph={curveGraph}
              curves={curves}
              objectsById={objectsById}
              axis={curveAxis}
            />
          </div>
        ) : (
          <div
            ref={labelNamesRef}
            className="min-h-0 flex-1 touch-pan-y overflow-y-auto bg-card [scrollbar-width:none]"
            onScroll={(event) => {
              const scroll = scrollRef.current;
              if (scroll && scroll.scrollTop !== event.currentTarget.scrollTop) scroll.scrollTop = event.currentTarget.scrollTop;
            }}
          >
            {displayRows.map((row) => {
              if (row.kind === "group") {
                const { group, expanded, saved } = row;
                const count = group.objectIds.filter((id) => selectedObjectIds.includes(id)).length;
                const partial = count > 0 && count < group.objectIds.length;
                const Chevron = expanded ? ChevronDown : ChevronRight;
                return (
                  <div
                    key={`group-${group.key}`}
                    data-group-label={group.name}
                    className={cn(
                      "flex h-9 w-full shrink-0 items-center border-l-2 text-body-sm any-pointer-coarse:h-10",
                      count > 0
                        ? "border-l-primary bg-accent text-primary"
                        : "border-l-transparent bg-card text-foreground/80 hover:bg-muted/40",
                    )}
                  >
                    {saved ? (
                      <span className="w-9 shrink-0" aria-hidden />
                    ) : (
                      <button
                        type="button"
                        aria-label={`${expanded ? "收起" : "展开"} ${group.name}`}
                        aria-expanded={expanded}
                        onClick={() =>
                          setToggledGroups((current) => {
                            const next = new Set(current);
                            if (!next.delete(group.key)) next.add(group.key);
                            return next;
                          })
                        }
                        className="flex h-full w-6 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground any-pointer-coarse:w-9"
                      >
                        <Chevron className="size-3.5" aria-hidden />
                      </button>
                    )}
                    <button
                      type="button"
                      aria-pressed={count > 0}
                      title={group.name}
                      onClick={(event) => pickGroup(group, event)}
                      className="flex h-full min-w-0 flex-1 items-center gap-2 pr-3 text-left"
                    >
                      <ObjectColorBar color={group.color} />
                      <span className="min-w-0 flex-1 truncate">{group.name}</span>
                      <span className="shrink-0 font-mono text-mono-sm tabular-nums">
                        {partial ? count : null}
                        <span className="text-muted-foreground">
                          {partial ? "/" : ""}{group.objectIds.length}
                        </span>
                      </span>
                    </button>
                  </div>
                );
              }
              const objectSelected = selectedObjectIds.includes(row.objectId);
              const name = rowByObjectId.get(row.objectId)?.objectName;
              return (
                <button
                  key={row.objectId}
                  type="button"
                  aria-pressed={objectSelected}
                  onClick={(event) => onObjectClick?.(row.objectId, event, rowObjectIds)}
                  className={cn(
                    "flex h-9 w-full shrink-0 items-center gap-2 border-l-2 px-3 text-left text-body-sm any-pointer-coarse:h-10",
                    row.nested && "pl-9",
                    objectSelected
                      ? "border-l-primary bg-accent text-primary"
                      : "border-l-transparent bg-card text-foreground/80 hover:bg-muted/40",
                  )}
                  title={name}
                >
                  <ObjectColorBar color={objectsById.get(row.objectId)?.color} />
                  <span className="truncate">{name}</span>
                </button>
              );
            })}
          </div>
        )}
        {markers.length > 0 ? (
          <div
            className="flex shrink-0 items-center border-t border-border/40 bg-muted px-3 text-[11px] text-muted-foreground"
            style={{ height: MARKER_LANE_HEIGHT_PX }}
          >
            标记
          </div>
        ) : null}
        <div
          className="shrink-0 bg-muted any-pointer-coarse:min-h-4"
          style={{ height: TIMELINE_H_SCROLL_HEIGHT_PX }}
          aria-hidden
        />
      </div>

      <TimelineEdgeScrollContext.Provider value={beginEdgeScroll}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div
          ref={scrollRef}
          data-testid="timeline-scroll"
          className="custom-scrollbar flex min-h-0 min-w-0 flex-1 touch-pan-y flex-col overflow-x-clip overflow-y-auto"
          onScroll={handleScroll}
          onPointerDownCapture={handleScrollPointerDownCapture}
          onPointerDown={handleMiddlePanStart}
        >
          <div
            className="relative flex flex-1 flex-col overflow-x-clip"
            data-testid="timeline-canvas"
            style={{ width: canvasWidth }}
          >
            <div className="pointer-events-none sticky top-0 z-30 h-0" aria-hidden>
              <div
                data-testid="timeline-playhead-head"
                className="absolute top-0 flex h-8 -translate-x-1/2 flex-col items-center any-pointer-coarse:h-10"
                style={{ left: playheadLeft }}
              >
                {/* 只占标尺上半截，下面的整列菱形照常能点 */}
                <svg
                  viewBox="0 0 18 20"
                  onPointerDown={handlePlayheadHeadDown}
                  className="pointer-events-auto h-5 w-[18px] shrink-0 cursor-ew-resize touch-none text-primary drop-shadow-[0_1px_2px_rgba(0,0,0,0.7)] hover:text-foreground any-pointer-coarse:h-7 any-pointer-coarse:w-[26px]"
                >
                  <path d="M2 1h14a1 1 0 0 1 1 1v9l-8 8-8-8V2a1 1 0 0 1 1-1Z" fill="currentColor" stroke="var(--background)" />
                  <path d="M6.5 4.5v6M9 4.5v6M11.5 4.5v6" stroke="var(--background)" strokeWidth="1.25" strokeLinecap="round" />
                </svg>
                <div className="w-0.5 min-h-0 flex-1 bg-primary" />
              </div>
            </div>

            {reportLocation && <div className="pointer-events-none sticky top-0 z-30 h-0">
              <span role="status" className="absolute top-0 whitespace-nowrap rounded bg-primary px-1.5 text-xs text-primary-foreground"
                style={{ left: Math.max(0, Math.min(playheadLeft + 5, canvasWidth - 155)) }}>
                {reportLocation.metricLabel} · {Number((cursorMs / 1000).toFixed(6))} s
              </span>
            </div>}
            <TimelineRuler
              occupiedEndMs={occupiedEndMs}
              viewStartMs={viewStartMs}
              viewEndMs={viewEndMs}
              cursorMs={cursorMs}
              contentWidth={contentWidth}
              pxPerSecond={pxPerSecond}
              onCursorChange={onCursorChange}
              onScrub={(ms) => onCursorChange(snapCursor(ms))}
              onScrubStart={handleRulerPointerDown}
              moments={moments}
              selectedIds={selectedIds}
              onMomentPick={pickRulerMoment}
              onMomentMove={
                onBlocksShift
                  ? (moment, deltaMs) => handleMomentMove(moment, deltaMs, () => pickRulerMoment(moment, false))
                  : undefined
              }
              onMomentMoveEnd={handleBlockMoveEnd}
              rangeMs={rangeSelectMs}
              containerRef={rulerRef}
            />

            {curveMode ? (
              // 压在游标拖动区上面：关键帧先被点中，游标附近的空白由曲线交回来拖游标
              <div
                ref={curvesRef}
                data-testid="timeline-curves"
                className="relative z-10 min-h-0 flex-1 touch-none overflow-hidden"
                style={{ width: canvasWidth }}
              >
                <TimelineCurves
                  curves={curves}
                  graph={curveGraph}
                  range={curveRange}
                  layout={curveLayout}
                  canvasWidth={canvasWidth}
                  viewStartMs={viewStartMs}
                  viewEndMs={viewEndMs}
                  pxPerSecond={pxPerSecond}
                  occupiedEndMs={occupiedEndMs}
                  cursorMs={cursorMs}
                  gridTimesMs={majorTicks.map((tick) => tick.ms)}
                  markers={markers}
                  selectedMarkerIds={selectedMarkerIds}
                  selectedBlockIds={selectionBlockIds(selection)}
                  objectsById={objectsById}
                  objectName={(objectId) => objectNameById.get(objectId) ?? `模型 ${objectId}`}
                  emphasizedObjectIds={emphasizedObjectIds}
                  snapEnabled={snapEnabled}
                  onBlockSelect={(blockId, additive) => handleBlockSelect(blockId, additive, false)}
                  onCurveSelect={handleCurveSelect}
                  onBackgroundClick={handleCurveBackgroundClick}
                  onPlayheadPress={handlePlayheadDrag}
                  onMarquee={(blockIds, additive) => onSelectionChange(marqueeBlockIds(blockIds, additive))}
                  onKeyDrag={onPoseAxisDrag ? handleCurveKeyDrag : undefined}
                  onKeyDragEnd={handleCurveKeyDragEnd}
                />
              </div>
            ) : (
              <div
                ref={tracksRef}
                data-testid="timeline-tracks"
                className={cn(
                  "relative min-h-0 flex-1",
                  // 手指上下滑翻行、左右拖才挪时刻；按着选择键时整片用来框选
                  !readOnlyRefs && (marqueeKeyDown || panelSelectHeld)
                    ? "touch-none [&_button]:touch-none"
                    : "touch-pan-y [&_button]:touch-pan-y",
                )}
                style={{ width: canvasWidth }}
                onPointerDown={handleTracksPointerDown}
                onDragOver={(event) => {
                  if (!onDropSequence || !isSequenceRefDrag(event.dataTransfer)) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "copy";
                  setDropAtMs(snapCursor(clientToMs(event.clientX), false));
                }}
                onDragLeave={(event) => {
                  if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                  setDropAtMs(null);
                }}
                onDrop={(event) => {
                  setDropAtMs(null);
                  if (!onDropSequence) return;
                  const sequenceId = readSequenceRefDrag(event.dataTransfer);
                  if (sequenceId === null) return;
                  event.preventDefault();
                  onDropSequence(sequenceId, snapCursor(clientToMs(event.clientX), false));
                }}
              >
                <div className="pointer-events-none absolute inset-0 z-0 w-full" aria-hidden>
                  {used ? (
                    <div
                      className="absolute inset-y-0 bg-input-background"
                      style={{ left: used.leftPx, width: used.widthPx }}
                    />
                  ) : null}
                  <div
                    className="absolute inset-y-0 bg-background"
                    style={{ left: used ? used.leftPx + used.widthPx : 0, right: 0 }}
                  />
                  {/* 选中物体的整行（左边名字另有竖线和底色） */}
                  {displayRows.map((row, index) =>
                    (row.kind === "group" ? row.group.objectIds : [row.objectId]).some((id) =>
                      selectedObjectIds.includes(id),
                    ) ? (
                      <div
                        key={row.kind === "group" ? row.group.key : row.objectId}
                        data-testid="timeline-row-selected"
                        className="absolute inset-x-0 bg-primary/10"
                        style={{ top: index * rowHeight, height: rowHeight }}
                      />
                    ) : null,
                  )}
                  {/* 选着的是哪一下 */}
                  {activeMoments.length <= SHOWN_MOMENT_LIMIT
                    ? activeMoments.map((moment) => (
                        <div
                          key={moment.blocks[0]!.id}
                          className="absolute inset-y-0 bg-primary/10"
                          style={{
                            left: TIMELINE_PAD_LEFT + viewPxFromMs(moment.startMs, viewStartMs, pxPerSecond) - 12,
                            width: msToPx(moment.endMs - moment.startMs, pxPerSecond) + 24,
                          }}
                        />
                      ))
                    : null}
                  {majorTicks.map((tick) => (
                    <div
                      key={tick.ms}
                      data-testid="timeline-grid-line"
                      data-tick-ms={String(tick.ms)}
                      className="absolute top-0 h-full w-px -translate-x-1/2 bg-border/40"
                      style={{ left: TIMELINE_PAD_LEFT + viewPxFromMs(tick.ms, viewStartMs, pxPerSecond) }}
                    />
                  ))}
                  {markers.map((marker) => (
                    <div
                      key={marker.id}
                      data-testid="timeline-marker-line"
                      className={cn(
                        "absolute top-0 h-full w-0 border-l border-dashed",
                        selectedMarkerIds.includes(marker.id)
                          ? "border-primary/70"
                          : "border-foreground/20",
                      )}
                      style={{ left: TIMELINE_PAD_LEFT + viewPxFromMs(marker.atMs, viewStartMs, pxPerSecond) }}
                    />
                  ))}
                </div>

                {underlayCurve ? (
                  <TrackCurveUnderlay
                    curve={underlayCurve}
                    color={objectLineColor(objectsById.get(underlayCurve.objectId)?.color)}
                    graph={curveGraph}
                    canvasWidth={canvasWidth}
                    viewStartMs={viewStartMs}
                    viewEndMs={viewEndMs}
                    pxPerSecond={pxPerSecond}
                  />
                ) : null}

                <div className="relative" style={{ marginLeft: TIMELINE_PAD_LEFT, width: contentWidth }}>
                  {reportLocation && reportRow >= 0 && <div aria-hidden
                    className="pointer-events-none absolute z-20 rounded border-2 border-primary"
                    style={{ top: reportRow * rowHeight + 1, height: rowHeight - 2,
                      left: viewPxFromMs(sourceStart, viewStartMs, pxPerSecond),
                      width: Math.max(5, (sourceEnd - sourceStart) * pxPerSecond / 1000) }} />}
                  {displayRows.map((item) => {
                    if (item.kind === "group") {
                      const { group } = item;
                      return (
                        <GroupTrack
                          key={`group-${group.key}`}
                          group={group}
                          sequence={sequence}
                          resolved={resolved}
                          blockIdByRef={blockIdByRef}
                          singleFrame={singleFrame}
                          moments={groupMoments.get(group.key) ?? []}
                          selectedIds={selectedIds}
                          selectedObjectIds={selectedObjectIds}
                          selectedSegmentKeys={selectedSegmentKeys}
                          invalidTargets={invalidTargets}
                          sequenceNameOf={sequenceNames ? (id) => sequenceNames.get(id) : undefined}
                          viewStartMs={viewStartMs}
                          pxPerSecond={pxPerSecond}
                          contentWidth={contentWidth}
                          onPickMoment={(moment, additive) => pickGroupMoment(group, moment, additive)}
                          onPickSegments={(segments, additive) => pickGroupSegments(group, segments, additive)}
                          onPickBlocks={(blockIds, additive) => pickGroupBlocks(group, blockIds, additive)}
                          onPickInner={(ref, moment) => pickRefMoment(group, ref, moment)}
                          onOpenSequence={onOpenSequence}
                          onMomentMove={
                            onBlocksShift
                              ? (moment, deltaMs) =>
                                  handleMomentMove(moment, deltaMs, () => pickGroupMoment(group, moment, false))
                              : undefined
                          }
                          onMomentStretch={onBlocksStretch ? handleMomentStretch : undefined}
                          onMomentDragEnd={handleBlockMoveEnd}
                          onPresetMove={(blockId, atMs) => handleTimedBlockMove(blockId, atMs, onPresetMove)}
                          onPresetResize={handleDynamicPresetResize}
                          onPresetMoveEnd={handleBlockMoveEnd}
                        />
                      );
                    }
                    const row = rowByObjectId.get(item.objectId);
                    if (!row) return null;
                    return (
                      <TimelineTrack
                        key={row.objectId}
                        objectId={row.objectId}
                        objectName={row.objectName}
                        objectColor={objectsById.get(row.objectId)?.color}
                        rotary={objectsById.get(row.objectId)?.rotary}
                        poses={row.poses}
                        commands={row.commands}
                        staticPresets={row.staticPresets}
                        dynamicPresets={row.dynamicPresets}
                        sequenceRefs={row.sequenceRefs}
                        sequenceNameOf={sequenceNames ? (id) => sequenceNames.get(id) : undefined}
                        readOnlyRefs={readOnlyRefs}
                        onOpenSequence={onOpenSequence}
                        resolvedInitialPose={row.resolvedInitialPose}
                        generatedTicksByPreset={row.generatedTicksByPreset}
                        segments={row.segments}
                        singleFrame={singleFrame}
                        selection={selection}
                        selectedSegmentKeys={selectedSegmentKeys}
                        viewStartMs={viewStartMs}
                        contentWidth={contentWidth}
                        pxPerSecond={pxPerSecond}
                        onBlockSelect={handleBlockSelect}
                        onSegmentSelect={handleSegmentSelect}
                        onSegmentMove={onBlocksShift ? handleSegmentMove : undefined}
                        onPoseMove={(blockId, atMs) => handleTimedBlockMove(blockId, atMs, onPoseMove)}
                        onPresetMove={(blockId, atMs) => handleTimedBlockMove(blockId, atMs, onPresetMove)}
                        onDynamicPresetResize={handleDynamicPresetResize}
                        onBlockMoveEnd={handleBlockMoveEnd}
                        onPoseColumnSelect={handleColumnSelect}
                        invalidTargets={invalidTargets}
                      />
                    );
                  })}
                </div>

                {scaleFrame ? (
                  <div
                    data-testid="timeline-scale-frame"
                    className="pointer-events-none absolute z-20 rounded-sm border border-dashed border-primary/80"
                    style={{
                      left: TIMELINE_PAD_LEFT + viewPxFromMs(scaleFrame.startMs, viewStartMs, pxPerSecond),
                      width: msToPx(scaleFrame.endMs - scaleFrame.startMs, pxPerSecond),
                      top: scaleFrame.firstRow * rowHeight + 2,
                      height: (scaleFrame.lastRow - scaleFrame.firstRow + 1) * rowHeight - 4,
                    }}
                  >
                    <div
                      role="slider"
                      aria-label="整体缩放选中的区间"
                      aria-valuemin={TIME_STEP_MS}
                      aria-valuenow={scaleFrame.endMs - scaleFrame.startMs}
                      title="拖动整体缩放：起点不动，选中的区间按比例伸缩，后面的块跟着挪（右键「整体缩放…」可填时长）"
                      onPointerDown={handleScaleHandlePointerDown}
                      className="pointer-events-auto absolute -right-1.5 top-0 z-30 flex h-full w-3 touch-none cursor-ew-resize any-pointer-coarse:w-5 items-center justify-center"
                    >
                      <span className="h-full max-h-6 w-1 rounded-full bg-primary" aria-hidden />
                    </div>
                    {scaleDrag ? (
                      <span
                        data-testid="timeline-scale-readout"
                        className="absolute -top-5 right-0 whitespace-nowrap rounded-sm bg-card px-1.5 py-0.5 font-mono text-mono-sm tabular-nums text-foreground"
                      >
                        {formatTime(scaleDrag.originDurationMs)} s → {formatTime(scaleFrame.endMs - scaleFrame.startMs)} s ×
                        {((scaleFrame.endMs - scaleFrame.startMs) / scaleDrag.originDurationMs).toFixed(2)}
                      </span>
                    ) : null}
                  </div>
                ) : null}

                {marqueeStyle ? (
                  <div
                    className="pointer-events-none absolute z-40 border border-primary bg-primary/20"
                    style={marqueeStyle}
                    aria-hidden
                  />
                ) : null}
              </div>
            )}

            {markers.length > 0 ? (
              <TimelineMarkerLane
                markers={markers}
                selectedMarkerIds={selectedMarkerIds}
                cursorMs={cursorMs}
                viewStartMs={viewStartMs}
                pxPerSecond={pxPerSecond}
                contentWidth={contentWidth}
                onSelect={handleMarkerSelect}
                onMove={handleMarkerMove}
                onMoveEnd={handleMarkerMoveEnd}
                onRename={(marker) => onMarkerRename?.(marker)}
              />
            ) : null}

            {dropAtMs !== null ? (
              <div
                data-testid="timeline-drop-line"
                className="pointer-events-none absolute top-0 bottom-0 z-20 w-0.5 -translate-x-1/2 bg-primary/70"
                style={{ left: TIMELINE_PAD_LEFT + viewPxFromMs(dropAtMs, viewStartMs, pxPerSecond) }}
                aria-hidden
              />
            ) : null}

            {snapIndicatorMs !== null ? (
              <div
                data-testid="timeline-snap-line"
                data-snap-ms={String(snapIndicatorMs)}
                className="pointer-events-none absolute top-0 bottom-0 z-20 w-0 -translate-x-1/2 border-l border-dashed border-warning"
                style={{ left: TIMELINE_PAD_LEFT + viewPxFromMs(snapIndicatorMs, viewStartMs, pxPerSecond) }}
                aria-hidden
              />
            ) : null}

            <div
              data-testid="timeline-playhead-line"
              className="pointer-events-none absolute top-0 bottom-0 z-20 w-0.5 -translate-x-1/2 bg-primary"
              style={{ left: playheadLeft }}
              aria-hidden
            />

            {/* 拖动区压在运动区间上、位姿 / 预设 / 指令下面（z-10 起）：游标停在位姿上时先点中位姿 */}
            <div
              role="slider"
              aria-label="播放游标"
              aria-valuemin={0}
              aria-valuemax={Math.max(viewEndMs, cursorMs)}
              aria-valuenow={cursorMs}
              tabIndex={0}
              data-playhead-grab=""
              onPointerDown={handlePlayheadDrag}
              className="absolute top-0 bottom-0 z-[5] -translate-x-1/2 touch-none cursor-ew-resize"
              style={{ left: playheadLeft, width: PLAYHEAD_GRAB_HALF_PX * 2 }}
            />
          </div>
        </div>

        <TimelineHScroll
          viewStartMs={viewStartMs}
          viewportMs={viewportMs}
          totEndMs={tot}
          onViewStartChange={setViewStart}
        />
      </div>
      </TimelineEdgeScrollContext.Provider>
    </div>
  );
};
