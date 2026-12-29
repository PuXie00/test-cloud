import { useDisplayDocument } from "@/app/display/display-document";
import { usePanelEditorCommand } from "@/app/panel/panel-editor-commands";
import { targetWindow } from "@/app/display/target-window";
import { usePermissions } from "@/app/auth/permissions";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { MousePointerClick } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/app/components/ui/utils";
import type { ActionSequenceConfig, TimelineMarker } from "@/app/project/action-sequence/types";
import {
  resolveActionSequence,
  type ResolvedActionSequence,
} from "@/app/project/action-sequence/resolve-sequence";
import { sequencePathIsClosed, SEQUENCE_LOOP_DISABLED_HINT } from "@/app/project/action-sequence/sequence-loop";
import { departsSeparately, isSingleFrame } from "@/app/project/action-sequence/single-frame-shape";
import { invalidTimelineTargets } from "@/app/project/action-sequence/validate-sequence";
import { useActionBuilder } from "../use-action-builder";
import { transitionEditPermission } from "../channel-transition-draft";
import { channelTransitionTimeline, transitionMarkerId } from "../channel-transition-timeline";
import { TransitionFooter } from "./transition-footer";
import { idsInRange, resolveSelectionMode } from "../../../hooks/selection-range";
import { useSelection } from "../../../hooks/use-selection";
import { useRunningActionIds } from "../../../hooks/action-run";
import { useReferencePreview, useSingleFrameEstimate } from "../../../hooks/use-single-frame-estimate";
import { programKeyEvents } from "../../program-panel/program-key-events";
import { runningSequenceMessage } from "@/app/project/running-sequence-lock";
import {
  ClipboardContextMenu,
  clipboardShortcutOf,
  type ContextMenuAction,
} from "../action-clipboard-menu";
import {
  followedObjectIds,
  isBlockSelected,
  segmentSelection,
  selectionFromBlockIds,
  selectionBlockIds,
  selectionMarkerIds,
  type ObjectFollow,
  type SequenceSelection,
  selectedPosesTimeMs,
  selectedSegmentsOf,
} from "../sequence-selection";
import { VIRTUAL_AXIS_IDS, secondsToMs } from "../timeline/timeline-data";
import { blockObjectIds } from "../timeline/timeline-snap";
import { uniformDurationWrites } from "../right-panel/segment-retime";
import { blocksSpanMs } from "../sequence-ops";
import { blockStartMs } from "../batch-ops";
import { followersFor, previousEdited, usePoseEdit, usePoseEditStore } from "../pose-edit-store";
import { usePosePick } from "../use-pose-pick";
import { useProjectSetup } from "../use-project-setup";
import {
  availableCurveAxes,
  curveRowObjectIds,
  visibleCurveObjectIds,
} from "../timeline/curve-data";
import {
  keyframeTimesMs,
  nextKeyframeMs,
  previousKeyframeMs,
} from "../timeline/timeline-keyframes";
import { momentBeside, poseMoments, reviewSpan, type PoseMoment } from "../timeline/pose-moments";
import { TimelineEditor } from "../timeline/timeline-editor";
import type { NamedGroup } from "../timeline/track-groups";
import { useSegmentReview } from "../timeline/use-segment-review";
import { useTimingDrag } from "../timeline/use-timing-drag";
import { SequenceVideoExport } from "./sequence-video-export";
import { SequenceMotionReportDialog } from "./sequence-motion-report-dialog";
import type { ReportLocation } from "./sequence-motion-report";
import { TimelineToolbar } from "../timeline/timeline-toolbar";
import { MarkerRenameDialog } from "./marker-rename-dialog";
import { SecondsPromptDialog, type SecondsPrompt } from "./seconds-prompt-dialog";
import { ScalePromptDialog, type ScalePrompt } from "./scale-prompt-dialog";
import { SequenceDeleteDialog } from "./sequence-delete-dialog";
import { sortedMarkers } from "../marker-ops";
import { useSequenceVideoCapture } from "../timeline/use-sequence-video-capture";
import { useTimelinePlayback } from "../timeline/use-timeline-playback";

const isEditableTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof targetWindow(target).HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
};

/** 选中通道过渡时缩放到这一段，前后各露这么长的来源动作 */
const CHANNEL_CONTEXT_MS = 2000;

const NO_GROUPS: readonly NamedGroup[] = [];
const membersKey = (ids: readonly number[]): string => [...ids].sort((a, b) => a - b).join();

const unresolvedSequenceStub = (sequence: ActionSequenceConfig): ResolvedActionSequence => ({
  id: sequence.id,
  initialPoseByObject: new Map(),
  poses: [],
  posesByObject: new Map(),
  segments: [],
  commands: [],
  totalMs: 0,
});

const SequenceEditor = () => {
  const view = useDisplayDocument().defaultView ?? window;
  const {
    sequence,
    selection: authoredSelection,
    timelineObjects,
    cursorMs,
    cursorRevealRequestId,
    timelinePxPerSecond,
    handleSelectionChange,
    handleObjectsFollow,
    handleCursorChange,
    handlePlaybackCursorChange,
    liveMode,
    setLiveMode,
    handleTimelinePlayingChange,
    handleTimelineScrubbingChange,
    savedSequence,
    handleScaleTimelineBlocks,
    handleScaleTimelineBlocksEnd,
    handleInsertSpeedPoints,
    handleInsertSequenceRef,
    handleExplodeSequenceRefs,
    handleSequenceSelect,
    sequences,
    handleDragPoseAxis,
    handleDragPoseAxisEnd,
    timelineViewMode: viewMode,
    handleTimelineViewModeChange: setViewMode,
    curveAxis,
    handleCurveAxisChange: setCurveAxis,
    curveGraph,
    handleCurveGraphChange,
    curveUnderlay,
    handleCurveUnderlayChange,
    poseCursorFollow,
    handlePoseCursorFollowChange,
    handleCreatePose,
    posePreview,
    handleSaveShapeAtCursor,
    handleStaggerSegments,
    handleRetimeSegmentCurves,
    getTimelineObject,
    handleResizeDynamicPreset,
    handleBlockDelete,
    handleExplodePresets,
    handleAddMarker,
    handleShiftMarkers,
    handleShiftMarkersEnd,
    handleDeleteMarkers,
    handleBlockCopy,
    handleBlockPaste,
    canPasteBlock,
    selectedObjectIds,
    handleTimelinePxPerSecondChange,
    handleSave,
    transitionDraft,
    channelTransitionDraft: channel,
    handleSelectChannelTransition,
    draftSequenceIds,
    canUndoEdit,
    canRedoEdit,
    handleUndoEdit,
    handleRedoEdit,
    handleTrajectoryModeChange,
    handleLoopChange,
    sequenceIssues,
    inspectingCollision,
  } = useActionBuilder();
  // 这条序列的动作正在运行时删不了：按下时提示，不弹确认（保存由 handleSave 提示）
  const runningActionIds = useRunningActionIds();
  const { selectedId, multiSelectedIds, select, toggleMulti, replaceSelection } = useSelection();
  // 没有「编辑动作序列」：时间轴只读，能播放、跳转、看曲线，不能拖、删、加标记、粘贴
  const { can } = usePermissions();
  const canEdit = !channel && can("action.edit");
  const canEditInterval = channel ? can(transitionEditPermission(channel)) : canEdit;
  // 轨道展示整个通道。右侧属性和预览仍使用选中区间的局部时间与临时端点。
  const entries = channel?.entries;
  const intervals = channel?.intervals;
  const timeline = useMemo(() => entries && intervals ? channelTransitionTimeline(entries, intervals) : null,
    [entries, intervals]);
  const interval = channel?.intervals[channel.index];
  const selection = channel ? null : authoredSelection;
  const trackSelection = useMemo((): SequenceSelection => {
    if (!channel) return selection;
    // 零时长的过渡没有区间可选，选中它在标尺上的标记
    if (channel.intervals[channel.index]!.durationMs === 0) {
      return { kind: "markers", markerIds: [transitionMarkerId(channel.index)] };
    }
    const fromId = channel.entries[channel.index]!.entryId;
    const toId = channel.entries[channel.index + 1]!.entryId;
    return selectionFromBlockIds([fromId, toId], "segments",
      channel.objectId === undefined ? [] : [{ fromId, toId, objectId: channel.objectId }]);
  }, [channel, selection]);
  // 在时间轴上点选、拖游标换到别的过渡时不缩放，免得画面在指针下跳动；其它入口换过渡时缩放到它
  const pickedOnTimeline = useRef(false);

  // 左侧物体列表的点选与监控网格一致：单击选中、Ctrl/⌘ 切换、Shift 连选；经共享选中同步到 3D
  const handleObjectClick = (
    objectId: number,
    event: Pick<MouseEvent, "ctrlKey" | "metaKey" | "shiftKey">,
    rowObjectIds: readonly number[],
  ) => {
    const mode = resolveSelectionMode(event);
    if (channel && interval?.objects.some((item) => item.objectId === objectId)) {
      handleSelectChannelTransition(channel.index, objectId);
    }
    if (mode === "toggle") {
      toggleMulti(objectId);
      return;
    }
    if (mode === "range") {
      replaceSelection(idsInRange(rowObjectIds, multiSelectedIds.at(-1), objectId));
      return;
    }
    select(objectId);
  };
  // 轨道上点选块时物体选中跟着走（3D、左侧轨道、手动控制都对上），规则见 followedObjectIds
  const handleTimelineSelectionChange = (next: SequenceSelection, follow?: ObjectFollow) => {
    if (channel) {
      const row = next?.kind === "multi-block" ? next.referenceRows?.at(-1) : undefined;
      if (!row) return;
      const index = channel.entries.findIndex((entry) => entry.entryId === row.fromId);
      if (index < 0 || channel.entries[index + 1]?.entryId !== row.toId) return;
      if (index !== channel.index) pickedOnTimeline.current = true;
      handleSelectChannelTransition(index, row.objectId);
      handleObjectsFollow([row.objectId]);
      replaceSelection([row.objectId]);
      return;
    }
    handleSelectionChange(next);
    if (!follow || !sequence) return;
    const current =
      multiSelectedIds.length > 0 ? multiSelectedIds : selectedId != null ? [selectedId] : [];
    const objectIds = followedObjectIds(sequence, next, follow, current);
    if (objectIds === null) return;
    handleObjectsFollow(objectIds);
    replaceSelection(objectIds);
  };

  // 点一格、点时刻、点组名：模型、位姿、游标一起定
  const pickPoses = usePosePick();
  const namedGroups = useProjectSetup()?.scene?.groups ?? NO_GROUPS;
  const poseEdit = usePoseEditStore();
  const moveFollowers = usePoseEdit((state) => state.followers);
  const comparing = usePoseEdit((state) => state.comparing) && savedSequence !== null;
  const edited = usePoseEdit((state) => state.edited);
  // 离开动作页就不再看已保存的那版
  useEffect(() => () => poseEdit.set({ comparing: false }), [poseEdit]);

  const timingDrag = useTimingDrag(sequence);

  // 刚才改的那一批：人和时刻一起回去
  const lastEdited = sequence && !channel
    ? previousEdited(edited, sequence.id, selectionBlockIds(selection), (id) => sequence.blocks.some((block) => block.id === id))
    : null;
  const backToEdited = () => {
    if (!lastEdited || !sequence) return;
    const { batch, at } = lastEdited;
    const times = sequence.blocks.filter((block) => batch.blockIds.includes(block.id)).map(blockStartMs);
    pickPoses({ ...batch, cursorMs: Math.max(...times), focusIds: null });
    poseEdit.set({ edited: { ...edited, backAt: at } });
    setRevealCursorRequestId((id) => id + 1);
  };
  const rootRef = useRef<HTMLDivElement>(null);
  const exportVideo = useRef<(() => void) | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [reportScope, setReportScope] = useState<{ sequence: ActionSequenceConfig; ids: number[] } | null>(null);
  const [reportLocation, setReportLocation] = useState<(ReportLocation & { sequence: ActionSequenceConfig }) | null>(null);
  const reportOpen = reportScope !== null && reportScope.sequence === sequence;
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [fitRequestId, setFitRequestId] = useState(0);
  const [revealCursorRequestId, setRevealCursorRequestId] = useState(0);
  const [renamingMarkerId, setRenamingMarkerId] = useState<string | null>(null);
  // 右键「统一时长…」「错峰…」要填的秒数
  const [secondsPrompt, setSecondsPrompt] = useState<SecondsPrompt | null>(null);
  // 右键「整体缩放…」
  const [scalePrompt, setScalePrompt] = useState<ScalePrompt | null>(null);
  const selectedBlockIds = selectionBlockIds(selection);
  const hasDeletableSelection = selectedBlockIds.length > 0 || selectionMarkerIds(selection).length > 0;
  const deleteTimelineSelection = useCallback(() => {
    const markers = selectionMarkerIds(selection);
    if (markers.length > 0) handleDeleteMarkers(markers);
    else handleBlockDelete();
  }, [selection, handleDeleteMarkers, handleBlockDelete]);
  const editorOpen = !!sequence && !reportOpen;
  usePanelEditorCommand(rootRef, "Copy", editorOpen && selectedBlockIds.length > 0, handleBlockCopy);
  usePanelEditorCommand(rootRef, "Paste", editorOpen && canEdit && canPasteBlock && selectedObjectIds.length > 0, handleBlockPaste);
  usePanelEditorCommand(rootRef, "Delete", editorOpen && canEdit && hasDeletableSelection, deleteTimelineSelection);
  /** 选着位姿就能直接敲数字：焦点移到右侧第一行，这一下按键照常输进去。手柄正在试调时不接 */
  const canType = editorOpen && canEdit && !posePreview && selectedBlockIds.length > 0;
  const startTyping = useCallback((): boolean => poseEdit.quickEdit.current?.() ?? false, [poseEdit]);
  usePanelEditorCommand(rootRef, "Type", canType, startTyping);
  const invalidTargets = useMemo(
    () => invalidTimelineTargets(sequenceIssues),
    [sequenceIssues],
  );

  // 引用的横条显示被引用序列现在的名字
  const sequenceNames = useMemo(
    () => new Map((sequences ?? []).map((item) => [item.id, item.name])),
    [sequences],
  );

  // 单帧（每台只有起始帧）播放时从设备现在的位置演示到最后一台到位。走多久随起点变，界面上不写用时，免得当成演出时的用时
  const singleFrame = !channel && isSingleFrame(sequence);
  // 先后出发的不画曲线：曲线按编排的位姿画，会像设备一直停在位姿上
  const curvesBlocked = singleFrame && sequence && departsSeparately(sequence) ? "没有曲线" : undefined;
  const estimate = useSingleFrameEstimate(channel ? null : sequence);
  const estimatedRun = estimate?.status === "ready" ? estimate.run : null;
  const expanded = useReferencePreview(channel ? null : sequence);
  const motion = expanded?.status === "ready" ? expanded.sequence : sequence;

  const { resolved, resolveError } = useMemo(() => {
    if (!motion) return { resolved: null, resolveError: null };
    if (expanded?.status === "error") return { resolved: null, resolveError: expanded.message };
    try {
      return { resolved: resolveActionSequence(motion), resolveError: null };
    } catch (error) {
      return { resolved: null, resolveError: error instanceof Error ? error.message : String(error) };
    }
  }, [motion, expanded]);
  // 总览看的是运动过程，单帧要用展开后的动作
  const report = useMemo(
    () => (estimatedRun ? { sequence: estimatedRun.sequence, resolved: resolveActionSequence(estimatedRun.sequence) } : { sequence: motion, resolved }),
    [estimatedRun, motion, resolved],
  );

  // 曲线视图的虚轴：显示的物体（选中的，没选就是全部）里有受序列控制的才能选
  const curveAxes = useMemo(() => {
    if (!sequence || !resolved) return [];
    const objectIds = visibleCurveObjectIds(curveRowObjectIds(sequence), multiSelectedIds);
    const available = availableCurveAxes(resolved, objectIds, timelineObjects);
    return VIRTUAL_AXIS_IDS.map((axis) => ({ axis, available: available.includes(axis) }));
  }, [sequence, resolved, multiSelectedIds, timelineObjects]);
  const shownCurveAxis = curveAxes.some((item) => item.axis === curveAxis && item.available)
    ? curveAxis
    : (curveAxes.find((item) => item.available)?.axis ?? curveAxis);

  const authoredMs = interval?.durationMs ?? resolved?.totalMs ?? 0;
  const totalMs = Math.max(authoredMs, estimatedRun?.totalMs ?? 0);
  const canPlay = resolved !== null && totalMs > 0 && !interval?.issues.length;

  // 在整条序列的关键帧之间跳，和选中的物体无关
  const keyframes = useMemo(
    () => (sequence ? keyframeTimesMs(sequence, authoredMs) : []),
    [sequence, authoredMs],
  );
  const prevKeyframe = previousKeyframeMs(keyframes, cursorMs);
  const nextKeyframe = nextKeyframeMs(keyframes, cursorMs);
  const jumpTo = (ms: number | null) => {
    if (ms === null) return;
    handleCursorChange(ms);
    setRevealCursorRequestId((id) => id + 1);
  };
  // 选着模型时在它们的各下之间走，人不变。有的时刻只有其中几台有位姿，选中就只有那几台，
  // 接着往前后走时还按原来那批找
  const jumped = useRef<{ who: readonly number[]; landed: string } | null>(null);
  const jumpers = jumped.current?.landed === membersKey(multiSelectedIds) ? jumped.current.who : multiSelectedIds;
  const jumperMoments = useMemo(
    () => (sequence && !channel && jumpers.length > 0 ? poseMoments(sequence, jumpers) : []),
    [sequence, channel, jumpers],
  );
  const momentAt = (direction: -1 | 1) => momentBeside(jumperMoments, selectedBlockIds, cursorMs, direction);
  const jumpToMoment = (moment: PoseMoment) => {
    const owners = new Set(moment.blocks.flatMap((block) => block.objectIds));
    const objectIds = jumpers.filter((id) => owners.has(id));
    jumped.current = { who: jumpers, landed: membersKey(objectIds) };
    pickPoses({ objectIds, blockIds: moment.blocks.map((block) => block.id), cursorMs: moment.endMs });
    setRevealCursorRequestId((id) => id + 1);
  };
  const jumpBy = (direction: -1 | 1) => {
    if (channel) {
      const index = channel.index + direction;
      if (channel.intervals[index]) handleSelectChannelTransition(index, channel.objectId);
    } else if (jumperMoments.length > 0) {
      const moment = momentAt(direction);
      if (moment) jumpToMoment(moment);
    } else {
      jumpTo(direction < 0 ? prevKeyframe : nextKeyframe);
    }
  };
  const canJump = (direction: -1 | 1): boolean => {
    if (channel) return channel.intervals[channel.index + direction] !== undefined;
    if (jumperMoments.length > 0) return momentAt(direction) !== undefined;
    return (direction < 0 ? prevKeyframe : nextKeyframe) !== null;
  };
  const handleZoomFit = () => setFitRequestId((id) => id + 1);
  const handleSnapToggle = () => setSnapEnabled((enabled) => !enabled);
  const markers = useMemo(() => (sequence ? sortedMarkers(sequence) : []), [sequence]);
  const renamingMarker = markers.find((marker) => marker.id === renamingMarkerId) ?? null;
  const jumpToMarker = (marker: TimelineMarker) => {
    handleSelectionChange({ kind: "markers", markerIds: [marker.id] });
    jumpTo(marker.atMs);
  };
  const { isPlaying, pause, toggle, playFrom } = useTimelinePlayback({
    cursorMs,
    totalMs,
    onCursorMs: handlePlaybackCursorChange ?? (() => {}),
    pauseKey: interval?.sequence ?? sequence,
  });
  // 看这一段。单帧的时刻是出发，放到选中的最后一台到位
  const reviewed = useMemo(() => {
    if (!sequence || channel) return null;
    const ids = selectionBlockIds(selection);
    const span = reviewSpan(sequence, multiSelectedIds, ids);
    if (!span || !estimatedRun) return span;
    const blocks = sequence.blocks.filter((block) => ids.includes(block.id));
    const owners = new Set(blocks.flatMap(blockObjectIds));
    const arrivals = estimatedRun.sequence.blocks.flatMap((block) =>
      block.kind === "pose" && owners.has(block.objectId) ? [block.atMs] : [],
    );
    return { startMs: Math.min(...blocks.map(blockStartMs)), endMs: Math.max(span.endMs, ...arrivals) };
  }, [sequence, channel, selection, multiSelectedIds, estimatedRun]);
  const review = useSegmentReview({
    span: reviewed, cursorMs, totalMs, isPlaying, playFrom, pause, onReturn: handleCursorChange,
  });
  const handlePlayToggle = useCallback(() => {
    if (channel && liveMode) setLiveMode(false);
    toggle();
  }, [channel, liveMode, setLiveMode, toggle]);
  useEffect(() => {
    if (!interval) return;
    if (liveMode || interval.issues.length) pause();
    if (cursorMs > totalMs) handlePlaybackCursorChange(totalMs);
  }, [interval, liveMode, pause, cursorMs, totalMs, handlePlaybackCursorChange]);
  const channelStart = channel && timeline ? timeline.starts[channel.index]! : 0;
  const channelIndex = channel?.index;
  // 双选没有节目通道，按两条来源区分：直接换成另一对时同样缩放到过渡
  const channelKey = channel && (channel.pair
    ? `pair/${channel.entries.map(({ source }) => source.id).join("/")}`
    : `${channel.programId}/${channel.chapterId}/${channel.channelIndex}`);
  const [focusRange, setFocusRange] = useState<{ id: number; startMs: number; endMs: number }>();
  const focusTarget = useRef({ channelStart, durationMs: totalMs });
  focusTarget.current = { channelStart, durationMs: totalMs };
  useEffect(() => {
    if (channelIndex === undefined) return;
    if (pickedOnTimeline.current) {
      pickedOnTimeline.current = false;
      setRevealCursorRequestId((id) => id + 1);
      return;
    }
    const { channelStart: start, durationMs } = focusTarget.current;
    setFocusRange((previous) => ({
      id: (previous?.id ?? 0) + 1,
      startMs: Math.max(0, start - CHANNEL_CONTEXT_MS),
      endMs: start + durationMs + CHANNEL_CONTEXT_MS,
    }));
  }, [channelKey, channelIndex]);

  // 一次拖动的监听器会一直使用按下时的回调，跨过多个区间后仍要和当前选中项比较。
  const activeChannel = useRef(channel);
  activeChannel.current = channel;
  // 拖动原生标尺可以进入其他过渡。来源动作只读，落在其内部时停在最近的过渡端点。
  const scrubChannel = (ms: number) => {
    const current = activeChannel.current;
    if (!current || current.intervals !== intervals || !timeline) return;
    pause();
    if (liveMode) setLiveMode(false);
    let index = current.index;
    let distance = Infinity;
    let localMs = 0;
    for (const [i, start] of timeline.starts.entries()) {
      const time = Math.max(0, Math.min(ms - start, current.intervals[i]!.durationMs));
      const gap = Math.abs(ms - start - time);
      if (gap < distance || (gap === distance && i === current.index)) {
        index = i;
        distance = gap;
        localMs = time;
      }
    }
    if (index !== current.index) {
      pickedOnTimeline.current = true;
      handleSelectChannelTransition(index, current.objectId);
    }
    handlePlaybackCursorChange(localMs);
  };
  const videoCapture = useSequenceVideoCapture({
    sequence, totalMs, cursorMs, onCursorMs: handlePlaybackCursorChange, pause, liveMode, setLiveMode,
  });
  const locateMotion = (location: ReportLocation) => {
    if (!sequence) return;
    pause();
    if (viewMode === "curves") setViewMode("tracks");
    handlePlaybackCursorChange(location.atMs);
    setReportLocation({ ...location, sequence });
    setRevealCursorRequestId(id => id + 1);
  };
  useEffect(() => {
    if (reportLocation && (reportLocation.sequence !== sequence || reportLocation.atMs !== cursorMs)) {
      setReportLocation(null);
    }
  }, [cursorMs, sequence, reportLocation]);
  useLayoutEffect(() => {
    if (inspectingCollision) pause();
  }, [inspectingCollision, cursorRevealRequestId, pause]);
  // 播放中联机的影子不跟着游标走：把播放状态报给 context
  useEffect(() => {
    handleTimelinePlayingChange?.(isPlaying || videoCapture.capturing);
  }, [isPlaying, videoCapture.capturing, handleTimelinePlayingChange]);
  useEffect(() => () => handleTimelinePlayingChange?.(false), [handleTimelinePlayingChange]);

  // 选中位姿（同一时刻）时游标跳过去，3D 显示的就是正在改的那一帧；改了位姿的时刻也跟着走。
  // 只看选中和位姿时刻：播放、拖游标都不触发
  const followTimeMs = useMemo(() => selectedPosesTimeMs(sequence, selection), [sequence, selection]);
  useEffect(() => {
    if (!poseCursorFollow || isPlaying || followTimeMs === null) return;
    handleCursorChange(followTimeMs);
  }, [selection, followTimeMs]);

  // ＋位姿 / K：试调时写入参与试调的物体，否则写入选中的物体。
  const previewValues = posePreview?.values;
  const canRecord = (previewValues?.size ?? multiSelectedIds.length) > 0 && (!liveMode || !!previewValues);
  const addPoseAtPlayhead = useCallback(
    () => handleCreatePose?.(previewValues ? [...previewValues.keys()] : [...multiSelectedIds]),
    [handleCreatePose, multiSelectedIds, previewValues],
  );

  // 直接加，不弹改名框；名字之后双击、F2 或在属性里改
  const addMarkerAtPlayhead = () => {
    handleAddMarker();
  };

  useEffect(() => {
    const onWindowKeyDown = (event: globalThis.KeyboardEvent) => {
      if (reportOpen || programKeyEvents.has(event)) return;
      if (isEditableTarget(event.target)) return;
      // Ctrl/⌘+C / V 只作用于时间轴动作块，焦点在哪都一样；动作序列只能用序列库的右键菜单复制粘贴
      const shortcut = event.defaultPrevented ? null : clipboardShortcutOf(event);
      if (shortcut === "copy") {
        if (selectedBlockIds.length === 0) return;
        event.preventDefault();
        handleBlockCopy();
        return;
      }
      if (shortcut === "paste") {
        if (!canEdit) return;
        event.preventDefault();
        handleBlockPaste();
        return;
      }
      if (event.key === " " || event.code === "Space") {
        if (!canPlay && !isPlaying) return;
        event.preventDefault();
        if (event.shiftKey && !isPlaying) review.start();
        else handlePlayToggle();
        return;
      }
      const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
      if (plain && canType && /^[0-9-]$/.test(event.key) && startTyping()) return;
      if (event.altKey && !event.ctrlKey && !event.metaKey) {
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          jumpBy(event.key === "ArrowLeft" ? -1 : 1);
          return;
        }
      }
      if (plain && (event.key === "\\" || event.code === "Backslash")) {
        event.preventDefault();
        handleZoomFit();
        return;
      }
      if (plain && !event.shiftKey && (event.key.toLowerCase() === "s" || event.code === "KeyS")) {
        event.preventDefault();
        handleSnapToggle();
        return;
      }
      if (!canEdit) return;
      if (plain && !event.shiftKey && (event.key.toLowerCase() === "m" || event.code === "KeyM")) {
        event.preventDefault();
        addMarkerAtPlayhead();
        return;
      }
      if (plain && !event.shiftKey && (event.key.toLowerCase() === "k" || event.code === "KeyK")) {
        event.preventDefault();
        addPoseAtPlayhead();
        return;
      }
      const markerIds = selectionMarkerIds(selection);
      if (plain && event.key === "F2") {
        if (markerIds.length !== 1) return;
        event.preventDefault();
        setRenamingMarkerId(markerIds[0] ?? null);
        return;
      }
      if (event.key !== "Delete" && event.key !== "Backspace") return;
      if (!hasDeletableSelection) return;
      event.preventDefault();
      deleteTimelineSelection();
    };
    view.addEventListener("keydown", onWindowKeyDown);
    return () => view.removeEventListener("keydown", onWindowKeyDown);
  }, [
    view,
    reportOpen,
    canEdit,
    canPlay,
    handleBlockCopy,
    deleteTimelineSelection,
    handleBlockPaste,
    handlePlayToggle,
    isPlaying,
    selectedBlockIds.length,
    prevKeyframe,
    nextKeyframe,
    channel,
    handleSelectChannelTransition,
    selection,
    handleAddMarker,
    hasDeletableSelection,
    addPoseAtPlayhead,
    canType,
    startTyping,
    review.start,
    jumperMoments,
    cursorMs,
    pickPoses,
  ]);

  if (!sequence) return null;

  // 选中里有引用时右键可以展开成普通块；只选了一个引用时可以打开它引用的序列
  const selectedRefs = sequence.blocks.filter(
    (block): block is Extract<typeof block, { kind: "sequence-ref" }> =>
      block.kind === "sequence-ref" && selectedBlockIds.includes(block.id),
  );
  const openableRef =
    selectedRefs.length === 1 ? sequences.find((item) => item.id === selectedRefs[0]!.sequenceId) : undefined;
  const refActions: ContextMenuAction[] = [
    ...(canEdit && selectedRefs.length > 0
      ? [
          {
            label: selectedRefs.length > 1 ? `展开 ${selectedRefs.length} 个引用` : "展开引用（变成普通块）",
            onSelect: () => handleExplodeSequenceRefs(selectedRefs.map((block) => block.id)),
          },
        ]
      : []),
    ...(openableRef ? [{ label: `打开「${openableRef.name}」`, onSelect: () => handleSequenceSelect(openableRef.id) }] : []),
  ];

  // 选中里有预设时右键可以拆解成位姿
  const selectedPresetIds = sequence.blocks
    .filter(
      (block) =>
        (block.kind === "static-preset" || block.kind === "dynamic-preset") &&
        selectedBlockIds.includes(block.id),
    )
    .map((block) => block.id);
  const presetActions: ContextMenuAction[] = [
    ...(canEdit && selectedPresetIds.length > 0
      ? [
          {
            label:
              selectedPresetIds.length > 1 ? `拆解 ${selectedPresetIds.length} 个预设` : "拆解预设",
            onSelect: () => handleExplodePresets(selectedPresetIds),
          },
        ]
      : []),
    // 序列在游标那一刻的样子存成新的单帧序列（选中的物体，没选就是全部）
    ...(canEdit && handleSaveShapeAtCursor
      ? [{ label: "游标处存为造型", onSelect: () => handleSaveShapeAtCursor() }]
      : []),
  ];

  // 选中了两段以上运动区间（两端都选中）：右键里整体缩放、统一时长、错峰
  const selectedSegments = resolved ? selectedSegmentsOf(resolved, selection) : [];
  const selectionSpan = blocksSpanMs(sequence, selectedBlockIds);
  const segmentKeys = selectedSegments.map((segment) => segment.key);
  const onePerObject =
    new Set(selectedSegments.map((segment) => segment.objectId)).size === selectedSegments.length;
  const durations = selectedSegments.map((segment) => segment.durationMs);
  const sharedDurationMs = durations.every((ms) => ms === durations[0]) ? durations[0] : undefined;
  const segmentActions: ContextMenuAction[] =
    canEdit && selectedSegments.length >= 2
      ? [
          ...(selectionSpan && selectionSpan.endMs > selectionSpan.startMs
            ? [
                {
                  label: "整体缩放…",
                  onSelect: () =>
                    setScalePrompt({
                      durationMs: selectionSpan.endMs - selectionSpan.startMs,
                      segmentCount: selectedSegments.length,
                      onConfirm: (durationMs, shiftAll) =>
                        handleScaleTimelineBlocks({ blockIds: selectedBlockIds, durationMs, shiftAll }),
                    }),
                },
              ]
            : []),
          ...(handleRetimeSegmentCurves
            ? [
                {
                  label: "统一时长…",
                  onSelect: () =>
                    setSecondsPrompt({
                      title: "统一时长",
                      description: `选中的 ${selectedSegments.length} 段都改成这个时长，各物体后面的块跟着挪`,
                      label: "每段时长",
                      initialSeconds: (sharedDurationMs ?? Math.max(...durations)) / 1000,
                      min: 0.1,
                      onConfirm: (seconds) => {
                        const writes = uniformDurationWrites(selectedSegments, getTimelineObject, secondsToMs(seconds));
                        if (writes.length > 0) handleRetimeSegmentCurves(writes);
                      },
                    }),
                },
              ]
            : []),
          ...(handleStaggerSegments
            ? [
                {
                  label: onePerObject ? "错峰…" : "错峰…（每台只选一段）",
                  disabled: !onePerObject,
                  onSelect: () =>
                    setSecondsPrompt({
                      title: "错峰",
                      description: "到达不动，按出发先后，每台比上一台晚出发",
                      label: "每台比上一台晚",
                      initialSeconds: 1,
                      min: 0.1,
                      onConfirm: (seconds) => handleStaggerSegments(segmentKeys, secondsToMs(seconds)),
                    }),
                },
              ]
            : []),
        ]
      : [];

  // 游标在选中区间的中间：右键里在游标处插入变速点（切开这段，改后半段的速度就是加速、减速）
  const speedPointKeys = selectedSegments
    .filter((segment) => segment.startMs < cursorMs && cursorMs < segment.endMs)
    .map((segment) => segment.key);
  const speedPointActions: ContextMenuAction[] =
    canEdit && speedPointKeys.length > 0
      ? [
          {
            label:
              speedPointKeys.length > 1
                ? `在游标处插入变速点（${speedPointKeys.length} 段）`
                : "在游标处插入变速点",
            onSelect: () => handleInsertSpeedPoints(speedPointKeys),
          },
        ]
      : [];

  const timelineResolved = resolved ?? unresolvedSequenceStub(sequence);

  /**
   * 右键点在没选中的块上时先选中它，菜单里的“复制”作用于这个块；
   * 点在没选中的运动区间上时选中它两端（右键里插入变速点等作用于它）
   */
  const handleTimelineContextMenu = (event: MouseEvent<HTMLElement>) => {
    const element = event.target instanceof view.Element ? event.target : null;
    const target = element?.closest<HTMLElement>("[data-block-id]");
    const blockId = target?.dataset.blockId;
    if (blockId && !isBlockSelected(selection, blockId)) {
      handleTimelineSelectionChange({ kind: "block", blockId }, "replace");
      return;
    }
    const band = blockId ? null : element?.closest<HTMLElement>("[data-from-ref][data-to-ref]");
    if (!band || !resolved) return;
    const segment = resolved.segments.find(
      (item) => item.fromRef === band.dataset.fromRef && item.toRef === band.dataset.toRef,
    );
    if (!segment || selectedSegments.some((item) => item.key === segment.key)) return;
    handleTimelineSelectionChange(segmentSelection(resolved, segment), "replace");
  };

  return (
    <div
      ref={rootRef}
      data-panel-edit-scope
      data-panel-command-scope
      tabIndex={0}
      className="flex min-h-0 min-w-0 flex-1 flex-col outline-none"
    >
      {!channel && <SequenceVideoExport key={sequence.id} ref={exportVideo} name={sequence.name} captureState={videoCapture} />}
      <TimelineToolbar
        channelTitle={channel ? channel.pair ? "过渡动作" : `${channel.chapterName} · F${channel.channelIndex + 1}` : undefined}
        onOpenMotionReport={channel ? undefined : () => setReportScope({
          sequence, ids: multiSelectedIds.length ? [...multiSelectedIds] : selectedId == null ? [] : [selectedId],
        })}
        motionReportWarning={resolveError !== null}
        onExportVideo={() => exportVideo.current?.()}
        canExportVideo={canPlay}
        readOnly={!canEdit}
        trajectoryMode={channel ? undefined : sequence.trajectoryMode}
        onTrajectoryModeChange={handleTrajectoryModeChange}
        loop={sequence.loop === true}
        canLoop={resolved !== null && sequencePathIsClosed(resolved)}
        loopDisabledHint={SEQUENCE_LOOP_DISABLED_HINT}
        onLoopChange={handleLoopChange}
        singleFrame={singleFrame}
        curvesBlocked={curvesBlocked}
        pxPerSecond={timelinePxPerSecond}
        onPxPerSecondChange={handleTimelinePxPerSecondChange}
        canDelete={!transitionDraft}
        canPlay={canPlay}
        isPlaying={isPlaying}
        atEnd={totalMs > 0 && cursorMs >= totalMs}
        onPlayToggle={handlePlayToggle}
        onReview={channel ? undefined : review.start}
        canReview={canPlay && !isPlaying && review.available}
        onSave={handleSave}
        canSave={!transitionDraft && sequence !== null && draftSequenceIds.has(sequence.id)}
        onUndo={canEditInterval ? handleUndoEdit : undefined}
        onRedo={canEditInterval ? handleRedoEdit : undefined}
        canUndo={canUndoEdit}
        canRedo={canRedoEdit}
        onDelete={() =>
          sequence && runningActionIds.has(sequence.id)
            ? toast.warning(runningSequenceMessage([sequence.name], "删除"))
            : setDeleteOpen(true)
        }
        onZoomFit={handleZoomFit}
        // 双选只有一段，没有上一个、下一个过渡
        onPrevKeyframe={channel?.pair ? undefined : () => jumpBy(-1)}
        onNextKeyframe={channel?.pair ? undefined : () => jumpBy(1)}
        canPrevKeyframe={canJump(-1)}
        canNextKeyframe={canJump(1)}
        snapEnabled={snapEnabled}
        onSnapToggle={handleSnapToggle}
        moveFollowers={moveFollowers}
        onMoveFollowersToggle={canEdit ? () => poseEdit.set({ followers: !moveFollowers }) : undefined}
        onBackToEdited={channel ? undefined : backToEdited}
        canBackToEdited={lastEdited !== null}
        comparing={comparing}
        canCompare={savedSequence !== null}
        onCompare={channel ? undefined : (on) => poseEdit.set({ comparing: on })}
        markers={markers}
        onAddMarker={canEdit ? addMarkerAtPlayhead : undefined}
        onAddPose={canEdit ? addPoseAtPlayhead : undefined}
        panelRecord={canRecord ? previewValues ? "active" : "ready" : undefined}
        onJumpToMarker={channel ? undefined : jumpToMarker}
        viewMode={channel ? undefined : viewMode}
        onViewModeChange={setViewMode}
        curveGraph={curveGraph}
        onCurveGraphChange={handleCurveGraphChange}
        curveUnderlay={curveUnderlay}
        onCurveUnderlayChange={handleCurveUnderlayChange}
        poseCursorFollow={poseCursorFollow}
        onPoseCursorFollowChange={handlePoseCursorFollowChange}
        curveAxis={shownCurveAxis}
        curveAxes={curveAxes}
        onCurveAxisChange={setCurveAxis}
      />
      <SequenceDeleteDialog open={deleteOpen} onOpenChange={setDeleteOpen} />
      {reportOpen && report.sequence && <SequenceMotionReportDialog sequence={report.sequence} resolved={report.resolved} error={resolveError}
        objects={timelineObjects} selectedIds={reportScope.ids} onClose={() => setReportScope(null)} onLocate={locateMotion} />}
      <MarkerRenameDialog marker={renamingMarker} onClose={() => setRenamingMarkerId(null)} />
      <SecondsPromptDialog prompt={secondsPrompt} onClose={() => setSecondsPrompt(null)} />
      <ScalePromptDialog prompt={scalePrompt} onClose={() => setScalePrompt(null)} />
      {resolved === null && (
        <div className="shrink-0 bg-warning-surface px-3 py-2 text-body-sm text-warning">
          预设无法解析，可继续编辑块
        </div>
      )}
      <ClipboardContextMenu
        disabled={Boolean(channel)}
        copyLabel="复制动作块"
        pasteLabel="粘贴到播放头"
        canCopy={selectedBlockIds.length > 0}
        canPaste={canEdit && canPasteBlock}
        onCopy={handleBlockCopy}
        onPaste={handleBlockPaste}
        onContextMenu={handleTimelineContextMenu}
        actions={[...speedPointActions, ...segmentActions, ...refActions, ...presetActions]}
      >
        <div data-guide="console-action-timeline" className="flex min-h-0 flex-1">
          <TimelineEditor
            sequence={timeline?.sequence ?? sequence}
            resolved={timeline?.resolved ?? timelineResolved}
            readOnlyRefs={Boolean(channel)}
            objects={timelineObjects}
            selection={trackSelection}
            cursorMs={channelStart + cursorMs}
            isPlaying={isPlaying}
            timelinePxPerSecond={timelinePxPerSecond}
            onSelectionChange={handleTimelineSelectionChange}
            onCursorChange={channel ? scrubChannel : handleCursorChange}
            onScrubbingChange={handleTimelineScrubbingChange}
            onPoseMove={canEdit ? timingDrag.moveTo : ignoreEdit}
            onPresetMove={canEdit ? timingDrag.moveTo : ignoreEdit}
            onBlocksShift={canEdit ? timingDrag.shift : undefined}
            onBlocksStretch={canEdit ? timingDrag.stretch : undefined}
            onBlocksShiftEnd={canEdit ? timingDrag.end : undefined}
            followersOf={(blockIds) => followersFor(poseEdit.get(), sequence, blockIds)}
            onDynamicPresetResize={canEdit ? handleResizeDynamicPreset : ignoreEdit}
            onTimelinePxPerSecondChange={handleTimelinePxPerSecondChange}
            invalidTargets={channel ? undefined : invalidTargets}
            selectedObjectIds={multiSelectedIds}
            onObjectClick={handleObjectClick}
            onPick={channel ? undefined : pickPoses}
            namedGroups={namedGroups}
            onCreatePoseAt={
              canEdit && handleCreatePose
                ? (objectIds, atMs) => {
                    pickPoses({ objectIds, blockIds: [], cursorMs: atMs, focusIds: objectIds.length > 1 ? objectIds : undefined });
                    handleCreatePose([...objectIds], atMs);
                  }
                : undefined
            }
            snapEnabled={snapEnabled}
            fitRequestId={fitRequestId}
            focusRange={channel ? focusRange : undefined}
            revealCursorRequestId={revealCursorRequestId + (cursorRevealRequestId ?? 0)}
            reportLocation={reportLocation?.sequence === sequence ? reportLocation : null}
            onMarkersShift={canEdit ? handleShiftMarkers : undefined}
            onMarkersShiftEnd={canEdit ? handleShiftMarkersEnd : undefined}
            onMarkerRename={canEdit ? (marker) => setRenamingMarkerId(marker.id) : undefined}
            viewMode={channel || curvesBlocked ? "tracks" : viewMode}
            curveAxis={shownCurveAxis}
            curveGraph={curveGraph}
            curveUnderlay={!channel && !singleFrame && curveUnderlay}
            onPoseAxisDrag={canEdit ? handleDragPoseAxis : undefined}
            onPoseAxisDragEnd={canEdit ? handleDragPoseAxisEnd : undefined}
            onScaleSelection={
              canEdit && handleScaleTimelineBlocks
                ? (blockIds, durationMs) => handleScaleTimelineBlocks({ blockIds, durationMs }, true)
                : undefined
            }
            onScaleSelectionEnd={handleScaleTimelineBlocksEnd}
            sequenceNames={channel ? undefined : sequenceNames}
            onOpenSequence={channel ? undefined : handleSequenceSelect}
            onDropSequence={canEdit ? (sequenceId, atMs) => handleInsertSequenceRef(sequenceId, atMs) : undefined}
          />
        </div>
      </ClipboardContextMenu>
      {(transitionDraft || channel) && <TransitionFooter />}
    </div>
  );
};

/** 只读时间轴：拖动不改序列（块位置来自序列，保持不动） */
const ignoreEdit = () => {};

/**
 * 编辑坞：随动作序列库选中项变形 — 动作 → 时间轴。
 */
export const EditorDock = ({ className }: { className?: string }) => {
  const { dockMode } = useActionBuilder();

  return (
    <div
      data-guide="console-action-editor"
      className={cn(
        "flex h-[clamp(344px,40vh,384px)] shrink-0 flex-col overflow-hidden rounded-lg bg-card",
        className,
      )}
    >
      {dockMode === "sequence" && <SequenceEditor />}
      {dockMode === "empty" && (
        <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-body-sm text-muted-foreground">
          <MousePointerClick className="h-4 w-4" aria-hidden />
          从动作序列库选择要编辑的动作
        </div>
      )}
    </div>
  );
};
