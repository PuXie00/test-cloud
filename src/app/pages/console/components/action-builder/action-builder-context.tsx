import { useConsoleDisplays } from "@/app/display/console-displays";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { useHaProjectSync } from "@/app/hot-standby/ha-project-sync-provider";
import type { TrajectoryMode } from "@shared/action-sequence";
import type { SequenceDraftRecovery } from "@shared/project/recovery";
import {
  hydrateMotionForActionBuilder,
  setupObjectToTimelineObject,
} from "@/app/project/motion-adapters";
import { actionBuilderStateToMotion } from "@/app/project/motion-persist";
import { PROGRAM_CHANNEL_COUNT, createProgramEntryId } from "@/app/project/program-channels";
import {
  buildCapturedPoseSequence,
  type CapturedPoseRequest,
} from "@/app/project/capture-pose-sequence";
import { useProject } from "@/app/project/use-project";
import { areSemanticallyEqual } from "@/app/project/project-configuration-history";
import { assertActionSequenceStructure } from "@/app/project/project-document-assert";
import { usePermissions } from "@/app/auth/permissions";
import { useRunningActionIds } from "@/app/pages/console/hooks/action-run";
import { runningSequenceMessage } from "@/app/project/running-sequence-lock";
import { evaluateResolvedSequence } from "@/app/project/action-sequence/evaluate-sequence";
import { createDefaultAxisProfiles } from "@/app/project/action-sequence/motion-profile";
import {
  resolveActionSequence,
  uncontrolledAxesOf,
  type ResolvedActionSequence,
} from "@/app/project/action-sequence/resolve-sequence";
import { roundProjectCoordinate } from "@/app/project/project-quantity";
import { clampNumeric } from "@/app/components/ics/numeric-input-utils";
import { fitPresetParams } from "@/app/project/action-sequence/preset-defaults";
import {
  dynamicPresetProfileDurationMs,
  getPresetDefinition,
  presetLabelOf,
  presetObjectConditionMessage,
} from "@/app/project/action-sequence/preset-registry";
import { layoutParticipants, type LayoutPoint } from "@/app/project/action-sequence/preset-layout";
import { objectWorldPose } from "@/app/project/object-mount";
import type { SequenceIssue } from "@/app/project/action-sequence/validate-sequence";
import {
  estimateSequenceRefs,
  getSequenceContentRepairIssue,
  sequenceValidationContextFromSetup,
  validateAuthoredSequence,
} from "@/app/project/project-motion-readiness";
import { allocateSequenceIdsInProject } from "@/app/project/action-sequence/sequence-id";
import { TRANSITION_EDIT_ID, useTransitionDraft } from "./use-transition-draft";
import {
  channelDurationWrites,
  channelInputs,
  channelTransitionsChanged,
  composePairTransition,
  createChannelTransitionDraft,
  createPairTransitionDraft,
  resetChannelInterval,
  selectChannelInterval,
  validateChannelIntervals,
  type ChannelTransitionDraft,
} from "./channel-transition-draft";
import {
  refreshSequenceRefs,
  sequencesReferencing,
  wouldCreateRefCycle,
} from "@/app/project/action-sequence/sequence-ref";
import { sequenceObjectIds } from "@/app/project/action-sequence/sequence-object-ids";
import {
  canSetTransitionDefaults,
  transitionDefaultsFor,
  withTransitionDefaults,
} from "@/app/project/action-sequence/transition-defaults";
import {
  nextNewSequenceName,
  nextShapeName,
  normalizeSequenceName,
  pairTransitionName,
  sequenceNameError,
} from "@/app/project/action-sequence/sequence-name";
import type {
  ActionSequenceConfig,
  KeyframePose,
  ModelPose,
  MotionSegmentSettings,
  PassSpeedMode,
  PoseBlock,
  TimelineBlock,
  TransitionDefaults,
} from "@/app/project/action-sequence/types";
import {
  actionSequencePathIsClosed,
  reconcileSequenceLoop,
} from "@/app/project/action-sequence/sequence-loop";
import {
  rotaryAxesOfSetup,
  withRotaryApproaches,
  type RotaryAxesByObject,
} from "@/app/project/action-sequence/rotary-approach";
import { shortestTurn } from "@/app/project/rotary-travel";
import { departsSeparately } from "@/app/project/action-sequence/single-frame-shape";
import { withMoveRates } from "@/app/project/action-sequence/single-frame";
import { singleFramePreviewMotion } from "@/app/project/action-sequence/single-frame-preview";
import { hasStaggeredRefs } from "@/app/project/action-sequence/single-frame-references";
import type {
  ProjectMotion,
  VirtualAxisId,
  VirtualAxisValues,
} from "@/app/project/project-document-types";
import {
  createEmptySequence,
  DEFAULT_BLOCK_MS,
  nextId,
} from "./action-builder-ops";
import {
  actionClipboard,
  buildPastedSequence,
  retargetToSelectedObjects,
  useActionClipboard,
  type ClipboardObject,
} from "./action-clipboard";
import {
  applyPoseAxisWrite,
  axisWriteTarget,
  changedPoseIds,
  copyTimelineBlocks,
  deleteTimelineBlocks,
  explodePresetBlocks,
  insertTimelineBlock,
  type PasteResult,
  type PoseAxisWrite,
  type SequenceEditError,
  type SequenceEditOptions,
  pasteTimelineBlocks,
  timelineClipboardObjectIds,
  upsertPoseBlock,
  upsertSetEnabledBlock,
  type UpsertResult,
  writePoseValues,
  type PoseValueWrite,
  replaceTimelineBlock,
  resizeDynamicPreset,
  updatePosesFromLive,
  updateSegmentSettings,
  writeSegmentProfiles,
  retimeSegmentCurves,
  alignMotionSegments,
  finalizeSequenceSegments,
  type AlignSegmentsResult,
  type EditResult,
  type SegmentAlignEdge,
  type SegmentProfileWrite,
  type SegmentRetimeWrite,
  scaleTimelineBlocks,
  type ScaleBlocksRefusal,
  type ScaleBlocksRequest,
  type ScaleBlocksResult,
  insertSpeedPoint,
  setPassSpeedMode,
  type SpeedPointResult,
  explodeSequenceRefs,
  insertSequenceRef,
  type SequenceRefInsertResult,
} from "./sequence-ops";
import {
  pruneSequenceSelection,
  segmentEndpointBlockIds,
  selectedPosesTimeMs,
  selectionBlockIds,
  selectionFromBlockIds,
  selectionMarkerIds,
  type SequenceSelection,
} from "./sequence-selection";
import {
  addMarker,
  deleteMarkers,
  newMarkerId,
  renameMarker,
  setMarkerTime,
  shiftMarkers,
} from "./marker-ops";
import { clampCursorMs } from "./timeline/timeline-view-extent";
import { nearestPoseBlock, poseHandleCommitBlockReason, poseTargetsInView } from "./pose-handle-targets";
import { applyPoseValues, type BatchResult } from "./batch-ops";
import { createPoseEditStore, EMPTY_POSE_EDIT, forgetUndone, PoseEditStoreContext } from "./pose-edit-store";
import { blockIdsInSpan, sameMomentsFor } from "./timeline/pose-moments";
import {
  clampTimelinePxPerSecond,
  reconcileProgramTransitions,
  renameSequenceInProgramTree,
  stripSequenceFromProgramTree,
  TIMELINE_PX_PER_SECOND_DEFAULT,
  VIRTUAL_AXIS_IDS,
  formatTime,
  planningMaxSpeed,
  snapTimeMs,
  type ControlledObject as TimelineControlledObject,
  type ProgramNode,
} from "./timeline/timeline-data";
import type {
  ActionBuilderContextValue,
  EditorDockMode,
  PoseHandleDragTarget,
  PoseHandleDragUpdate,
  PosePreview,
  ProgramItemInput,
  SaveAllResult,
} from "./action-builder-context-types";
import { ActionBuilderContext } from "./action-builder-react-context";
import type { ContextSelection } from "./context-bar/selection-context-bar";
import type { CollisionSaveBatch } from "@/app/project/collision/types";
import { collisionIdsAt, type CollisionPreview, type CollisionSource } from "./collision-preview";
import { CollisionMenuProvider } from "./editor-dock/collision-menu-context";
import { LivePoseBridge, type LivePoseLookup } from "./live-pose-bridge";
import type { PhaseInputMode } from "./motion-profile/phase-rates";
import { staggerSegments } from "./right-panel/segment-rhythm";
import type { CurveGraph, TimelineViewMode } from "./timeline/curve-data";
import type { ActionRightTab } from "./right-panel/action-right-panel";

export { useActionBuilder } from "./use-action-builder";

const PASTE_ERROR_MESSAGE: Record<SequenceEditError, string> = {
  "motion-overlap": "粘贴位置和已有动作重叠，请换个时间或物体再粘贴",
  "time-conflict": "粘贴位置上该物体已有动作块，请换个时间或物体再粘贴",
  "invalid-time-range": "粘贴后的时间不合法",
  "invalid-preset": "预设不适用于目标物体",
  "missing-block": "粘贴失败",
};

/** 插入块被拒时的提示；其他原因保持原来的静默 */
const INSERT_ERROR_MESSAGE: Partial<Record<SequenceEditError, string>> = {
  "motion-overlap": "该时刻和物体已有的动作重叠，无法插入",
  "time-conflict": "所选物体在该时刻已有动作块，无法插入",
};

/** 按速度改时长被拒时的提示 */
const RETIME_ERROR_MESSAGE: Partial<Record<SequenceEditError, string>> = {
  "motion-overlap": "按这个速度挪动后会和已有的动作重叠，没有修改",
  "time-conflict": "按这个速度挪动后同一时刻会有两个动作块，没有修改",
  "invalid-time-range": "按这个速度时长太短，终点会越过中间的位姿，没有修改",
};

/** 整体缩放被拒时的原因（前面再带上是哪台、哪个时刻） */
const SCALE_REFUSAL_TEXT: Record<ScaleBlocksRefusal, string> = {
  "nothing-to-scale": "选中的块不到两个时刻，没有可以缩放的时长",
  "phase-too-short": "这一段缩短后放不下加减速",
  "crosses-previous": "会碰到它前一个动作",
  "shared-block": "几个物体共用的预设要挪的时间不一样",
  "time-conflict": "同一时刻会有两个动作块",
  "motion-overlap": "会和已有的动作重叠",
  "invalid-time-range": "时长不合法",
  "missing-block": "找不到选中的块",
  "invalid-preset": "预设无法解析",
};

/** 位姿对齐被拒时的提示（往前碰到前一个动作块的单独带物体名） */
const ALIGN_ERROR_MESSAGE: Partial<Record<SequenceEditError | "shared-block", string>> = {
  "motion-overlap": "对齐后会和已有的动作重叠，没有对齐",
  "time-conflict": "对齐后同一时刻会有两个动作块，没有对齐",
  "shared-block": "几个物体共用的预设要挪的时间不一样，没有对齐",
};

/** 在播放头位置给多个物体新建或更新动作块的结果 */
type UpsertOutcome = {
  committed: boolean;
  blockIds: string[];
  /** 该时刻已有同类块、被更新的个数 */
  updated: number;
  /** 该时刻已有其他动作（如预设关键点）而没插入的物体名 */
  refusedNames: string[];
};

type MotionProjection = {
  sequences: ActionSequenceConfig[];
  programs: ProgramNode[];
};

type SequenceDrafts = ReadonlyMap<number, ActionSequenceConfig>;

const NO_ROTARY_AXES: RotaryAxesByObject = new Map();
const NO_DRAFTS: SequenceDrafts = new Map();

const sameSequence = (left: ActionSequenceConfig, right: ActionSequenceConfig): boolean =>
  left === right || JSON.stringify(left) === JSON.stringify(right);

/**
 * 动作编辑页撤销一步记下的状态：编辑器里看到的序列（有草稿用草稿）、当时已保存的版本、节目列表。
 * 和搭建的工程历史分开；保存不算一步，撤销时内容和当前已保存的不同就变回草稿。
 */
type EditorSnapshot = {
  sequences: readonly ActionSequenceConfig[];
  applied: ReadonlyMap<number, ActionSequenceConfig>;
  drafts: SequenceDrafts;
  programs: ProgramNode[];
};

type EditorHistory = { past: EditorSnapshot[]; future: EditorSnapshot[] };

const EDITOR_HISTORY_LIMIT = 100;

const EMPTY_EDITOR_HISTORY: EditorHistory = { past: [], future: [] };

const sameSnapshot = (left: EditorSnapshot, right: EditorSnapshot): boolean =>
  left.programs === right.programs &&
  left.sequences.length === right.sequences.length &&
  left.sequences.every((item, index) => item === right.sequences[index]);

/** 两步之间看到的内容变了的序列，含新增和删除 */
const changedSequenceIds = (from: EditorSnapshot, to: EditorSnapshot): number[] => {
  const before = new Map(from.sequences.map((item) => [item.id, item]));
  const after = new Map(to.sequences.map((item) => [item.id, item]));
  return [...new Set([...before.keys(), ...after.keys()])].filter(
    (id) => before.get(id) !== after.get(id),
  );
};

/** 物体跟随的比对键：和顺序无关（全局选中同步回来时顺序可能变） */
const objectFollowKey = (objectIds: readonly number[]): string =>
  [...objectIds].sort((left, right) => left - right).join(",");

const UNREPAIRED_SAVE_MESSAGE = "动作序列有待修复的问题，请先修复再保存";
const EMPTY_SAVE_MESSAGE = "动作序列为空，请先编排再保存";

const EDIT_FORBIDDEN_TOAST_ID = "action-edit-forbidden";
const DROPPED_TRANSITIONS_TOAST_ID = "channel-transitions-dropped";

const countChannelTransitions = (programs: readonly ProgramNode[]): number =>
  programs.reduce((total, program) => (program.children ?? []).reduce(
    (count, chapter) => count + (chapter.channelTransitions?.length ?? 0), total,
  ), 0);

/** 节目条目按 entryId 找，没有时按章节内下标。 */
const programChildAt = (
  programs: readonly ProgramNode[], chapterId: string, programId: string | undefined, index: number, entryId?: string,
): ProgramNode | undefined => {
  for (const program of programs) {
    if (programId !== undefined && program.id !== programId) continue;
    const children = program.children?.find((node) => node.id === chapterId)?.children ?? [];
    const child = entryId === undefined ? children[index] : children.find((node) => node.entryId === entryId);
    if (child) return child;
  }
  return undefined;
};

type PosePreviewSession = PosePreview & {
  sequence: ActionSequenceConfig;
  activeObjectIds: readonly number[];
  startingValues: ReadonlyMap<number, VirtualAxisValues>;
  /** 游标在这些时刻修改才作数：开始拖的那一刻，和之后点别的模型时跟过去的那几刻 */
  cursorsMs: readonly number[];
};

export const ActionBuilderProvider = ({ children }: { children: ReactNode }) => {
  const {
    currentProject,
    getCurrentDocument,
    updateCurrentDocument,
    documentRevision,
    registerSequenceDraftRecovery,
    notifySequenceDraftChange,
  } = useProject();
  // 编辑入口的总闸：界面已按权限隐藏，这里再拦一次，快捷键、拖放、右键等漏掉的入口也改不了
  const { can } = usePermissions();
  const canEditRef = useRef(can("action.edit"));
  canEditRef.current = can("action.edit");
  const canEditProgramRef = useRef(can("program.edit"));
  canEditProgramRef.current = can("program.edit");
  // 节目通道的过渡按节目编排；双选生成的是新动作序列，按编辑动作序列
  const canEditTransition = useCallback(
    (channel: ChannelTransitionDraft) => (channel.pair ? canEditRef : canEditProgramRef).current, []);
  // 对应的动作正在运行（Info|act）时不保存、不改名、不删除这条序列（工程数据层也会拦），草稿照常编辑
  const runningActionIds = useRunningActionIds();
  const runningActionIdsRef = useRef(runningActionIds);
  runningActionIdsRef.current = runningActionIds;

  /** 工程里已保存的序列：节目列表、执行、预览用这一份 */
  const [appliedSequences, setAppliedSequences] = useState<ActionSequenceConfig[]>([]);
  /**
   * 序列内容（动作块、标记、强制轨迹、循环）的草稿随工程存档单独留存；按「保存」才写进工程。
   * 重命名、新建、删除、加入节目不走草稿，立即生效。
   */
  const [drafts, setDrafts] = useState<SequenceDrafts>(NO_DRAFTS);
  const [librarySequenceId, setSelectedSequenceId] = useState<number | null>(null);
  const {
    transition, current: transitionRef, replace: replaceTransition,
    edit: editTransition, stepHistory: stepTransitionHistory,
  } = useTransitionDraft(EDITOR_HISTORY_LIMIT);
  const selectedSequenceId = transition?.sequence.id ?? librarySequenceId;
  const [poseEdit] = useState(createPoseEditStore);
  const [selection, setSelection] = useState<SequenceSelection>(null);
  const [selectedObjectIds, setSelectedObjectIds] = useState<number[]>([]);
  const [cursorMs, setCursorMs] = useState(0);
  const [collisionResult, setCollisionPreview] = useState<CollisionPreview | null>(null);
  const [savedBatch, setSavedBatch] = useState<CollisionSaveBatch | null>(null);
  const [inspectedResult, setInspectedResult] = useState<CollisionPreview | null>(null);
  const collisionPosesRef = useRef<CollisionSource["readBasePoses"]>(() => new Map());
  const readBasePoses = useCallback((includeLast?: boolean) => collisionPosesRef.current(includeLast), []);
  const [activeRightTab, setActiveRightTab] = useState<ActionRightTab>("selection");
  // 「当前位置」和「手动控制」页签同步：在「手动控制」页就显示当前位置，切走就关
  const liveMode = activeRightTab === "manual";
  const setLiveMode = useCallback((on: boolean) => {
    setActiveRightTab((tab) => (on ? "manual" : tab === "manual" ? "selection" : tab));
  }, []);
  const [selectedProgramNodeId, setSelectedProgramNodeId] = useState<string | null>(null);
  const [programs, setPrograms] = useState<ProgramNode[]>([]);
  const [timelineObjects, setTimelineObjects] = useState<TimelineControlledObject[]>([]);
  const [sequenceMissingHint, setSequenceMissingHint] = useState(false);
  const [timelinePxPerSecond, setTimelinePxPerSecond] = useState(TIMELINE_PX_PER_SECOND_DEFAULT);
  const clipboard = useActionClipboard();
  const foreignSequenceName = clipboard.sequence && clipboard.sequence.projectId !== (currentProject?.id ?? null)
    ? clipboard.sequence.sequence.name : null;
  const [lastPersistError, setLastPersistError] = useState<string | null>(null);
  // 拖块、在曲线上拖值的过程中不跑校验，松手再跑
  const [isDraggingTimeline, setIsDraggingTimeline] = useState(false);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [sequenceIssues, setSequenceIssues] = useState<SequenceIssue[]>([]);
  const poseDragOriginRef = useRef<ActionSequenceConfig | null>(null);
  const markerShiftOriginRef = useRef<ActionSequenceConfig | null>(null);
  const selectedBlockIds = selectionBlockIds(selection);
  const selectedBlockId = selectedBlockIds[0] ?? null;

  const motionRef = useRef<MotionProjection>({ sequences: appliedSequences, programs });
  const rotaryAxesRef = useRef<RotaryAxesByObject>(NO_ROTARY_AXES);
  const documentSetup = currentProject?.document?.setup;
  rotaryAxesRef.current = documentSetup ? rotaryAxesOfSetup(documentSetup) : NO_ROTARY_AXES;
  const draftsRef = useRef<SequenceDrafts>(drafts);

  // 主备热备：正在编辑（有草稿）的序列被另一台改了，提示一下；草稿不动，再保存按后到的覆盖对方的（方案 5.3）
  const { subscribeRemoteChanges } = useHaProjectSync();
  useEffect(
    () =>
      subscribeRemoteChanges(({ keys, byName }) => {
        const drafted = keys
          .filter((key) => key.startsWith("motion:sequence:"))
          .map((key) => Number(key.slice("motion:sequence:".length)))
          .filter((id) => draftsRef.current.has(id));
        if (drafted.length === 0) return;
        const name = draftsRef.current.get(drafted[0])?.name ?? `序列 ${drafted[0]}`;
        toast.info(`「${name}」被 ${byName} 改了，本机草稿没动；再保存会覆盖对方的修改`, {
          id: `ha-draft-${drafted[0]}`,
        });
      }),
    [subscribeRemoteChanges],
  );
  /** 编辑器里看到的序列：有草稿的用草稿 */
  const sequences = useMemo(
    () =>
      drafts.size === 0
        ? appliedSequences
        : appliedSequences.map((item) => drafts.get(item.id) ?? item),
    [appliedSequences, drafts],
  );
  const draftSequenceIds = useMemo<ReadonlySet<number>>(() => new Set(drafts.keys()), [drafts]);

  /** 正在记的这一步开始前的状态；嵌套操作、拖动从按下到松手都并进这一步 */
  const pendingStepRef = useRef<EditorSnapshot | null>(null);
  /** 这一步要等松手（拖动结束或指针抬起）才记 */
  const openStepRef = useRef(false);
  const hydratingRef = useRef(false);

  const replaceDrafts = useCallback((next: SequenceDrafts, notify = true) => {
    if (next === draftsRef.current) return;
    draftsRef.current = next;
    setDrafts(next);
    if (notify && !openStepRef.current && !hydratingRef.current) notifySequenceDraftChange();
  }, [notifySequenceDraftChange]);

  /** next 为 null 时删掉该序列的草稿 */
  const setDraft = useCallback(
    (sequenceId: number, next: ActionSequenceConfig | null) => {
      const current = draftsRef.current;
      if (next === null && !current.has(sequenceId)) return;
      const map = new Map(current);
      if (next === null) map.delete(sequenceId);
      else map.set(sequenceId, next);
      replaceDrafts(map);
    },
    [replaceDrafts],
  );

  const editorHistoryRef = useRef<EditorHistory>(EMPTY_EDITOR_HISTORY);
  const [editorHistory, setEditorHistory] = useState<EditorHistory>(EMPTY_EDITOR_HISTORY);
  /** 指针按着：期间的编辑（拖曲线手柄、拖块等）合成一步 */
  const { views } = useConsoleDisplays();
  const pointerDownRef = useRef(false);

  const replaceEditorHistory = useCallback((next: EditorHistory) => {
    editorHistoryRef.current = next;
    setEditorHistory(next);
  }, []);

  const clearEditorHistory = useCallback(() => {
    pendingStepRef.current = null;
    openStepRef.current = false;
    if (editorHistoryRef.current !== EMPTY_EDITOR_HISTORY) replaceEditorHistory(EMPTY_EDITOR_HISTORY);
  }, [replaceEditorHistory]);

  const captureEditor = useCallback((): EditorSnapshot => {
    const applied = motionRef.current.sequences;
    const drafted = draftsRef.current;
    return {
      sequences: drafted.size === 0 ? applied : applied.map((item) => drafted.get(item.id) ?? item),
      applied: new Map(applied.map((item) => [item.id, item])),
      drafts: drafted,
      programs: motionRef.current.programs,
    };
  }, []);

  const pushEditorStep = useCallback(
    (before: EditorSnapshot) => {
      if (sameSnapshot(before, captureEditor())) return;
      replaceEditorHistory({
        past: [...editorHistoryRef.current.past, before].slice(-EDITOR_HISTORY_LIMIT),
        future: [],
      });
    },
    [captureEditor, replaceEditorHistory],
  );

  /** 开一步，等松手再记 */
  const openEditorStep = useCallback(() => {
    if (pendingStepRef.current) return;
    pendingStepRef.current = captureEditor();
    openStepRef.current = true;
  }, [captureEditor]);

  /** 记下等松手的那一步 */
  const finishOpenStep = useCallback(() => {
    if (!openStepRef.current) return;
    const before = pendingStepRef.current;
    openStepRef.current = false;
    pendingStepRef.current = null;
    if (before) {
      pushEditorStep(before);
      if (before.drafts !== draftsRef.current) notifySequenceDraftChange();
    }
  }, [notifySequenceDraftChange, pushEditorStep]);

  /** 把一次操作记成一步撤销；指针按着时并进这次按住的一步 */
  const recordEditorStep = useCallback(
    <T,>(run: () => T): T => {
      if (pendingStepRef.current) return run();
      if (pointerDownRef.current) {
        openEditorStep();
        return run();
      }
      const before = captureEditor();
      pendingStepRef.current = before;
      try {
        return run();
      } finally {
        pendingStepRef.current = null;
        pushEditorStep(before);
      }
    },
    [captureEditor, pushEditorStep, openEditorStep],
  );

  /** 时间轴拖动开始：之后每次移动都并进这一步，松手（endDragStep）才记 */
  const beginDragStep = useCallback(() => {
    setIsDraggingTimeline(true);
    openEditorStep();
  }, [openEditorStep]);
  const endDragStep = useCallback(() => {
    setIsDraggingTimeline(false);
    finishOpenStep();
  }, [finishOpenStep]);

  // 指针从按下到抬起之间的编辑合成一步：曲线手柄、预设面板等拖动控件不用各自接开始 / 结束
  useEffect(() => {
    const windows = views ? [window, views.workspace.view, views.panel.view] : [window];
    let pressed: { view: EventTarget; pointerId: number } | null = null;
    const onDown = (event: PointerEvent) => {
      if (pressed || !event.currentTarget || (event.pointerType === "touch" && !event.isPrimary)) return;
      pressed = { view: event.currentTarget, pointerId: event.pointerId };
      pointerDownRef.current = true;
    };
    const finish = () => {
      pressed = null;
      pointerDownRef.current = false;
      endDragStep();
    };
    const onUp = (event: PointerEvent) => {
      if (pressed && event.currentTarget === pressed.view && event.pointerId === pressed.pointerId) finish();
    };
    const onBlur = (event: FocusEvent) => {
      if (pressed && event.currentTarget === pressed.view) finish();
    };
    for (const view of windows) {
      view.addEventListener("pointerdown", onDown, true);
      view.addEventListener("pointerup", onUp, true);
      view.addEventListener("pointercancel", onUp, true);
      view.addEventListener("blur", onBlur);
    }
    return () => {
      for (const view of windows) {
        view.removeEventListener("pointerdown", onDown, true);
        view.removeEventListener("pointerup", onUp, true);
        view.removeEventListener("pointercancel", onUp, true);
        view.removeEventListener("blur", onBlur);
      }
      if (pressed) finish();
    };
  }, [views, endDragStep]);
  const hydratedProjectIdRef = useRef<string | null>(null);
  const hydratedMotionRef = useRef<ProjectMotion | null>(null);

  const commitMotionProjection = useCallback(
    (projection: MotionProjection): boolean => {
      if (hydratingRef.current) return false;
      const next = projection.sequences === motionRef.current.sequences ? projection : {
        ...projection,
        sequences: projection.sequences.map((item) => withRotaryApproaches(item, rotaryAxesRef.current)),
      };
      // 改序列（含删除序列时顺带从章节里拿掉）看动作编辑；只改节目列表看节目编排
      const sequencesChanged = next.sequences !== motionRef.current.sequences;
      const programsChanged = next.programs !== motionRef.current.programs;
      const allowed = sequencesChanged
        ? canEditRef.current
        : !programsChanged || canEditProgramRef.current;
      if (!allowed) {
        toast.error(sequencesChanged ? "没有「编辑动作序列」权限" : "没有「节目编排」权限", {
          id: EDIT_FORBIDDEN_TOAST_ID,
        });
        return false;
      }
      const result = updateCurrentDocument(
        (doc) => ({
          ...doc,
          motion: actionBuilderStateToMotion(
            { sequences: next.sequences, programs: next.programs },
            doc.motion,
          ),
        }),
        "motion",
      );
      if (!result.ok) {
        setLastPersistError(result.reason);
        return false;
      }
      setLastPersistError(null);
      motionRef.current = next;
      setAppliedSequences(next.sequences);
      setPrograms(next.programs);
      return true;
    },
    [updateCurrentDocument],
  );

  useEffect(() => {
    if (!currentProject?.document) {
      if (hydratedProjectIdRef.current !== null) {
        hydratedProjectIdRef.current = null;
        hydratedMotionRef.current = null;
        hydratingRef.current = true;
        motionRef.current = { sequences: [], programs: [] };
        setAppliedSequences([]);
        setSavedBatch(null);
        replaceDrafts(NO_DRAFTS);
        replaceTransition(null);
        clearEditorHistory();
        setPrograms([]);
        setTimelineObjects([]);
        setSelectedSequenceId(null);
        setSelection(null);
        setCursorMs(0);
        hydratingRef.current = false;
      }
      return;
    }

    const document = currentProject.document;
    const projectChanged = hydratedProjectIdRef.current !== currentProject.id;
    if (!projectChanged) {
      if (documentRevision.origin === "motion") {
        hydratedMotionRef.current = document.motion;
        return;
      }
      if (
        documentRevision.origin === "setup" &&
        hydratedMotionRef.current === document.motion
      ) {
        hydratingRef.current = true;
        const nextTimelineObjects = document.setup.controlledObjects.map((object) =>
          setupObjectToTimelineObject(object, document.setup.motors),
        );
        const objectIds = new Set(nextTimelineObjects.map((object) => object.id));
        setTimelineObjects(nextTimelineObjects);
        setSelectedObjectIds((prev) => {
          const next = prev.filter((id) => objectIds.has(id));
          return next.length === prev.length ? prev : next;
        });
        hydratedMotionRef.current = document.motion;
        hydratingRef.current = false;
        return;
      }
    }

    const names = Object.fromEntries(
      document.setup.controlledObjects.map((object) => [object.id, object.name]),
    );
    const bundle = hydrateMotionForActionBuilder(
      document.motion,
      names,
      document.setup.controlledObjects,
      document.setup.motors,
    );

    // 换工程，或动作数据在编辑器外被改了（搭建删物体、搭建撤销、AI、控制页改节目）：
    // 旧的撤销记录对不上了，清空
    if (projectChanged || document.motion !== hydratedMotionRef.current) clearEditorHistory();
    hydratingRef.current = true;
    motionRef.current = {
      sequences: bundle.sequences,
      programs: bundle.programs,
    };
    setAppliedSequences(bundle.sequences);
    // 换工程清空草稿；同一工程里序列被删（撤销、删物体等）时丢掉它的草稿
    if (projectChanged) {
      const { followers, stageView } = poseEdit.get();
      poseEdit.set({ ...EMPTY_POSE_EDIT, followers, stageView });
      setSavedBatch(null);
      replaceDrafts(NO_DRAFTS);
      replaceTransition(null);
    } else if (draftsRef.current.size > 0) {
      const ids = new Set(bundle.sequences.map((item) => item.id));
      const kept = [...draftsRef.current].filter(([id]) => ids.has(id));
      if (kept.length !== draftsRef.current.size) replaceDrafts(new Map(kept));
    }
    setPrograms(bundle.programs);
    setTimelineObjects(bundle.timelineObjects);
    setSelectedSequenceId((prev) =>
      bundle.sequences.some((item) => item.id === prev)
        ? prev
        : (bundle.sequences[0]?.id ?? null),
    );
    setSelectedObjectIds((prev) => {
      if (prev.length === 0) return prev;
      const objectIds = new Set(bundle.timelineObjects.map((object) => object.id));
      const next = prev.filter((id) => objectIds.has(id));
      return next.length === prev.length ? prev : next;
    });
    const active = transitionRef.current;
    setSelection((prev) => pruneSequenceSelection(active ? [active.sequence] : bundle.sequences, prev));
    if (projectChanged) setCursorMs(0);
    hydratedProjectIdRef.current = currentProject.id;
    hydratedMotionRef.current = document.motion;
    hydratingRef.current = false;
  }, [currentProject?.id, currentProject?.document, documentRevision, replaceDrafts, replaceTransition, transitionRef, clearEditorHistory]);

  useEffect(() => {
    const projectId = currentProject?.id;
    if (!projectId) return;

    return registerSequenceDraftRecovery({
      capture: (): SequenceDraftRecovery[] => {
        if (getCurrentDocument()?.meta.id !== projectId) return [];
        const before = openStepRef.current ? pendingStepRef.current : null;
        const drafts = before?.drafts ?? draftsRef.current;
        if (drafts.size === 0) return [];
        const applied = before?.applied ?? new Map(
          motionRef.current.sequences.map((item) => [item.id, item]),
        );
        return [...drafts].flatMap(([sequenceId, draft]) => {
          const base = applied.get(sequenceId);
          return base ? [{ sequenceId, base, draft }] : [];
        });
      },
      restore: (entries) => {
        const document = getCurrentDocument();
        if (document?.meta.id !== projectId) return;

        const applied = new Map(motionRef.current.sequences.map((item) => [item.id, item]));
        const restored = new Map<number, ActionSequenceConfig>();
        for (const entry of entries) {
          const base = applied.get(entry.sequenceId);
          if (!base || restored.has(entry.sequenceId) ||
            !areSemanticallyEqual(JSON.parse(JSON.stringify(base)), entry.base)) continue;
          try {
            assertActionSequenceStructure(entry.draft);
          } catch {
            continue;
          }
          const draft = entry.draft as ActionSequenceConfig;
          // 引用块含自己的内容，源序列删掉后仍可编辑。模型被移除的草稿保留给操作员修复。
          if (draft.id === entry.sequenceId) restored.set(draft.id, draft);
        }

        if (entries.length > restored.size) {
          toast.warning(`${entries.length - restored.size} 个动作草稿与当前工程不匹配`, {
            id: "action-draft-recovery-conflict",
          });
        }
        clearEditorHistory();
        replaceDrafts(restored.size > 0 ? restored : NO_DRAFTS, false);
        const firstRestored = restored.keys().next().value;
        if (firstRestored !== undefined) {
          setSelectedSequenceId((previous) =>
            previous !== null && restored.has(previous) ? previous : firstRestored,
          );
          setSelection(null);
          setCursorMs(0);
        }
      },
    });
  }, [
    currentProject?.id,
    currentProject?.folderName,
    documentRevision,
    getCurrentDocument,
    registerSequenceDraftRecovery,
    replaceDrafts,
    clearEditorHistory,
  ]);

  /** 当前工程的物体，按时间轴轨道顺序 */
  const projectClipboardObjects = useCallback(
    (): ClipboardObject[] =>
      (currentProject?.document?.setup.controlledObjects ?? []).map((object) => ({
        id: object.id,
        name: object.name,
        controlType: object.controlType,
      })),
    [currentProject?.document],
  );

  const describeClipboardObjects = useCallback(
    (objectIds: Iterable<number>): ClipboardObject[] => {
      const known = projectClipboardObjects();
      const order = new Map(known.map((object, index) => [object.id, index]));
      return [...new Set(objectIds)]
        .map(
          (id) =>
            known.find((object) => object.id === id) ?? { id, name: `物体 ${id}`, controlType: -1 },
        )
        .sort(
          (left, right) =>
            (order.get(left.id) ?? Number.MAX_SAFE_INTEGER) -
            (order.get(right.id) ?? Number.MAX_SAFE_INTEGER),
        );
    },
    [projectClipboardObjects],
  );

  const getTimelineObject = useCallback(
    (objectId: number): TimelineControlledObject | undefined =>
      timelineObjects.find((object) => object.id === objectId),
    [timelineObjects],
  );

  const sequence = useMemo(
    () => transition?.sequence ?? sequences.find((item) => item.id === librarySequenceId) ?? null,
    [sequences, librarySequenceId, transition],
  );

  useEffect(() => {
    if (isDraggingTimeline) return;
    const document = currentProject?.document;
    if (!sequence || !document) {
      setSequenceIssues([]);
      return;
    }
    try {
      setSequenceIssues(validateAuthoredSequence(sequence, document, readBasePoses(true)));
    } catch {
      setSequenceIssues([]);
    }
  }, [sequence, currentProject?.document, isDraggingTimeline, readBasePoses]);

  const dockMode = useMemo((): EditorDockMode => {
    if (sequence) return "sequence";
    return "empty";
  }, [sequence]);

  const contextSelection = useMemo((): ContextSelection | null => {
    if (selectedBlockId) return { kind: "block", blockId: selectedBlockId };
    if (selectedObjectIds.length === 1) return { kind: "object", objectId: selectedObjectIds[0] };
    if (selectedSequenceId !== null) return { kind: "sequence", sequenceId: selectedSequenceId };
    return null;
  }, [selectedBlockId, selectedObjectIds, selectedSequenceId]);

  const commitSequences = useCallback(
    (nextSequences: ActionSequenceConfig[]): boolean =>
      commitMotionProjection({ ...motionRef.current, sequences: nextSequences }),
    [commitMotionProjection],
  );

  /** 序列内容的编辑只改草稿；改回和已保存的一样时草稿自动消失 */
  const updateSelectedSequence = useCallback(
    (updater: (current: ActionSequenceConfig) => ActionSequenceConfig | null, segmentEdit = false): boolean => {
      // 过渡编辑（通道或双选）只允许修改两端之间的曲线，不提供任何写入来源位姿的入口。
      const channel = transitionRef.current?.channel;
      if (selectedSequenceId === null ||
        (channel ? selectedSequenceId !== TRANSITION_EDIT_ID || !segmentEdit || !canEditTransition(channel) : !canEditRef.current)) return false;
      const applied = selectedSequenceId === TRANSITION_EDIT_ID
        ? transitionRef.current?.sequence
        : motionRef.current.sequences.find((item) => item.id === selectedSequenceId);
      if (!applied) return false;
      const current = draftsRef.current.get(selectedSequenceId) ?? applied;
      const next = updater(current);
      if (next === null || next === current) return false;
      // 过渡编辑只改曲线，端点已按短弧展开，不用再补
      const reconciled = reconcileSequenceLoop(
        selectedSequenceId === TRANSITION_EDIT_ID ? next : withRotaryApproaches(next, rotaryAxesRef.current),
      );
      recordEditorStep(() => {
        if (selectedSequenceId === TRANSITION_EDIT_ID) {
          editTransition(reconciled, pendingStepRef.current);
        } else {
          setDraft(selectedSequenceId, sameSequence(reconciled, applied) ? null : reconciled);
        }
      });
      return true;
    },
    [selectedSequenceId, setDraft, recordEditorStep, transitionRef, editTransition, canEditTransition],
  );

  const applySequenceEdit = useCallback(
    (edit: (current: ActionSequenceConfig) => EditResult, segmentEdit = false): boolean =>
      updateSelectedSequence((current) => {
        const result = edit(current);
        return result.ok ? result.sequence : null;
      }, segmentEdit),
    [updateSelectedSequence],
  );

  // 换序、增删条目会断开相邻两条，已调整的过渡随之丢弃。提示结果并可撤销，函数在撤销定义后接上。
  const announceDroppedTransitionsRef = useRef<(count: number) => void>(() => {});
  const updatePrograms = useCallback(
    (updater: (current: ProgramNode[]) => ProgramNode[]): boolean => {
      const updated = updater(motionRef.current.programs);
      const nextPrograms = reconcileProgramTransitions(updated);
      const saved = recordEditorStep(() =>
        commitMotionProjection({ ...motionRef.current, programs: nextPrograms }),
      );
      const dropped = countChannelTransitions(updated) - countChannelTransitions(nextPrograms);
      if (saved && dropped > 0) announceDroppedTransitionsRef.current(dropped);
      return saved;
    },
    [commitMotionProjection, recordEditorStep],
  );

  // 过渡有未保存（双选：未生成）的修改时，切换序列、通道或双选引用前先确认，确认后再执行原来的操作
  const [transitionLeave, setTransitionLeave] = useState<{ proceed: () => void } | null>(null);
  const guardTransitionLeave = useCallback((proceed: () => void): boolean => {
    const active = transitionRef.current;
    if (!active?.channel || active.past.length === 0 || !channelTransitionsChanged(active.channel)) return false;
    setTransitionLeave({ proceed });
    return true;
  }, [transitionRef]);

  const selectSequence = useCallback((sequenceId: number | null) => {
    replaceTransition(null);
    setSelectedSequenceId(sequenceId);
    setSelection(null);
    setSequenceMissingHint(false);
    setCursorMs(0);
  }, [replaceTransition]);

  const handleSequenceSelect = useCallback((sequenceId: number | null) => {
    if (!guardTransitionLeave(() => selectSequence(sequenceId))) selectSequence(sequenceId);
  }, [guardTransitionLeave, selectSequence]);

  const handleSelectionChange = useCallback((next: SequenceSelection) => {
    setSelection(next);
    // 手动控制（「当前位置」打开）是联机编辑：选块和清空选择都留在这个 tab，
    // 选中的位姿成为 GO 目标；其它 tab 选块时显示属性。
    setActiveRightTab((tab) => (tab === "manual" ? tab : "selection"));
    setSequenceMissingHint(false);
  }, []);

  // Picking objects keeps the manual-control tab: it acts on the selection.
  const handleObjectSelect = useCallback((objectId: number) => {
    setSelectedObjectIds([objectId]);
    setSelection(null);
    setActiveRightTab((tab) => (tab === "manual" ? tab : "selection"));
    setSequenceMissingHint(false);
  }, []);

  /**
   * 轨道上点块时物体选中跟着块走：只改物体，不清块的选中。
   * 全局选中随后同步回来时（ActionBuilderSelectionSync → handleObjectsSelect）认出是这一次，不清块。
   */
  const followedObjectsKeyRef = useRef<string | null>(null);
  const handleObjectsFollow = useCallback((objectIds: number[]) => {
    followedObjectsKeyRef.current = objectFollowKey(objectIds);
    setSelectedObjectIds(objectIds);
  }, []);

  // 换人时位姿选中会先清一下：记住最近一次选中的块，时刻才不会丢
  const lastBlockIdsRef = useRef<string[]>([]);
  if (selection !== null) lastBlockIdsRef.current = selectionBlockIds(selection);
  const blockIdsForRef = useRef<(objectIds: readonly number[]) => string[]>(() => []);
  /** 换人不换时刻：原来选着哪几下，这几台就选哪几下；没有就按游标 */
  blockIdsForRef.current = (objectIds) =>
    sequence && !transition ? sameMomentsFor(sequence, lastBlockIdsRef.current, cursorMs, objectIds) : [];

  const [posePreviewState, setPosePreview] = useState<PosePreviewSession | null>(null);
  /** 换人后选中这几块。游标会跟到它们的时刻，正在 3D 里改的不因此丢掉 */
  const selectPickedBlocks = useCallback((blockIds: readonly string[]) => {
    const next = selectionFromBlockIds(blockIds);
    setSelection(next);
    setPosePreview((current) => {
      const followMs = current && selectedPosesTimeMs(current.sequence, next);
      if (!current || followMs === null || current.cursorsMs.includes(clampCursorMs(followMs))) return current;
      return { ...current, cursorsMs: [...current.cursorsMs, clampCursorMs(followMs)] };
    });
  }, []);

  const handleObjectsSelect = useCallback((objectIds: number[]) => {
    const followed = followedObjectsKeyRef.current === objectFollowKey(objectIds);
    followedObjectsKeyRef.current = null;
    if (followed) return;
    setSelectedObjectIds((prev) => {
      if (prev.length === objectIds.length && prev.every((id, index) => id === objectIds[index])) {
        return prev;
      }
      return objectIds;
    });
    selectPickedBlocks(blockIdsForRef.current(objectIds));
    setActiveRightTab((tab) => (tab === "manual" ? tab : "selection"));
    setSequenceMissingHint(false);
  }, [selectPickedBlocks]);

  // 从时间轴以外跳游标（3D 里）时让时间轴把游标移进视野：每次要求加一
  const [cursorRevealRequestId, setCursorRevealRequestId] = useState(0);
  const handleCursorChange = useCallback((ms: number, options?: { reveal?: boolean }) => {
    setInspectedResult(null);
    setCursorMs(clampCursorMs(ms));
    if (options?.reveal) setCursorRevealRequestId((id) => id + 1);
  }, []);

  const handlePlaybackCursorChange = useCallback((ms: number) => {
    setInspectedResult(null);
    setCursorMs(Math.max(0, ms));
  }, []);

  // 时间轴在播放：联机时影子不跟着游标走（停下再跟）
  const [timelinePlaying, setTimelinePlaying] = useState(false);

  const previewDrag = useRef<{ before: PosePreviewSession | null } | null>(null);
  const acceptsPosePreview = Boolean(sequence && !transition?.channel && !liveMode && !timelinePlaying && can("action.edit"));
  const isCurrentPosePreview = useCallback(
    (preview: PosePreviewSession | null) =>
      acceptsPosePreview && preview !== null && preview.sequence === sequence && preview.cursorsMs.includes(cursorMs),
    [acceptsPosePreview, sequence, cursorMs],
  );
  const posePreview = isCurrentPosePreview(posePreviewState) ? posePreviewState : null;

  const clearPosePreview = useCallback(() => {
    previewDrag.current = null;
    setPosePreview(null);
  }, []);

  useEffect(() => {
    if (posePreviewState && !posePreview) clearPosePreview();
  }, [posePreviewState, posePreview, clearPosePreview]);

  const handlePosePreviewDragStart = useCallback((values: ReadonlyMap<number, VirtualAxisValues>) => {
    if (!sequence || !acceptsPosePreview || values.size === 0) return false;
    previewDrag.current = { before: posePreview };
    const nextValues = new Map(posePreview?.values);
    const startingValues = new Map(posePreview?.startingValues);
    const targets = new Map(posePreview?.targets);
    const inView = poseTargetsInView(sequence, selection, [...values.keys()], cursorMs);
    for (const [id, value] of values) {
      if (nextValues.has(id)) continue;
      nextValues.set(id, value);
      startingValues.set(id, value);
      targets.set(id, inView.get(id)!);
    }
    setPosePreview({
      sequence,
      activeObjectIds: [...values.keys()],
      values: nextValues,
      startingValues,
      targets,
      cursorsMs: posePreview?.cursorsMs ?? [cursorMs],
    });
    return true;
  }, [sequence, selection, acceptsPosePreview, posePreview, cursorMs]);

  const updatePosePreview = useCallback((
    updatesFor: (preview: PosePreviewSession) => readonly PoseHandleDragUpdate[],
  ) => {
    setPosePreview((current) => {
      if (!current || !isCurrentPosePreview(current)) return current;
      const values = new Map(current.values);
      let changed = false;
      for (const update of updatesFor(current)) {
        const previous = values.get(update.objectId);
        const object = getTimelineObject(update.objectId);
        if (!previous || !object) continue;
        const next = { ...previous };
        for (const axis of object.enabledAxes ?? VIRTUAL_AXIS_IDS) {
          const value = update.values[axis];
          if (value === undefined || !Number.isFinite(value)) continue;
          const target = roundProjectCoordinate(value);
          const range = object.rangeByAxis?.[axis];
          const clamped = clampNumeric(target, range?.min, range?.max);
          if (!Number.isFinite(clamped) || clamped === previous[axis]) continue;
          next[axis] = clamped;
          changed = true;
        }
        values.set(update.objectId, next);
      }
      return changed ? { ...current, values } : current;
    });
  }, [isCurrentPosePreview, getTimelineObject]);

  const handlePosePreviewDrag = useCallback((updates: readonly PoseHandleDragUpdate[]) => {
    if (previewDrag.current) {
      updatePosePreview(
        (preview) => updates.filter(({ objectId }) => preview.activeObjectIds.includes(objectId)),
      );
    }
  }, [updatePosePreview]);

  const handlePosePreviewDragEnd = useCallback((commit: boolean) => {
    const drag = previewDrag.current;
    previewDrag.current = null;
    if (drag && !commit) {
      setPosePreview((current) => isCurrentPosePreview(current) ? drag.before : current);
    }
  }, [isCurrentPosePreview]);

  const handlePreviewPoseAxisWrite = useCallback((write: PoseAxisWrite) => {
    updatePosePreview((preview) => preview.activeObjectIds.flatMap((objectId) => {
      const current = preview.values.get(objectId)?.[write.axis] ?? 0;
      const object = getTimelineObject(objectId);
      const target = axisWriteTarget(write, objectId, current, object?.liftSign, object?.rotary?.sign);
      if (target === null) return [];
      // 试改的转动轴存连续的角度，填进来的 0–360° 换成离现在最近的那一圈
      const value = write.mode === "abs" && object?.rotary?.axis === write.axis
        ? current + shortestTurn(current, target)
        : target;
      return [{ objectId, values: { [write.axis]: value } }];
    }));
  }, [updatePosePreview, getTimelineObject]);

  const setup = currentProject?.document?.setup;
  const projectKey = currentProject?.id;
  const collisionSource = useMemo<CollisionSource | null>(() =>
    setup && projectKey ? { setup, projectKey, readBasePoses, dragging: isDraggingTimeline || isScrubbing,
      savedBatch: savedBatch?.projectKey === projectKey ? savedBatch : null } : null,
  [setup, projectKey, readBasePoses, isDraggingTimeline, isScrubbing, savedBatch]);
  const collisionPreview = collisionResult?.sequence === sequence && collisionResult.setup === setup && !isDraggingTimeline
    ? collisionResult : null;
  const collisionObjectIds = useMemo(() =>
    collisionPreview && !liveMode ? collisionIdsAt(collisionPreview.times, cursorMs) : [],
  [collisionPreview, cursorMs, liveMode]);
  const inspectingCollision = collisionPreview !== null && inspectedResult === collisionPreview;
  const handleLocateCollision = useCallback((ms: number) => {
    setInspectedResult(collisionPreview);
    setActiveRightTab("selection");
    setSelection(null);
    // 报告里的首次接触可能在两个吸附刻度之间。
    setCursorMs(ms);
    setCursorRevealRequestId((id) => id + 1);
  }, [collisionPreview]);

  const sequenceEditOptions = useMemo<SequenceEditOptions>(
    () => ({
      minAccelTimeByObject: (objectId) => getTimelineObject(objectId)?.minAccelTimeByAxis,
      estimateRefs: (authored, selected) => {
        if (!setup) return null;
        const result = estimateSequenceRefs(authored, setup, readBasePoses(true), selected);
        return result.status === "ready" ? result.sequence : null;
      },
    }),
    [getTimelineObject, readBasePoses, setup],
  );

  const handleInsertTimelineBlock = useCallback(
    (block: TimelineBlock): boolean => {
      let failure: SequenceEditError | null = null;
      const ok = applySequenceEdit((current) => {
        const result = insertTimelineBlock(current, block, sequenceEditOptions);
        failure = result.ok ? null : result.reason;
        return result;
      });
      const message = failure ? INSERT_ERROR_MESSAGE[failure as SequenceEditError] : undefined;
      if (message) toast.warning(message);
      return ok;
    },
    [applySequenceEdit, sequenceEditOptions],
  );

  const handleReplaceTimelineBlock = useCallback(
    (block: TimelineBlock): boolean =>
      applySequenceEdit((current) => replaceTimelineBlock(current, block, sequenceEditOptions)),
    [applySequenceEdit, sequenceEditOptions],
  );

  const poseObjectInfo = useCallback(
    (objectId: number) => {
      const object = getTimelineObject(objectId);
      if (object === undefined) return undefined;
      return {
        enabledAxes: object.enabledAxes,
        rangeByAxis: object.rangeByAxis,
        liftSign: object.liftSign,
        turnSign: object.rotary?.sign,
      };
    },
    [getTimelineObject],
  );

  const handleApplyPoseAxisWrite = useCallback(
    (blockIds: readonly string[], write: PoseAxisWrite): boolean =>
      applySequenceEdit((current) =>
        applyPoseAxisWrite(current, blockIds, write, {
          ...sequenceEditOptions,
          objectInfo: poseObjectInfo,
        }),
      ),
    [applySequenceEdit, poseObjectInfo, sequenceEditOptions],
  );

  const batchOriginRef = useRef<ActionSequenceConfig | null>(null);
  const handleBatchEdit = useCallback(
    (edit: (current: ActionSequenceConfig) => BatchResult, { live = false }: { live?: boolean } = {}): BatchResult => {
      let outcome: BatchResult = { ok: false, reason: "missing-block" };
      if (live) beginDragStep();
      updateSelectedSequence((current) => {
        const origin = live ? (batchOriginRef.current ??= current) : current;
        outcome = edit(origin);
        if (!outcome.ok) return null;
        // 拖回原样就还是原来那一份，不留撤销步
        return sameSequence(outcome.sequence, origin) ? origin : finalizeSequenceSegments(outcome.sequence, sequenceEditOptions);
      });
      return outcome;
    },
    [updateSelectedSequence, sequenceEditOptions, beginDragStep],
  );
  const handleBatchEditEnd = useCallback(() => {
    batchOriginRef.current = null;
    endDragStep();
  }, [endDragStep]);

  /** 曲线上拖位姿的值：所选位姿这根轴都加同样的增量，增量相对拖动开始，松手前不跑校验 */
  const handleDragPoseAxis = useCallback(
    (blockIds: readonly string[], axis: VirtualAxisId, deltaValue: number) => {
      beginDragStep();
      updateSelectedSequence((current) => {
        const origin = poseDragOriginRef.current ?? current;
        if (poseDragOriginRef.current === null) poseDragOriginRef.current = current;
        const result = applyPoseAxisWrite(
          origin,
          blockIds,
          { mode: "rel", axis, value: deltaValue },
          { ...sequenceEditOptions, objectInfo: poseObjectInfo },
        );
        return result.ok ? result.sequence : null;
      });
    },
    [updateSelectedSequence, poseObjectInfo, sequenceEditOptions, beginDragStep],
  );

  const handleDragPoseAxisEnd = useCallback(() => {
    poseDragOriginRef.current = null;
    endDragStep();
  }, [endDragStep]);

  /** 取当前：把物体的实时位置写进选中位姿里设定了值的轴 */
  const handleUpdatePosesFromLive = useCallback(
    (blockIds: readonly string[], liveFor: (objectId: number) => VirtualAxisValues | null) => {
      let updated = 0;
      let failed = false;
      const committed = applySequenceEdit((current) => {
        const result = updatePosesFromLive(current, blockIds, liveFor, {
          ...sequenceEditOptions,
          objectInfo: poseObjectInfo,
        });
        if (!result.ok) {
          failed = true;
          return result;
        }
        updated = changedPoseIds(current, result.sequence, blockIds).length;
        return result;
      });
      if (failed) {
        toast.error("位姿写入失败");
        return;
      }
      if (committed) {
        toast.success(`已用当前位置更新 ${updated} 个位姿`);
        return;
      }
      if (updated === 0) toast.info("位姿已和当前位置一致");
    },
    [applySequenceEdit, poseObjectInfo, sequenceEditOptions],
  );

  /** 拖动态预设边缘时连续调用；松手由 handleBatchEditEnd 结束，整次拖动记一步 */
  const handleResizeDynamicPreset = useCallback(
    (blockId: string, startMs: number, endMs: number): boolean => {
      beginDragStep();
      return applySequenceEdit((current) =>
        resizeDynamicPreset(current, blockId, startMs, endMs, sequenceEditOptions),
      );
    },
    [applySequenceEdit, sequenceEditOptions, beginDragStep],
  );

  const getTransitionDefaults = useCallback(
    (resolved: ResolvedActionSequence, objectId: number) => {
      const object = setup?.controlledObjects.find((item) => item.id === objectId);
      if (!setup || !object || !canSetTransitionDefaults(resolved, object)) return null;
      return transitionDefaultsFor(object, setup.motors);
    },
    [setup],
  );

  const handleTransitionDefaultsChange = useCallback(
    (objectId: number, value: TransitionDefaults | undefined) =>
      updateSelectedSequence((current) => {
        if (value) {
          const rates = getTransitionDefaults(resolveActionSequence(current), objectId);
          if (!rates || !(value.speed > 0 && value.speed <= rates.limits.speed &&
            value.acceleration > 0 && value.acceleration <= rates.limits.acceleration)) return null;
        }
        return withTransitionDefaults(current, objectId, value);
      }),
    [getTransitionDefaults, updateSelectedSequence],
  );

  const handleMoveRatesChange = useCallback(
    (blockId: string, rates: NonNullable<PoseBlock["moveRates"]>) =>
      updateSelectedSequence((current) => withMoveRates(current, blockId, rates)),
    [updateSelectedSequence],
  );

  const handleUpdateSegmentSettings = useCallback(
    (fromRef: string, toRef: string, settings: MotionSegmentSettings) => {
      updateSelectedSequence((current) => updateSegmentSettings(current, fromRef, toRef, settings), true);
    },
    [updateSelectedSequence],
  );

  const handleWriteSegmentProfiles = useCallback(
    (writes: readonly SegmentProfileWrite[]): boolean =>
      updateSelectedSequence((current) => writeSegmentProfiles(current, writes), true),
    [updateSelectedSequence],
  );

  const handleRetimeSegmentCurves = useCallback(
    (writes: readonly SegmentRetimeWrite[]): boolean => {
      let failure: SequenceEditError | null = null;
      const ok = applySequenceEdit((current) => {
        const changes = transitionRef.current?.channel ? channelDurationWrites(current, writes, getTimelineObject) : writes;
        const result = retimeSegmentCurves(current, changes, sequenceEditOptions);
        if (!result.ok) failure = result.reason;
        return result;
      }, true);
      if (failure) {
        toast.warning(RETIME_ERROR_MESSAGE[failure as SequenceEditError] ?? "无法按这个速度修改");
      }
      return ok;
    },
    [applySequenceEdit, sequenceEditOptions, getTimelineObject, transitionRef],
  );

  /** 位姿某轴的经过速度：跟前段 / 跟后段，null 改回自动；带 profileWrite 时同一步改那段曲线 */
  const handleSetPassSpeedMode = useCallback(
    (
      blockId: string,
      axis: VirtualAxisId,
      mode: PassSpeedMode | null,
      profileWrite?: SegmentProfileWrite,
    ): boolean => applySequenceEdit((current) => setPassSpeedMode(current, blockId, axis, mode, profileWrite)),
    [applySequenceEdit],
  );

  /**
   * 在游标处插入变速点：给的区间里游标在中间的都切开（曲线不变），切完选中后半段，
   * 接着改它的匀速或时长就是加速、减速
   */
  const handleInsertSpeedPoints = useCallback(
    (segmentKeys: readonly string[]): boolean => {
      const atMs = cursorMs;
      const inserted: string[] = [];
      const refusals: Array<Extract<SpeedPointResult, { ok: false }> & { objectId?: number }> = [];
      let current: ActionSequenceConfig | null = null;
      const ok = updateSelectedSequence((sequenceNow) => {
        let next = sequenceNow;
        for (const key of segmentKeys) {
          const objectId = resolveActionSequence(next).segments.find((item) => item.key === key)?.objectId;
          const result = insertSpeedPoint(next, key, atMs, sequenceEditOptions);
          if (!result.ok) {
            refusals.push({ ...result, objectId });
            continue;
          }
          next = result.sequence;
          inserted.push(result.blockId);
        }
        current = next;
        return inserted.length > 0 ? next : null;
      });
      const nameOf = (objectId?: number) =>
        objectId === undefined ? "" : `「${getTimelineObject(objectId)?.name ?? `模型 ${objectId}`}」`;
      const refusalText = (refusal: (typeof refusals)[number]) =>
        refusal.reason === "not-in-cruise"
          ? `${nameOf(refusal.objectId)}游标在${refusal.axis ? ` ${refusal.axis.toUpperCase()} ` : ""}的加减速里，挪到匀速段再插入变速点`
          : refusal.reason === "outside-segment"
            ? "游标不在选中的区间中间"
            : `${nameOf(refusal.objectId)}插入变速点会和已有的动作冲突`;
      if (!ok || inserted.length === 0) {
        toast.warning(refusals[0] ? refusalText(refusals[0]) : "没有插入变速点");
        return false;
      }
      if (refusals.length > 0) toast.warning(`${refusals.length} 段没有插入：${refusalText(refusals[0]!)}`);
      // 选中后半段（新位姿到原来的终点），属性里直接改它
      const resolvedNext = current ? resolveActionSequence(current) : null;
      const secondHalves = inserted.flatMap((blockId) => {
        const segment = resolvedNext?.segments.find((item) => item.fromRef === blockId);
        return segment && resolvedNext ? segmentEndpointBlockIds(resolvedNext, segment) : [blockId];
      });
      handleSelectionChange(selectionFromBlockIds(secondHalves, "segments"));
      return true;
    },
    [cursorMs, updateSelectedSequence, sequenceEditOptions, getTimelineObject, handleSelectionChange],
  );

  /** 整体缩放没缩成的提示：哪台、哪个时刻、什么原因 */
  const scaleRefusalMessage = useCallback(
    (refusal: Extract<ScaleBlocksResult, { ok: false }>): string => {
      const name =
        refusal.objectId === undefined
          ? ""
          : `「${getTimelineObject(refusal.objectId)?.name ?? `模型 ${refusal.objectId}`}」`;
      const at = refusal.atMs === undefined ? "" : `${formatTime(refusal.atMs)} s 处`;
      return `${name}${at}${SCALE_REFUSAL_TEXT[refusal.reason]}，没有缩放`;
    },
    [getTimelineObject],
  );

  const scaleOriginRef = useRef<ActionSequenceConfig | null>(null);
  const scaleFailureRef = useRef<string | null>(null);
  /**
   * 整体缩放：live 是在时间轴上拖选区右边，每次都从拖动开始时的序列算，松手 handleScaleTimelineBlocksEnd
   * 记成一步，最后一下没缩成时那时再提示；右键菜单里一次改完，改不了直接提示
   */
  const handleScaleTimelineBlocks = useCallback(
    (request: ScaleBlocksRequest, live = false): boolean => {
      if (live) {
        beginDragStep();
      }
      let refusal: Extract<ScaleBlocksResult, { ok: false }> | null = null;
      const ok = updateSelectedSequence((current) => {
        if (live && scaleOriginRef.current === null) scaleOriginRef.current = current;
        const origin = live ? (scaleOriginRef.current ?? current) : current;
        const result = scaleTimelineBlocks(origin, request, sequenceEditOptions);
        if (!result.ok) {
          refusal = result;
          return null;
        }
        return result.sequence;
      });
      const message = refusal ? scaleRefusalMessage(refusal) : null;
      if (live) scaleFailureRef.current = message;
      else if (message) toast.warning(message);
      return ok;
    },
    [updateSelectedSequence, sequenceEditOptions, beginDragStep, scaleRefusalMessage],
  );

  const handleScaleTimelineBlocksEnd = useCallback(() => {
    scaleOriginRef.current = null;
    endDragStep();
    if (scaleFailureRef.current) toast.warning(scaleFailureRef.current);
    scaleFailureRef.current = null;
  }, [endDragStep]);

  /** 跑一次对齐编辑：改不了时提示原因，没东西要挪时提示 alreadyText */
  const runAlignEdit = useCallback(
    (align: (current: ActionSequenceConfig) => AlignSegmentsResult, alreadyText: string): boolean => {
      let failure: Extract<AlignSegmentsResult, { ok: false }> | null = null;
      let moved = 0;
      const ok = updateSelectedSequence((current) => {
        const result = align(current);
        if (!result.ok) {
          failure = result;
          return null;
        }
        moved = result.movedObjectIds.length;
        return moved > 0 ? result.sequence : null;
      });
      const refused = failure as Extract<AlignSegmentsResult, { ok: false }> | null;
      if (refused?.reason === "crosses-previous") {
        const name = getTimelineObject(refused.objectId ?? -1)?.name ?? `模型 ${refused.objectId}`;
        toast.warning(`「${name}」往前会碰到它前一个动作，没有对齐`);
      } else if (refused) {
        toast.warning(ALIGN_ERROR_MESSAGE[refused.reason] ?? "无法对齐");
      } else if (moved === 0) {
        toast.info(alreadyText);
      }
      return ok;
    },
    [updateSelectedSequence, getTimelineObject],
  );

  const handleAlignSegments = useCallback(
    (segmentKeys: readonly string[], edge: SegmentAlignEdge, target: "cursor" | "extreme"): boolean =>
      runAlignEdit(
        (current) =>
          alignMotionSegments(
            current,
            segmentKeys,
            edge,
            target === "cursor" ? { kind: "time", atMs: cursorMs } : { kind: "extreme" },
            sequenceEditOptions,
          ),
        edge === "start" ? "已经是同时启动" : "已经是同时到达",
      ),
    [runAlignEdit, cursorMs, sequenceEditOptions],
  );

  const [phaseInputMode, setPhaseInputMode] = useState<PhaseInputMode>("time");
  // 时间轴看轨道还是曲线、曲线看哪根轴、看位置还是速度：离开动作页再回来也保持
  const [timelineViewMode, setTimelineViewMode] = useState<TimelineViewMode>("tracks");
  const [curveAxis, setCurveAxis] = useState<VirtualAxisId>("v1");
  const [curveGraph, setCurveGraph] = useState<CurveGraph>("position");
  // 轨道视图只选一个物体时铺它的曲线做底图，默认开
  const [curveUnderlay, setCurveUnderlay] = useState(true);
  const [poseCursorFollow, setPoseCursorFollow] = useState(true);

  const handleTrajectoryModeChange = useCallback(
    (trajectoryMode: TrajectoryMode) => {
      updateSelectedSequence((current) => ({ ...current, trajectoryMode }));
    },
    [updateSelectedSequence],
  );

  const handleLoopChange = useCallback(
    (loop: boolean) => {
      updateSelectedSequence((current) => {
        if (loop && !actionSequencePathIsClosed(current)) return current;
        if (!loop && current.loop !== true) return current;
        return { ...current, loop };
      });
    },
    [updateSelectedSequence],
  );

  const handleBlockDelete = useCallback(
    (blockIds?: string | string[]) => {
      const ids = typeof blockIds === "string" ? [blockIds] : (blockIds ?? selectedBlockIds);
      if (ids.length === 0) return;
      const deletedIds = new Set(ids);
      if (!updateSelectedSequence((current) => deleteTimelineBlocks(current, ids, sequenceEditOptions)))
        return;
      setSelection((current) => {
        const remaining = selectionBlockIds(current).filter((id) => !deletedIds.has(id));
        if (remaining.length === 0) return null;
        if (remaining.length === 1) {
          const blockId = remaining[0];
          return blockId === undefined ? null : { kind: "block", blockId };
        }
        return { kind: "multi-block", blockIds: remaining };
      });
    },
    [selectedBlockIds, updateSelectedSequence, sequenceEditOptions],
  );

  /** 在指定时刻（默认播放头）加标记并选中它，返回新标记的 id */
  const handleAddMarker = useCallback(
    (atMs?: number): string | null => {
      let markerId: string | null = null;
      const committed = updateSelectedSequence((current) => {
        markerId = newMarkerId(current.markers ?? []);
        return addMarker(current, { id: markerId, atMs: atMs ?? cursorMs });
      });
      if (!committed || markerId === null) return null;
      setSelection({ kind: "markers", markerIds: [markerId] });
      setActiveRightTab((tab) => (tab === "manual" ? tab : "selection"));
      return markerId;
    },
    [cursorMs, updateSelectedSequence],
  );

  const handleRenameMarker = useCallback(
    (markerId: string, name: string): boolean =>
      updateSelectedSequence((current) => renameMarker(current, markerId, name)),
    [updateSelectedSequence],
  );

  const handleSetMarkerTime = useCallback(
    (markerId: string, atMs: number): boolean =>
      updateSelectedSequence((current) => setMarkerTime(current, markerId, atMs)),
    [updateSelectedSequence],
  );

  /** 拖标记：相对拖动开始时的序列平移，松手前都算一次编辑 */
  const handleShiftMarkers = useCallback(
    (markerIds: readonly string[], deltaMs: number) => {
      beginDragStep();
      updateSelectedSequence((current) => {
        const origin = markerShiftOriginRef.current ?? current;
        if (markerShiftOriginRef.current === null) markerShiftOriginRef.current = current;
        return shiftMarkers(origin, markerIds, deltaMs);
      });
    },
    [updateSelectedSequence, beginDragStep],
  );

  const handleShiftMarkersEnd = useCallback(() => {
    markerShiftOriginRef.current = null;
    endDragStep();
  }, [endDragStep]);

  const handleDeleteMarkers = useCallback(
    (markerIds?: readonly string[]) => {
      const ids = markerIds ?? selectionMarkerIds(selection);
      if (ids.length === 0) return;
      if (!updateSelectedSequence((current) => deleteMarkers(current, ids))) return;
      setSelection((current) => {
        const remaining = selectionMarkerIds(current).filter((id) => !ids.includes(id));
        if (current?.kind !== "markers") return current;
        return remaining.length === 0 ? null : { kind: "markers", markerIds: remaining };
      });
    },
    [selection, updateSelectedSequence],
  );

  const handleExplodePresets = useCallback(
    (blockIds?: readonly string[]) => {
      const ids = blockIds ?? selectedBlockIds;
      let createdIds: string[] = [];
      const committed = applySequenceEdit((current) => {
        const result = explodePresetBlocks(current, ids, sequenceEditOptions);
        if (result.ok) createdIds = result.createdIds;
        return result;
      });
      if (!committed) {
        toast.warning("预设无法拆解");
        return;
      }
      setSelection(selectionFromBlockIds(createdIds));
      toast.success(`已拆成 ${createdIds.length} 个位姿`);
    },
    [applySequenceEdit, selectedBlockIds, sequenceEditOptions],
  );

  /** 展开引用：换成里面的块（和源序列不再关联）；不传时展开选中的引用 */
  const handleExplodeSequenceRefs = useCallback(
    (blockIds?: readonly string[]) => {
      const ids = blockIds ?? selectedBlockIds;
      let before: ActionSequenceConfig | null = null;
      let after: ActionSequenceConfig | null = null;
      const committed = applySequenceEdit((current) => {
        const result = explodeSequenceRefs(current, ids, sequenceEditOptions);
        before = current;
        if (result.ok) after = result.sequence;
        return result;
      });
      if (!committed || !before || !after) {
        toast.warning("引用无法展开");
        return;
      }
      const kept = new Set((before as ActionSequenceConfig).blocks.map((block) => block.id));
      const created = (after as ActionSequenceConfig).blocks.filter((block) => !kept.has(block.id)).map((block) => block.id);
      setSelection(selectionFromBlockIds(created));
      toast.success(`已展开成 ${created.length} 个块，和原序列不再关联`);
    },
    [applySequenceEdit, selectedBlockIds, sequenceEditOptions],
  );

  /**
   * 在游标处（或 atMs）引用另一条序列：用它已保存的版本；位置不一样时前面自动加过渡，
   * 后面的块和标记往后让。绕回自己的不让引用
   */
  const handleInsertSequenceRef = useCallback(
    (sourceId: number, atMs: number = cursorMs): boolean => {
      if (selectedSequenceId === null) return false;
      const library = new Map(motionRef.current.sequences.map((item) => [item.id, item]));
      const source = library.get(sourceId);
      const current = selectedSequenceId === TRANSITION_EDIT_ID
        ? transitionRef.current?.sequence
        : draftsRef.current.get(selectedSequenceId) ?? library.get(selectedSequenceId);
      if (!source || !current) return false;
      if (wouldCreateRefCycle(selectedSequenceId, source, library)) {
        toast.warning(
          sourceId === selectedSequenceId
            ? "不能引用自己"
            : `「${source.name}」里已经用到了「${current.name}」，不能再引用回去`,
        );
        return false;
      }
      let outcome: SequenceRefInsertResult | null = null;
      const committed = updateSelectedSequence((sequenceNow) => {
        const result = insertSequenceRef(sequenceNow, { source, atMs, objectOf: getTimelineObject }, sequenceEditOptions);
        outcome = result;
        return result.ok ? result.sequence : null;
      });
      const result = outcome as SequenceRefInsertResult | null;
      if (!committed || !result?.ok) {
        const reason = result && !result.ok ? result.reason : null;
        toast.warning(
          reason === "straddles-block"
            ? `游标在 ${formatTime(result && !result.ok ? (result.atMs ?? atMs) : atMs)} s 开始的预设或引用中间，挪开再插`
            : reason === "empty-source"
              ? `「${source.name}」是空的，没有可引用的动作`
              : `插入「${source.name}」会和已有的动作冲突，没有插入`,
        );
        return false;
      }
      handleSelectionChange({ kind: "block", blockId: result.blockId });
      const parts = [
        result.transitionMs > 0 ? `前面加了 ${formatTime(result.transitionMs)} s 过渡` : null,
        result.shiftedMs > 0 ? `后面的动作往后挪了 ${formatTime(result.shiftedMs)} s` : null,
        draftsRef.current.has(sourceId) ? "它有未保存的修改，引用的是已保存的版本" : null,
      ].filter(Boolean);
      toast.success(`已引用「${source.name}」${parts.length > 0 ? `：${parts.join("，")}` : ""}`);
      return true;
    },
    [cursorMs, selectedSequenceId, transitionRef, updateSelectedSequence, getTimelineObject, sequenceEditOptions, handleSelectionChange],
  );

  /** 逐个物体在播放头位置新建或更新动作块，一次提交。writes 是同一步里直接改值的已有位姿 */
  const upsertForObjects = useCallback(
    (
      objectIds: number[],
      upsert: (current: ActionSequenceConfig, objectId: number) => UpsertResult,
      writes: readonly PoseValueWrite[] = [],
    ): UpsertOutcome => {
      const outcome: UpsertOutcome = { committed: false, blockIds: [], updated: 0, refusedNames: [] };
      outcome.committed = updateSelectedSequence((current) => {
        const written = writePoseValues(current, writes, { ...sequenceEditOptions, objectInfo: poseObjectInfo });
        if (!written.ok) return null;
        let next = written.sequence;
        outcome.blockIds.push(...writes.map((write) => write.blockId));
        outcome.updated += writes.length;
        for (const objectId of objectIds) {
          const result = upsert(next, objectId);
          if (!result.ok) {
            outcome.refusedNames.push(getTimelineObject(objectId)?.name ?? `物体 ${objectId}`);
            continue;
          }
          next = result.sequence;
          outcome.blockIds.push(result.blockId);
          if (result.updated) outcome.updated += 1;
        }
        return next === current ? null : next;
      });
      return outcome;
    },
    [updateSelectedSequence, getTimelineObject, sequenceEditOptions, poseObjectInfo],
  );

  /** atMs 为 null：各台时刻不同，不写是哪一刻。selectIds 是随后选中哪几个，空的就不换选中 */
  const reportUpsert = useCallback(
    (
      outcome: UpsertOutcome, label: string, atMs: number | null = cursorMs,
      selectIds: readonly string[] = outcome.blockIds,
    ) => {
      const at = atMs === null ? "" : `在 ${formatTime(snapTimeMs(atMs))}s `;
      if (outcome.refusedNames.length > 0) {
        toast.warning(`${outcome.refusedNames.join("、")} ${at}已有其他动作，未插入${label}`);
      }
      if (!outcome.committed) return;
      if (outcome.updated > 0) toast.success(`已更新 ${outcome.updated} 个物体${at}的${label}`);
      if (selectIds.length > 0) setSelection(selectionFromBlockIds(selectIds));
      setSequenceMissingHint(false);
    },
    [cursorMs],
  );

  const livePoseRef = useRef<LivePoseLookup | null>(null);
  const getLivePose = useCallback(
    (objectId: number): ModelPose | null => livePoseRef.current?.(objectId) ?? null,
    [],
  );

  /**
   * 新建位姿的默认值：序列里已有该物体时取指针处的序列值（原轨迹不变），序列不控制的轴仍不设定；
   * 没有时取实时位置。指针处已有位姿就原样保留（包括不设定的轴）。
   */
  const defaultPosesAtCursor = useCallback(
    (
      target: ActionSequenceConfig,
      objectIds: readonly number[],
      atMs: number = cursorMs,
    ): Map<number, KeyframePose> => {
      let resolved: ResolvedActionSequence | null = null;
      let evaluated = new Map<number, ModelPose>();
      try {
        resolved = resolveActionSequence(target);
        evaluated = evaluateResolvedSequence(resolved, atMs);
      } catch {
        // 序列解析失败时全部退回实时位置
      }
      return new Map(
        objectIds.map((objectId): [number, KeyframePose] => {
          const existing = target.blocks.find(
            (block) => block.kind === "pose" && block.objectId === objectId && block.atMs === atMs,
          );
          if (existing?.kind === "pose") return [objectId, { ...existing.pose }];
          const pose = evaluated.get(objectId);
          if (!pose) return [objectId, getLivePose(objectId) ?? { v1: 0, v2: 0, v3: 0 }];
          const uncontrolled = resolved ? uncontrolledAxesOf(resolved, objectId) : [];
          const next: KeyframePose = {};
          for (const axis of ["v1", "v2", "v3"] as const) {
            if (!uncontrolled.includes(axis)) next[axis] = roundProjectCoordinate(pose[axis]);
          }
          return [objectId, next];
        }),
      );
    },
    [cursorMs, getLivePose],
  );

  /** 在游标处添加或更新位姿。正在 3D 里改位姿时，把修改中的全部定下来：各写回开始拖时的那个位姿，没有的在那一刻加 */
  const handleCreatePose = useCallback(
    (objectIds: number[], atMs?: number) => {
      if (!selectedSequenceId || !sequence) {
        setSequenceMissingHint(true);
        return;
      }
      const preview = atMs === undefined ? posePreview : null;
      const cursorAt = snapTimeMs(atMs ?? cursorMs);
      const atOf = (id: number) => preview?.targets.get(id)?.atMs ?? cursorAt;
      /** 拖过、填过的轴；没碰的轴不写，经过的仍经过 */
      const changedAxes = (id: number): VirtualAxisValues => {
        const values = preview?.values.get(id);
        const original = preview?.startingValues.get(id);
        return Object.fromEntries(
          VIRTUAL_AXIS_IDS.flatMap((axis) =>
            values?.[axis] !== undefined && values[axis] !== original?.[axis] ? [[axis, values[axis]]] : [],
          ),
        );
      };
      const writes: PoseValueWrite[] = [];
      const addIds: number[] = [];
      const times = new Set<number>();
      /** 这几个位姿的模型正在 3D 里选着 */
      const pickedBlockIds: string[] = [];
      const picked = (id: number) => !preview || selectedObjectIds.length === 0 || selectedObjectIds.includes(id);
      const blocked = new Map<string, string[]>();
      for (const id of preview?.values.keys() ?? objectIds) {
        const blockId = preview?.targets.get(id)?.blockId;
        if (blockId) {
          const values = changedAxes(id);
          if (Object.keys(values).length === 0) continue;
          writes.push({ blockId, values });
          times.add(atOf(id));
          if (picked(id)) pickedBlockIds.push(blockId);
          continue;
        }
        const reason = poseHandleCommitBlockReason(sequence, id, atOf(id));
        if (!reason) {
          addIds.push(id);
          times.add(atOf(id));
          continue;
        }
        const why = `在 ${formatTime(atOf(id))}s，${reason}`;
        blocked.set(why, [...(blocked.get(why) ?? []), getTimelineObject(id)?.name ?? `物体 ${id}`]);
      }
      if (blocked.size > 0) {
        toast.warning([...blocked].map(([why, names]) => `${names.join("、")}${why}`).join("；"));
      }
      if (writes.length + addIds.length === 0) {
        if (blocked.size > 0) return;
        if (preview) clearPosePreview();
        else toast.info("先在 3D 或时间轴里选物体");
        return;
      }
      const poses = new Map(
        [...times].flatMap((time) => {
          const ids = addIds.filter((id) => atOf(id) === time);
          return ids.length > 0 ? [...defaultPosesAtCursor(sequence, ids, time)] : [];
        }),
      );
      const outcome = upsertForObjects(addIds, (current, objectId): UpsertResult => {
        const changed = changedAxes(objectId);
        const rotary = getTimelineObject(objectId)?.rotary?.axis;
        // 转动轴先按原来的曲线加上，再加转过的角度，多转的圈数才不会丢
        const turned = rotary && changed[rotary] !== undefined && poses.get(objectId)![rotary] !== undefined
          ? { [rotary]: changed[rotary] } : null;
        if (turned && rotary) delete changed[rotary];
        let result = upsertPoseBlock(
          current,
          {
            id: nextId("blk"), kind: "pose", objectId, atMs: atOf(objectId),
            pose: { ...poses.get(objectId)!, ...changed },
          },
          sequenceEditOptions,
        );
        if (result.ok && turned) {
          const written = writePoseValues(
            withRotaryApproaches(result.sequence, rotaryAxesRef.current),
            [{ blockId: result.blockId, values: turned }],
            { ...sequenceEditOptions, objectInfo: poseObjectInfo },
          );
          if (written.ok) result = { ...result, sequence: written.sequence };
        }
        if (result.ok && picked(objectId)) pickedBlockIds.push(result.blockId);
        return result;
      }, writes);
      // 改完一台又点了别的：停在别的那台上。换回来的话，两台会共用一个手柄，接着拖就一起动了
      reportUpsert(outcome, "位姿", times.size === 1 ? [...times][0] : null, pickedBlockIds);
      if (preview && outcome.committed) clearPosePreview();
    },
    [selectedSequenceId, sequence, cursorMs, posePreview, selectedObjectIds, getTimelineObject, poseObjectInfo,
      defaultPosesAtCursor, upsertForObjects, reportUpsert, sequenceEditOptions, clearPosePreview],
  );

  /**
   * 3D 里点选 / 框选物体：这些物体在当前这一下有位姿就选中（右侧显示位姿属性），没有就只选物体。
   * selectionChanged：这次点选改了全局选中，随后同步回 handleObjectsSelect 时要认出是这一次、不清位姿。
   */
  const handleViewportObjectsPick = useCallback(
    (objectIds: number[], selectionChanged: boolean) => {
      if (!sequence) return;
      const blockIds = blockIdsForRef.current(objectIds);
      if (blockIds.length === 0) return;
      if (selectionChanged) handleObjectsFollow(objectIds);
      selectPickedBlocks(blockIds);
      setActiveRightTab((tab) => (tab === "manual" ? tab : "selection"));
      setSequenceMissingHint(false);
    },
    [sequence, handleObjectsFollow, selectPickedBlocks],
  );

  /** 3D 里双击物体：游标跳到它最近的位姿并选中。正在改位姿时不跳：连着点模型容易点成双击，一跳修改就没了 */
  const handleViewportObjectDoubleClick = useCallback(
    (objectId: number) => {
      if (!sequence || posePreview) return;
      const block = nearestPoseBlock(sequence, objectId, cursorMs);
      if (!block) {
        toast.info(`${getTimelineObject(objectId)?.name ?? `物体 ${objectId}`} 在这条序列里还没有位姿`);
        return;
      }
      setCursorMs(clampCursorMs(block.atMs));
      setCursorRevealRequestId((id) => id + 1);
      setSelection({ kind: "block", blockId: block.id });
      setActiveRightTab((tab) => (tab === "manual" ? tab : "selection"));
      setSequenceMissingHint(false);
    },
    [sequence, posePreview, cursorMs, getTimelineObject],
  );

  /** 3D 拖位姿：拖动前的序列（取消时回到这里）、补上位姿之后的序列、每台物体改哪个位姿块 */
  const poseHandleDragRef = useRef<{
    origin: ActionSequenceConfig;
    base: ActionSequenceConfig;
    blockIds: Map<number, string>;
  } | null>(null);

  /**
   * 3D 里开始拖位姿手柄：这一刻还没有位姿的物体先加一个（值取这一刻序列的样子，像自动关键帧），
   * 加位姿和整个拖动记成一步撤销。一台都改不了时返回 false（引擎取消这次拖动）。
   */
  const handlePoseHandleDragStart = useCallback(
    (targets: readonly PoseHandleDragTarget[]): boolean => {
      if (selectedSequenceId === null || !canEditRef.current || transitionRef.current?.channel) return false;
      const origin = selectedSequenceId === TRANSITION_EDIT_ID
        ? transitionRef.current?.sequence
        : draftsRef.current.get(selectedSequenceId) ?? motionRef.current.sequences.find((item) => item.id === selectedSequenceId);
      if (!origin) return false;
      let base = origin;
      const blockIds = new Map<number, string>();
      const refused: string[] = [];
      for (const target of targets) {
        if (target.blockId !== null) {
          if (base.blocks.some((block) => block.id === target.blockId && block.kind === "pose")) {
            blockIds.set(target.objectId, target.blockId);
          }
          continue;
        }
        const atMs = snapTimeMs(target.atMs);
        const pose = defaultPosesAtCursor(base, [target.objectId], atMs).get(target.objectId) ?? {};
        const result = upsertPoseBlock(
          base,
          { id: nextId("blk"), kind: "pose", objectId: target.objectId, atMs, pose },
          sequenceEditOptions,
        );
        if (!result.ok) {
          refused.push(getTimelineObject(target.objectId)?.name ?? `物体 ${target.objectId}`);
          continue;
        }
        base = withRotaryApproaches(result.sequence, rotaryAxesRef.current);
        blockIds.set(target.objectId, result.blockId);
      }
      if (refused.length > 0) {
        toast.warning(`${refused.join("、")} 在这一刻已有其他动作，加不了位姿`);
      }
      if (blockIds.size === 0) return false;
      poseHandleDragRef.current = { origin, base, blockIds };
      beginDragStep();
      if (base !== origin) updateSelectedSequence(() => base);
      // 播放停下时游标可能不在整格上：对到这一格，3D 显示的就是正在改的这一刻
      setCursorMs((ms) => clampCursorMs(ms));
      return true;
    },
    [
      selectedSequenceId,
      transitionRef,
      defaultPosesAtCursor,
      sequenceEditOptions,
      getTimelineObject,
      beginDragStep,
      updateSelectedSequence,
    ],
  );

  /** 3D 里拖位姿手柄中：每台物体写拖到的值（相对拖动开始；松手前不跑校验） */
  const handlePoseHandleDrag = useCallback(
    (updates: readonly PoseHandleDragUpdate[]) => {
      const drag = poseHandleDragRef.current;
      if (!drag) return;
      const writes = updates.flatMap((update): PoseValueWrite[] => {
        const blockId = drag.blockIds.get(update.objectId);
        return blockId ? [{ blockId, values: update.values }] : [];
      });
      updateSelectedSequence(() => {
        const result = writePoseValues(drag.base, writes, { ...sequenceEditOptions, objectInfo: poseObjectInfo });
        return result.ok ? result.sequence : null;
      });
    },
    [updateSelectedSequence, sequenceEditOptions, poseObjectInfo],
  );

  /** 松手：这次拖动记成一步、跑校验，并选中改过的位姿（时间轴、属性和 3D 对上）；取消时回到拖动前 */
  const handlePoseHandleDragEnd = useCallback(
    (commit: boolean) => {
      const drag = poseHandleDragRef.current;
      poseHandleDragRef.current = null;
      if (drag && !commit) updateSelectedSequence(() => drag.origin);
      endDragStep();
      if (!drag || !commit) return;
      const edited = [...drag.blockIds.values()];
      setSelection((current) => {
        // 对齐到某一台时那台自己不动：选着的一批照旧，不少一台
        const selected = current?.kind === "multi-block" && current.focus !== "segments" ? current.blockIds : [];
        return edited.every((id) => selected.includes(id)) ? current : selectionFromBlockIds(edited);
      });
      setActiveRightTab((tab) => (tab === "manual" ? tab : "selection"));
      setSequenceMissingHint(false);
    },
    [updateSelectedSequence, endDragStep],
  );

  const handleCreateSetEnabled = useCallback(
    (objectIds: number[], enabled: boolean) => {
      if (!selectedSequenceId || !sequence) {
        setSequenceMissingHint(true);
        return;
      }
      const outcome = upsertForObjects(objectIds, (current, objectId) =>
        upsertSetEnabledBlock(current, {
          id: nextId("blk"),
          kind: "instruction",
          presetId: "set-enabled",
          objectId,
          atMs: cursorMs,
          instr: { enabled },
        }),
      );
      reportUpsert(outcome, enabled ? "使能指令" : "断使能指令");
    },
    [selectedSequenceId, sequence, cursorMs],
  );

  const allocateEmptySequence = useCallback((): ActionSequenceConfig | null => {
    const existing = motionRef.current.sequences;
    try {
      const [id] = allocateSequenceIdsInProject(existing, 1);
      return createEmptySequence(id, nextNewSequenceName(existing.map((item) => item.name)));
    } catch (error) {
      setLastPersistError(error instanceof Error ? error.message : "动作序列 id 已满（1~65535）");
      return null;
    }
  }, []);

  const handleCreateSequence = useCallback(
    (_objectIds: number[]) => {
      const next = allocateEmptySequence();
      if (!next) return;
      const nextSequences = [...motionRef.current.sequences, next];
      if (!recordEditorStep(() => commitMotionProjection({ ...motionRef.current, sequences: nextSequences }))) {
        return;
      }
      handleSequenceSelect(next.id);
    },
    [allocateEmptySequence, commitMotionProjection, handleSequenceSelect, recordEditorStep],
  );

  // 双选两条序列：当作只有一段的通道过渡打开，同一套规划和编辑器。不分配工程 ID，生成前不写工程。
  const openReferencePair = useCallback(
    (firstId: number, secondId: number): boolean => {
      const library = motionRef.current.sequences;
      const first = library.find((item) => item.id === firstId);
      const second = library.find((item) => item.id === secondId);
      if (!first || !second) {
        toast.warning("要引用的序列已不存在");
        return false;
      }
      const empty = [first, second].find((source) => source.blocks.length === 0);
      if (empty) {
        toast.warning(`「${empty.name}」没有已保存的动作，无法引用`);
        return false;
      }
      let channel: ChannelTransitionDraft;
      try {
        channel = createPairTransitionDraft(first, second, getTimelineObject);
      } catch {
        toast.warning("无法解析这两条序列，请检查序列内容");
        return false;
      }
      replaceTransition({
        channel, channelSetup: setup, sequence: channel.intervals[0]!.sequence,
        returnCursorMs: transitionRef.current?.returnCursorMs ?? cursorMs,
        past: [], future: [],
      });
      setActiveRightTab("selection");
      setSelection(null);
      setSequenceMissingHint(false);
      handleCursorChange(0);
      if (draftsRef.current.has(firstId) || draftsRef.current.has(secondId)) {
        toast.info("来源有未保存的修改，引用的是已保存的版本");
      }
      return true;
    },
    [getTimelineObject, setup, replaceTransition, transitionRef, cursorMs, handleCursorChange],
  );

  // 有未保存（未生成）的过渡时先确认；确认前视为已受理，序列库据此退出双选。
  const handleReferencePair = useCallback(
    (firstId: number, secondId: number): boolean => {
      if (!canEditRef.current || firstId === secondId) return false;
      return guardTransitionLeave(() => openReferencePair(firstId, secondId)) || openReferencePair(firstId, secondId);
    },
    [guardTransitionLeave, openReferencePair],
  );

  const handleCancelTransition = useCallback(() => {
    const active = transitionRef.current;
    if (!active) return;
    replaceTransition(null);
    if (active.channel && !active.channel.pair) setActiveRightTab("program");
    setSelection(null);
    handleCursorChange(active.returnCursorMs, { reveal: true });
  }, [replaceTransition, transitionRef, handleCursorChange]);

  const handleSelectChannelTransition = useCallback(
    (index: number, objectId?: number) => {
      const active = transitionRef.current;
      if (!active?.channel?.intervals[index]) return;
      const channel = selectChannelInterval(active.channel, index, objectId);
      replaceTransition({ ...active, channel, sequence: channel.intervals[index]!.sequence });
      setActiveRightTab("selection");
      if (active.channel.index !== index) handleCursorChange(0);
    },
    [transitionRef, replaceTransition, handleCursorChange],
  );

  /** 打开一个通道的过渡编辑并定位到第 interval 段；已在编辑这个通道时只切换区间。 */
  const handleEditChannelTransitions = useCallback(
    (programId: string, chapterId: string, channelIndex: number, interval = 0): boolean => {
      if (!canEditProgramRef.current || getCurrentDocument()?.motion !== hydratedMotionRef.current) return false;
      const editing = transitionRef.current?.channel;
      if (editing && !editing.pair && editing.programId === programId && editing.chapterId === chapterId &&
        editing.channelIndex === channelIndex) {
        handleSelectChannelTransition(Math.min(Math.max(interval, 0), editing.intervals.length - 1), editing.objectId);
        setActiveRightTab("selection");
        return true;
      }
      // 先保存再打开时原草稿已关闭，返回位置在这里先记下。
      const returnCursorMs = transitionRef.current?.returnCursorMs ?? cursorMs;
      const open = (): boolean => {
        const key = { programId, chapterId, channelIndex };
        const inputs = channelInputs(key, motionRef.current);
        if (!inputs || inputs.entries.length < 2) {
          toast.warning("需要至少两条有效的动作序列");
          return false;
        }
        let channel;
        try {
          const draft = createChannelTransitionDraft(key, inputs, getTimelineObject);
          channel = selectChannelInterval(draft, Math.min(Math.max(interval, 0), draft.intervals.length - 1));
        } catch {
          toast.warning("无法解析通道内的动作，请检查来源序列");
          return false;
        }
        replaceTransition({
          channel, channelSetup: setup, sequence: channel.intervals[channel.index]!.sequence,
          returnCursorMs, past: [], future: [],
        });
        setActiveRightTab("selection");
        setSelection(null);
        setSequenceMissingHint(false);
        handleCursorChange(0);
        if (channel.entries.some(({ source }) => draftsRef.current.has(source.id))) {
          toast.info("来源有未保存的修改，引用的是已保存的版本");
        }
        return true;
      };
      return guardTransitionLeave(open) || open();
    },
    [getCurrentDocument, getTimelineObject, setup, transitionRef, replaceTransition, cursorMs, handleCursorChange,
      handleSelectChannelTransition, guardTransitionLeave],
  );

  const handleResetChannelTransition = useCallback(() => {
    const channel = transitionRef.current?.channel;
    const interval = channel?.intervals[channel.index];
    if (!channel || !interval?.config || interval.toSingleFrame || !canEditTransition(channel)) return;
    const next = resetChannelInterval(channel, getTimelineObject);
    editTransition(next.intervals[next.index]!.sequence, null, next);
    handleCursorChange(0);
  }, [transitionRef, getTimelineObject, editTransition, handleCursorChange, canEditTransition]);

  const handleSaveChannelTransitions = useCallback((): boolean => {
    const channel = transitionRef.current?.channel;
    const document = getCurrentDocument();
    if (!document || !channel || channel.pair || !canEditProgramRef.current) return false;
    // 允许别的通道、备注并行修改，但本通道换序、来源变化或配置已被覆盖时不能静默写回。
    const inputs = channelInputs(channel, motionRef.current);
    if (!inputs || document.motion !== hydratedMotionRef.current ||
      !areSemanticallyEqual(document.setup, transitionRef.current?.channelSetup) ||
      !areSemanticallyEqual(inputs.entries, channel.entries) || !areSemanticallyEqual(inputs.saved, channel.saved)) {
      toast.warning("搭建、通道或来源序列已更新，请取消后重新编辑");
      return false;
    }
    const result = validateChannelIntervals(channel, getTimelineObject, sequenceValidationContextFromSetup(document));
    if (!result.configs) {
      handleSelectChannelTransition(result.index);
      toast.warning(`第 ${result.index + 1} 个过渡 · ${result.error}`);
      return false;
    }
    if (!areSemanticallyEqual(result.configs, channel.saved)) {
      const { chapter } = inputs;
      const others = chapter.channelTransitions?.filter((item) => item.channelIndex !== channel.channelIndex) ?? [];
      const updated = { ...chapter, channelTransitions: [...others, ...result.configs] };
      const saved = updatePrograms((current) => current.map((program) => program.id !== channel.programId ? program : {
        ...program, children: program.children?.map((node) => node === chapter ? updated : node),
      }));
      if (!saved) return false;
      hydratedMotionRef.current = getCurrentDocument()?.motion ?? null;
    }
    handleCancelTransition();
    toast.success("已保存通道过渡");
    return true;
  }, [transitionRef, getCurrentDocument, getTimelineObject, updatePrograms, handleSelectChannelTransition, handleCancelTransition]);

  /**
   * 双选过渡生成新序列：引用前一条，按编辑好的时长和曲线过渡，再引用后一条，与预览一致。
   * 生成后选中新序列；失败时留在编辑中。
   */
  const handleGenerateTransition = useCallback((): boolean => {
    const active = transitionRef.current;
    const channel = active?.channel;
    const document = currentProject?.document;
    if (!active || !channel?.pair || !document || !canEditRef.current) return false;
    const existing = motionRef.current.sequences;
    const library = new Map(existing.map((item) => [item.id, item]));
    const [first, second] = channel.entries;
    const latestFirst = library.get(first!.source.id);
    const latestSecond = library.get(second!.source.id);
    if (!latestFirst || !latestSecond) {
      toast.warning("要引用的序列已不存在");
      return false;
    }
    // 编辑期间来源或搭建可能由另一台控制台更新。先按最新内容重新规划，避免生成与预览不符的动作。
    if (!areSemanticallyEqual(latestFirst, first!.source) || !areSemanticallyEqual(latestSecond, second!.source) ||
      !areSemanticallyEqual(document.setup, active.channelSetup)) {
      if (openReferencePair(latestFirst.id, latestSecond.id)) {
        toast.warning("来源序列或搭建已更新，已按最新内容重新规划，请检查后再生成");
      }
      return false;
    }
    const checked = validateChannelIntervals(channel, getTimelineObject, sequenceValidationContextFromSetup(document));
    if (!checked.configs) {
      toast.warning(`过渡动作 · ${checked.error}`);
      return false;
    }
    const base = allocateEmptySequence();
    if (!base) return false;
    const composed = composePairTransition(channel, base, getTimelineObject, sequenceEditOptions);
    if (!composed.ok) {
      toast.warning("无法生成过渡动作，请检查来源序列");
      return false;
    }
    const created = {
      ...composed.sequence,
      id: base.id,
      name: pairTransitionName(first!.source.name, second!.source.name, existing.map((item) => item.name)),
    };
    // 新编号可能正好是来源里悬空引用的编号，引用两条来源前先排除绕回自己
    if (channel.entries.some(({ source }) => wouldCreateRefCycle(created.id, source, library))) {
      toast.warning("存在循环引用，无法生成过渡动作");
      return false;
    }
    if (getSequenceContentRepairIssue(document, created, readBasePoses(true))) {
      toast.warning("过渡动作有待修复的问题，请修复后再生成");
      return false;
    }
    if (!recordEditorStep(() => commitSequences([...existing, created]))) {
      toast.error("生成过渡动作失败");
      return false;
    }
    setSavedBatch({ projectKey: currentProject.id, sequences: [created] });
    // 草稿已经变成新序列，直接切过去，不再询问离开
    selectSequence(created.id);
    toast.success(`已生成「${created.name}」`);
    return true;
  }, [transitionRef, currentProject, openReferencePair, getTimelineObject, allocateEmptySequence, sequenceEditOptions,
    recordEditorStep, commitSequences, selectSequence, readBasePoses]);

  /** 离开确认：保存（双选为生成）失败时留在编辑中，提示会指出问题。 */
  const handleResolveTransitionLeave = useCallback((choice: "save" | "discard" | "stay") => {
    const pending = transitionLeave;
    setTransitionLeave(null);
    if (!pending || choice === "stay") return;
    if (choice === "save") {
      const pair = Boolean(transitionRef.current?.channel?.pair);
      if (!(pair ? handleGenerateTransition() : handleSaveChannelTransitions())) return;
      setActiveRightTab("selection");
    }
    pending.proceed();
  }, [transitionLeave, transitionRef, handleGenerateTransition, handleSaveChannelTransitions]);

  /** 保存当前位姿：有选中序列则在播放头加位姿；否则新建序列（不加入节目）并选中 */
  const handleSaveCurrentPose = useCallback(
    ({ objectIds, poseForObject: livePoseFor }: CapturedPoseRequest) => {
      if (selectedSequenceId && sequence) {
        const poses = new Map<number, ModelPose>();
        for (const objectId of objectIds) {
          const pose = livePoseFor(objectId);
          if (pose) poses.set(objectId, pose);
        }
        if (poses.size === 0) return;
        const outcome = upsertForObjects([...poses.keys()], (current, objectId) =>
          upsertPoseBlock(
            current,
            { id: nextId("blk"), kind: "pose", objectId, atMs: cursorMs, pose: poses.get(objectId)! },
            sequenceEditOptions,
          ),
        );
        reportUpsert(outcome, "位姿");
        return;
      }
      let id: number;
      try {
        [id] = allocateSequenceIdsInProject(motionRef.current.sequences, 1);
      } catch (error) {
        setLastPersistError(error instanceof Error ? error.message : "动作序列 id 已满（1~65535）");
        return;
      }
      const created = buildCapturedPoseSequence({
        id,
        name: nextNewSequenceName(motionRef.current.sequences.map((item) => item.name)),
        objectIds,
        poseForObject: livePoseFor,
      });
      if (!created) return;
      const nextSequences = [...motionRef.current.sequences, created];
      if (!recordEditorStep(() => commitMotionProjection({ ...motionRef.current, sequences: nextSequences }))) {
        return;
      }
      handleSequenceSelect(created.id);
      toast.success(`已新建动作序列「${created.name}」`);
    },
    [
      selectedSequenceId,
      sequence,
      cursorMs,
      sequenceEditOptions,
      upsertForObjects,
      reportUpsert,
      commitMotionProjection,
      handleSequenceSelect,
    ],
  );

  /**
   * 新建一条单帧动作序列当造型（名字「造型 N」），不切换正在编的序列。
   * 存了返回名字；没有能存的位置或 id 用完时返回 null。
   */
  const addShapeSequence = useCallback(
    (objectIds: readonly number[], poseForObject: (objectId: number) => KeyframePose | null) => {
      let id: number;
      try {
        [id] = allocateSequenceIdsInProject(motionRef.current.sequences, 1);
      } catch (error) {
        setLastPersistError(error instanceof Error ? error.message : "动作序列 id 已满（1~65535）");
        return null;
      }
      const name = nextShapeName(motionRef.current.sequences.map((item) => item.name));
      const created = buildCapturedPoseSequence({ id, name, objectIds, poseForObject });
      if (!created) {
        toast.warning("没有可存的位置");
        return null;
      }
      const nextSequences = [...motionRef.current.sequences, created];
      if (!recordEditorStep(() => commitMotionProjection({ ...motionRef.current, sequences: nextSequences }))) {
        return null;
      }
      toast.success(`已存为「${name}」`);
      return name;
    },
    [commitMotionProjection, recordEditorStep],
  );

  /** 存为造型：当前位置存成新的单帧动作序列 */
  const handleSaveShape = useCallback(
    ({ objectIds, poseForObject }: CapturedPoseRequest) => {
      addShapeSequence(objectIds, poseForObject);
    },
    [addShapeSequence],
  );

  /** 游标处存为造型：序列在游标那一刻的值，选中的物体（没选就是序列里的全部物体） */
  const handleSaveShapeAtCursor = useCallback(() => {
    if (!sequence || transitionRef.current?.channel) return;
    let resolved: ResolvedActionSequence;
    try {
      let motion: ActionSequenceConfig | { error: string } = sequence;
      if (setup && departsSeparately(sequence)) {
        motion = singleFramePreviewMotion(sequence, setup, readBasePoses(true), true);
      } else if (setup && hasStaggeredRefs(sequence)) {
        const result = estimateSequenceRefs(sequence, setup, readBasePoses(true));
        motion = result.status === "ready" ? result.sequence : { error: result.message };
      }
      if ("error" in motion) {
        toast.warning(motion.error);
        return;
      }
      resolved = resolveActionSequence(motion);
    } catch {
      toast.warning("这条序列有待修复的内容，存不了造型");
      return;
    }
    const evaluated = evaluateResolvedSequence(resolved, cursorMs);
    const inSequence = [...resolved.posesByObject.keys()];
    const picked = selectedObjectIds.filter((objectId) => inSequence.includes(objectId));
    const objectIds = picked.length > 0 ? picked : inSequence;
    addShapeSequence(objectIds, (objectId) => {
      const pose = evaluated.get(objectId);
      if (!pose) return null;
      const uncontrolled = uncontrolledAxesOf(resolved, objectId);
      const next: KeyframePose = {};
      for (const axis of ["v1", "v2", "v3"] as const) {
        if (!uncontrolled.includes(axis)) next[axis] = roundProjectCoordinate(pose[axis]);
      }
      return Object.keys(next).length > 0 ? next : null;
    });
  }, [sequence, setup, readBasePoses, cursorMs, selectedObjectIds, addShapeSequence, transitionRef]);

  /** 错峰：选中的区间（每台一段）到达不动，起点按先后依次晚 gapMs 出发 */
  const handleStaggerSegments = useCallback(
    (keys: readonly string[], gapMs: number) => {
      let message: string | null = null;
      updateSelectedSequence((current) => {
        const result = staggerSegments(current, keys, gapMs, getTimelineObject, sequenceEditOptions);
        if (!result.ok) {
          message = result.message;
          return null;
        }
        return result.sequence;
      });
      if (message) toast.warning(message);
    },
    [updateSelectedSequence, getTimelineObject, sequenceEditOptions],
  );

  const handleRenameSequence = useCallback(
    (raw: string, sequenceId: number | null = selectedSequenceId): string | null => {
      if (sequenceId === null) return "未选择序列";
      const current = motionRef.current.sequences.find((item) => item.id === sequenceId);
      if (!current) return "未选择序列";
      const others = motionRef.current.sequences
        .filter((item) => item.id !== current.id)
        .map((item) => item.name);
      const error = sequenceNameError(raw, others);
      if (error) return error;
      const name = normalizeSequenceName(raw);
      if (name === current.name) return null;
      if (runningActionIdsRef.current.has(current.id)) {
        return runningSequenceMessage([current.name], "改名");
      }
      const sequences = motionRef.current.sequences.map((item) =>
        item.id === current.id ? { ...item, name } : item,
      );
      const programs = renameSequenceInProgramTree(motionRef.current.programs, current.id, name);
      return recordEditorStep(() => {
        if (!commitMotionProjection({ sequences, programs })) return "重命名失败";
        // 重命名立即生效，草稿跟着改名
        const draft = draftsRef.current.get(current.id);
        if (draft) setDraft(current.id, { ...draft, name });
        return null;
      });
    },
    [selectedSequenceId, commitMotionProjection, setDraft, recordEditorStep],
  );

  const handleDeleteSequence = useCallback(() => {
    const id = selectedSequenceId;
    if (id === null) return;
    const target = motionRef.current.sequences.find((seq) => seq.id === id);
    if (!target) return;
    if (runningActionIdsRef.current.has(id)) {
      toast.warning(runningSequenceMessage([target.name], "删除"));
      return;
    }
    const remaining = motionRef.current.sequences.filter((seq) => seq.id !== id);
    const nextPrograms = stripSequenceFromProgramTree(motionRef.current.programs, id);
    const deleted = recordEditorStep(() => {
      if (!commitMotionProjection({ sequences: remaining, programs: nextPrograms })) return false;
      setDraft(id, null);
      return true;
    });
    if (!deleted) return;
    setSelectedProgramNodeId((prev) => (prev === String(id) ? null : prev));
    handleSequenceSelect(remaining[0]?.id ?? null);
    // 引用它的序列照常播放（引用里存着内容），只是不再跟着它更新
    const users = sequencesReferencing(remaining, id);
    if (users.length > 0) {
      toast.info(
        `${users.map((item) => `「${item.name}」`).join("")}里还引用着「${target.name}」：照常播放，不再跟着更新，可以展开成普通块`,
      );
    }
  }, [selectedSequenceId, commitMotionProjection, handleSequenceSelect, setDraft, recordEditorStep]);

  /** 物体不符合预设条件时按该条件提示，返回 true 表示不能添加 */
  /** 物体在水平面上的世界坐标（挂载的物体按父物体换算），拿不到的按原点 */
  const layoutPointsFor = useCallback(
    (objectIds: readonly number[]): LayoutPoint[] => {
      const objects = currentProject?.document?.setup.controlledObjects ?? [];
      return objectIds.map((id) => {
        const position = objectWorldPose(objects, id)?.position;
        return { id, x: position?.x ?? 0, z: position?.z ?? 0 };
      });
    },
    [currentProject?.document],
  );

  /** 形状跟排列有关的预设按坐标排序，其余保持选择顺序 */
  const presetParticipants = useCallback(
    (presetId: string, objectIds: readonly number[]) =>
      getPresetDefinition(presetId)?.usesLayout
        ? layoutParticipants(layoutPointsFor(objectIds))
        : { orderedObjectIds: [...objectIds], layout: undefined },
    [layoutPointsFor],
  );

  /**
   * 按当前坐标重排预设：不传角度时沿用预设原来的方向（老预设取自动方向），"auto" 重新取自动方向。
   */
  const handleRelayoutPreset = useCallback(
    (blockId: string, angleDeg?: number | "auto") => {
      const block = sequence?.blocks.find((item) => item.id === blockId);
      if (!block || (block.kind !== "static-preset" && block.kind !== "dynamic-preset")) return;
      const angle = angleDeg === "auto" ? undefined : (angleDeg ?? block.layout?.angleDeg);
      const { orderedObjectIds, layout } = layoutParticipants(
        layoutPointsFor(block.orderedObjectIds),
        angle,
      );
      handleReplaceTimelineBlock({ ...block, orderedObjectIds, layout });
    },
    [sequence, layoutPointsFor, handleReplaceTimelineBlock],
  );

  const warnPresetObjectCondition = useCallback(
    (presetId: string, objectIds: readonly number[]): boolean => {
      const message = presetObjectConditionMessage(
        presetId,
        objectIds.map((id) => {
          const object = getTimelineObject(id);
          return { id, name: object?.name, controlType: object?.controlType };
        }),
      );
      if (message) toast.warning(message);
      return message !== null;
    },
    [getTimelineObject],
  );

  const handleApplyStaticPreset = useCallback(
    (presetId: string, objectIds: number[]) => {
      if (!selectedSequenceId || !sequence) {
        setSequenceMissingHint(true);
        return;
      }
      if (objectIds.length < 2) return;
      if (warnPresetObjectCondition(presetId, objectIds)) return;
      const fitted = fitPresetParams(
        presetId,
        objectIds.map((objectId) => {
          const object = getTimelineObject(objectId);
          return {
            id: objectId,
            rangeByAxis: object?.rangeByAxis,
            maxSpeedByAxis: { v1: planningMaxSpeed(object, "v1") },
            minAccelTimeByAxis: object?.minAccelTimeByAxis,
          };
        }),
      );
      if (!fitted) return;
      const { orderedObjectIds, layout } = presetParticipants(presetId, objectIds);
      const block: TimelineBlock = {
        id: nextId("blk"),
        kind: "static-preset",
        presetId,
        atMs: cursorMs,
        orderedObjectIds,
        params: fitted.params,
        label: presetLabelOf(presetId),
        ...(layout ? { layout } : {}),
      };
      if (!handleInsertTimelineBlock(block)) return;
      setSelection({ kind: "block", blockId: block.id });
      setSequenceMissingHint(false);
    },
    [
      selectedSequenceId,
      sequence,
      cursorMs,
      handleInsertTimelineBlock,
      getTimelineObject,
      warnPresetObjectCondition,
      presetParticipants,
    ],
  );

  const handleApplyDynamicPreset = useCallback(
    (presetId: string, objectIds: number[]) => {
      if (!selectedSequenceId || !sequence) {
        setSequenceMissingHint(true);
        return;
      }
      if (objectIds.length < 2) return;
      if (warnPresetObjectCondition(presetId, objectIds)) return;
      const participants = objectIds.map((objectId) => {
        const object = getTimelineObject(objectId);
        return {
          id: objectId,
          rangeByAxis: object?.rangeByAxis,
          maxSpeedByAxis: { v1: planningMaxSpeed(object, "v1") },
          minAccelTimeByAxis: object?.minAccelTimeByAxis,
        };
      });
      const fitted = fitPresetParams(presetId, participants);
      if (!fitted) return;
      const mergedMinAccel: Partial<Record<VirtualAxisId, number>> = {};
      for (const objectId of objectIds) {
        const byAxis = getTimelineObject(objectId)?.minAccelTimeByAxis;
        if (!byAxis) continue;
        for (const axis of ["v1", "v2", "v3"] as const) {
          const value = byAxis[axis];
          if (value === undefined) continue;
          mergedMinAccel[axis] = Math.max(mergedMinAccel[axis] ?? 0, value);
        }
      }
      const durationMs = fitted.durationMs > 0 ? fitted.durationMs : DEFAULT_BLOCK_MS;
      const { orderedObjectIds, layout } = presetParticipants(presetId, objectIds);
      const block: TimelineBlock = {
        id: nextId("blk"),
        kind: "dynamic-preset",
        presetId,
        startMs: cursorMs,
        endMs: cursorMs + durationMs,
        orderedObjectIds,
        params: fitted.params,
        label: presetLabelOf(presetId),
        ...(layout ? { layout } : {}),
        profiles: createDefaultAxisProfiles(
          dynamicPresetProfileDurationMs({
            presetId,
            startMs: cursorMs,
            endMs: cursorMs + durationMs,
            orderedObjectIds,
            params: fitted.params,
          }),
          Object.keys(mergedMinAccel).length > 0 ? mergedMinAccel : undefined,
        ),
      };
      if (!handleInsertTimelineBlock(block)) return;
      setSelection({ kind: "block", blockId: block.id });
      setSequenceMissingHint(false);
    },
    [
      selectedSequenceId,
      sequence,
      cursorMs,
      handleInsertTimelineBlock,
      getTimelineObject,
      warnPresetObjectCondition,
      presetParticipants,
    ],
  );

  const handleBlockCopy = useCallback(() => {
    if (selectedBlockIds.length === 0 || !sequence || transitionRef.current?.channel) return;
    const copied = copyTimelineBlocks(sequence, selectedBlockIds);
    if (copied.blocks.length === 0) return;
    actionClipboard.setBlocks({
      ...copied,
      projectId: currentProject?.id ?? null,
      objects: describeClipboardObjects(timelineClipboardObjectIds(copied)),
    });
    toast.success(`已复制 ${copied.blocks.length} 个动作块`);
  }, [selectedBlockIds, sequence, currentProject?.id, describeClipboardObjects, transitionRef]);

  /** 粘贴到播放头位置、当前选中的物体上；粘贴不成功都用警告提示原因 */
  const handleBlockPaste = useCallback(() => {
    const copied = actionClipboard.get().blocks;
    if (!copied || copied.blocks.length === 0) {
      toast.warning("还没有复制动作块");
      return;
    }
    if (selectedSequenceId === null) {
      toast.warning("请先选择要粘贴到的动作序列");
      return;
    }
    if (selectedObjectIds.length === 0) {
      toast.warning("请先选中要粘贴到的物体");
      return;
    }
    const trackOrder = new Map(timelineObjects.map((object, index) => [object.id, index]));
    const targetIds = [...selectedObjectIds].sort(
      (left, right) => (trackOrder.get(left) ?? 0) - (trackOrder.get(right) ?? 0),
    );
    const retargeted = retargetToSelectedObjects(copied.objects, targetIds);
    if (!retargeted.ok) {
      toast.warning(retargeted.message);
      return;
    }
    for (const objectMap of retargeted.maps) {
      for (const block of copied.blocks) {
        if (block.kind !== "static-preset" && block.kind !== "dynamic-preset") continue;
        const targets = block.orderedObjectIds.map((objectId) => objectMap.get(objectId));
        // Unmapped blocks are dropped by the paste itself.
        if (targets.some((objectId) => objectId === undefined)) continue;
        if (warnPresetObjectCondition(block.presetId, targets as number[])) return;
      }
    }

    // 正选着这几台的另一下：只把数值换过去，时刻和错峰不变。游标已经挪开就照旧贴到游标处
    const poses = copied.blocks.filter((block): block is PoseBlock => block.kind === "pose");
    const single = poses.length === copied.blocks.length && new Set(poses.map((block) => block.objectId)).size === poses.length;
    const valuesFor = new Map(
      retargeted.maps.flatMap((objectMap) =>
        poses.flatMap((block) => {
          const objectId = objectMap.get(block.objectId);
          return objectId === undefined ? [] : [[objectId, block.pose] as const];
        }),
      ),
    );
    const chosen = sequence?.blocks.filter((block) => selectedBlockIds.includes(block.id)) ?? [];
    const chosenMs = chosen.flatMap((block) => (block.kind === "pose" ? [block.atMs] : []));
    const here = cursorMs >= Math.min(...chosenMs) && cursorMs <= Math.max(...chosenMs);
    if (
      single && here && chosen.length > 0 &&
      chosen.every((block) => block.kind === "pose" && valuesFor.has(block.objectId) && !poses.some((pose) => pose.id === block.id))
    ) {
      const ids = chosen.map((block) => block.id);
      handleBatchEdit((current) =>
        applyPoseValues(current, ids, (block) => valuesFor.get(block.objectId), {
          range: (objectId, axis) => getTimelineObject(objectId)?.rangeByAxis?.[axis],
          liftSign: (objectId) => getTimelineObject(objectId)?.liftSign,
          baseHeight: () => 0,
        }),
      );
      return;
    }

    let result: PasteResult | null = null;
    updateSelectedSequence((current) => {
      const pasted = pasteTimelineBlocks(
        current,
        copied,
        cursorMs,
        sequenceEditOptions,
        retargeted.maps,
      );
      result = pasted;
      return pasted.ok && pasted.createdIds.length > 0 ? pasted.sequence : null;
    });
    const outcome = result as PasteResult | null;
    if (!outcome || !outcome.ok || outcome.createdIds.length === 0) {
      toast.warning(outcome && !outcome.ok ? PASTE_ERROR_MESSAGE[outcome.reason] : "粘贴失败");
      return;
    }
    const createdIds = outcome.createdIds;
    setSelection(
      createdIds.length === 1
        ? { kind: "block", blockId: createdIds[0]! }
        : { kind: "multi-block", blockIds: createdIds },
    );
  }, [
    selectedSequenceId,
    selectedObjectIds,
    timelineObjects,
    updateSelectedSequence,
    cursorMs,
    sequenceEditOptions,
    warnPresetObjectCondition,
    sequence,
    selectedBlockIds,
    handleBatchEdit,
    getTimelineObject,
  ]);

  const handleSequenceCopy = useCallback(
    (sequenceId: number) => {
      // 复制编辑器里看到的内容，有草稿用草稿
      const source =
        draftsRef.current.get(sequenceId) ??
        motionRef.current.sequences.find((item) => item.id === sequenceId);
      if (!source) return;
      actionClipboard.setSequence({
        projectId: currentProject?.id ?? null,
        sequence: source,
        objects: describeClipboardObjects(sequenceObjectIds(source)),
      });
      toast.success(`已复制「${source.name}」，打开其它工程后在动作序列库里粘贴`);
    },
    [currentProject?.id, describeClipboardObjects],
  );

  /** 把别的工程里复制的序列粘贴成一条新序列，粘贴后选中它 */
  const handleSequencePaste = useCallback(() => {
    const copied = actionClipboard.get().sequence;
    if (!copied) {
      toast.warning("还没有复制动作序列");
      return;
    }
    if (!currentProject?.document) return;
    let id: number;
    try {
      [id] = allocateSequenceIdsInProject(motionRef.current.sequences, 1);
    } catch (error) {
      setLastPersistError(error instanceof Error ? error.message : "动作序列 id 已满（1~65535）");
      return;
    }
    const pasted = buildPastedSequence(
      copied,
      {
        id,
        existingNames: motionRef.current.sequences.map((item) => item.name),
        objects: projectClipboardObjects(),
      },
      sequenceEditOptions,
    );
    const reconciled = reconcileSequenceLoop(pasted.sequence);
    const nextSequences = [...motionRef.current.sequences, reconciled];
    if (!recordEditorStep(() => commitMotionProjection({ ...motionRef.current, sequences: nextSequences }))) {
      return;
    }
    handleSequenceSelect(id);
    if (pasted.unmatchedObjectNames.length > 0) {
      toast.warning(
        `当前工程里找不到物体：${pasted.unmatchedObjectNames.join("、")}，相关的 ${pasted.droppedBlocks} 个动作块未粘贴`,
      );
    }
  }, [
    currentProject?.document,
    projectClipboardObjects,
    sequenceEditOptions,
    commitMotionProjection,
    handleSequenceSelect,
  ]);

  const handleSequenceSaveAs = useCallback((sequenceId: number, rawName: string): string | null => {
    const { sequences: existing } = motionRef.current;
    const at = existing.findIndex((item) => item.id === sequenceId);
    const source = draftsRef.current.get(sequenceId) ?? existing[at];
    if (!source) return "未找到动作序列";
    const error = sequenceNameError(rawName, existing.map((item) => item.name));
    if (error) return error;
    let id: number;
    try {
      [id] = allocateSequenceIdsInProject(existing, 1);
    } catch (reason) {
      return reason instanceof Error ? reason.message : "动作序列 id 已满（1~65535）";
    }
    const copy = { ...structuredClone(source), id, name: normalizeSequenceName(rawName) };
    // 紧挨着原序列，在库里不用翻找
    const next = [...existing.slice(0, at + 1), copy, ...existing.slice(at + 1)];
    if (!recordEditorStep(() => commitSequences(next))) return "另存失败";
    handleSequenceSelect(id);
    toast.success(`已另存为「${copy.name}」`);
    return null;
  }, [recordEditorStep, commitSequences, handleSequenceSelect]);

  const handleTimelinePxPerSecondChange = useCallback((pxPerSecond: number) => {
    setTimelinePxPerSecond(clampTimelinePxPerSecond(pxPerSecond));
  }, []);

  const handleProgramItemNoteChange = useCallback(
    (programId: string, chapterId: string, index: number, refId: number, text: string, entryId?: string) => {
      // 编排页会写回完整 motion，先等外部修改同步到编辑器。
      const currentMotion = getCurrentDocument()?.motion;
      if (!currentMotion || currentMotion !== hydratedMotionRef.current) return false;
      const program = motionRef.current.programs.find((node) => node.id === programId);
      const chapters = program?.children ?? [];
      const chapter = chapters.find((node) => node.type === "chapter" && node.id === chapterId);
      const items = chapter?.children ?? [];
      const item = items[index];
      if (!program || !chapter || !item || item.type !== "sequence" || item.id !== String(refId)) return false;
      if (entryId !== undefined && item.entryId !== entryId) return false;
      const note = text.trim() || undefined;
      if (item.note === note) return true;

      const nextItems = items.slice();
      nextItems[index] = { ...item, note };
      const nextChapters = chapters.map((node) => node === chapter ? { ...chapter, children: nextItems } : node);
      const saved = updatePrograms((programs) => programs.map((node) =>
        node === program ? { ...program, children: nextChapters } : node,
      ));
      if (saved) hydratedMotionRef.current = getCurrentDocument()?.motion ?? null;
      return saved;
    },
    [getCurrentDocument, updatePrograms],
  );

  const handleChapterAdd = useCallback(() => {
    updatePrograms((current) => {
      const chapter: ProgramNode = {
        id: nextId("ch"),
        name: `第 ${(current[0]?.children?.length ?? 0) + 1} 章`,
        type: "chapter",
        children: [],
      };
      if (current.length === 0) {
        return [{ id: nextId("prog"), name: "新节目", type: "program", children: [chapter] }];
      }
      return current.map((program, index) =>
        index === 0
          ? { ...program, children: [...(program.children ?? []), chapter] }
          : program,
      );
    });
  }, [updatePrograms]);

  const handleChapterRename = useCallback(
    (programId: string, chapterId: string, name: string) => {
      const nextName = name.trim();
      const targetProgram = motionRef.current.programs.find((program) => program.id === programId);
      const targetChapter = targetProgram?.children?.find((chapter) => chapter.id === chapterId);
      if (!nextName || !targetChapter || targetChapter.type !== "chapter") return false;
      if (targetChapter.name === nextName) return true;
      return updatePrograms((current) => current.map((program) => {
        if (program !== targetProgram) return program;
        return {
          ...program,
          children: program.children?.map((chapter) =>
            chapter === targetChapter ? { ...chapter, name: nextName } : chapter
          ),
        };
      }));
    },
    [updatePrograms],
  );

  const handleChannelNoteChange = useCallback(
    (programId: string, chapterId: string, channel: number, text: string) => {
      if (!Number.isInteger(channel) || channel < 0 || channel >= PROGRAM_CHANNEL_COUNT) return false;
      if (getCurrentDocument()?.motion !== hydratedMotionRef.current) return false;
      const program = motionRef.current.programs.find((node) => node.id === programId);
      const chapter = program?.children?.find((node) => node.id === chapterId && node.type === "chapter");
      if (!program || !chapter) return false;
      const note = text.trim();
      if ((chapter.channelNotes?.[channel] ?? "") === note) return true;
      const channelNotes = Array.from({ length: PROGRAM_CHANNEL_COUNT }, (_, i) =>
        i === channel ? note : chapter.channelNotes?.[i] ?? "",
      );
      const saved = updatePrograms((current) => current.map((node) => node !== program ? node : {
        ...program,
        children: program.children?.map((child) => child === chapter ? { ...chapter, channelNotes } : child),
      }));
      if (saved) hydratedMotionRef.current = getCurrentDocument()?.motion ?? null;
      return saved;
    },
    [getCurrentDocument, updatePrograms],
  );

  /** 编辑过渡的通道不能增删、换序或移入移出条目，否则保存时相邻关系对不上。 */
  const isTransitionChannelLocked = useCallback(
    (chapterId: string, programId: string | undefined, channels: readonly (number | undefined)[]): boolean => {
      const channel = transitionRef.current?.channel;
      if (!channel || channel.pair || channel.chapterId !== chapterId || (programId !== undefined && programId !== channel.programId) ||
        !channels.includes(channel.channelIndex)) return false;
      toast.warning(`正在编辑 F${channel.channelIndex + 1} 的通道过渡，保存或取消后再调整`);
      return true;
    },
    [transitionRef],
  );

  const handleProgramItemInsert = useCallback(
    (chapterId: string, item: ProgramItemInput, index?: number, programId?: string) => {
      if (item.kind !== "sequence") return;
      if (isTransitionChannelLocked(chapterId, programId, [item.channelIndex ?? 0])) return;
      const entity = motionRef.current.sequences.find((seq) => seq.id === item.refId);
      if (!entity) return;
      const node: ProgramNode = {
        id: String(item.refId), name: entity.name, type: "sequence",
        channelIndex: item.channelIndex ?? 0, entryId: createProgramEntryId(),
      };
      updatePrograms((current) =>
        current.map((program) => programId !== undefined && programId !== program.id ? program : ({
          ...program,
          children: (program.children ?? []).map((chapter) => {
            if (chapter.id !== chapterId) return chapter;
            const children = [...(chapter.children ?? [])];
            const at = index === undefined ? children.length : Math.min(index, children.length);
            children.splice(at, 0, node);
            return { ...chapter, children };
          }),
        })),
      );
    },
    [updatePrograms, isTransitionChannelLocked],
  );

  const handleProgramItemRemove = useCallback(
    (chapterId: string, index: number, programId?: string, entryId?: string) => {
      const removed = programChildAt(motionRef.current.programs, chapterId, programId, index, entryId);
      if (isTransitionChannelLocked(chapterId, programId, [removed?.channelIndex])) return;
      updatePrograms((current) =>
        current.map((program) => programId !== undefined && programId !== program.id ? program : ({
          ...program,
          children: (program.children ?? []).map((chapter) => {
            if (chapter.id !== chapterId) return chapter;
            const children = [...(chapter.children ?? [])];
            const at = entryId === undefined ? index : children.findIndex(child => child.entryId === entryId);
            if (at < 0 || at >= children.length) return chapter;
            children.splice(at, 1);
            return { ...chapter, children };
          }),
        })),
      );
    },
    [updatePrograms, isTransitionChannelLocked],
  );

  const handleProgramItemMove = useCallback(
    (chapterId: string, fromIndex: number, toIndex: number, channelIndex?: number, programId?: string, entryId?: string) => {
      const moving = programChildAt(motionRef.current.programs, chapterId, programId, fromIndex, entryId);
      if (isTransitionChannelLocked(chapterId, programId, [moving?.channelIndex, channelIndex ?? moving?.channelIndex])) return;
      updatePrograms((current) =>
        current.map((program) => programId !== undefined && programId !== program.id ? program : ({
          ...program,
          children: (program.children ?? []).map((chapter) => {
            if (chapter.id !== chapterId) return chapter;
            const children = [...(chapter.children ?? [])];
            const source = entryId === undefined ? fromIndex : children.findIndex(child => child.entryId === entryId);
            if (source < 0 || source >= children.length) return chapter;
            const [moved] = children.splice(source, 1);
            if (!moved || moved.type !== "sequence") return chapter;
            const at = source < toIndex ? toIndex - 1 : toIndex;
            const destination = channelIndex ?? moved.channelIndex;
            children.splice(Math.max(0, Math.min(at, children.length)), 0, { ...moved, channelIndex: destination });
            return { ...chapter, children };
          }),
        })),
      );
    },
    [updatePrograms, isTransitionChannelLocked],
  );

  /**
   * 保存后引用跟着走：引用了刚保存的序列（一层层往上）的已保存版本和草稿里的引用内容都换成新的。
   * 返回换好的已保存列表和跟着更新了几个序列（不算刚保存的这些）
   */
  const followSavedSequences = useCallback(
    (saved: ActionSequenceConfig[], savedIds: ReadonlySet<number>) => {
      const library = new Map(saved.map((item) => [item.id, item]));
      const applied = refreshSequenceRefs(saved, library);
      const followers = applied.filter((item, index) => item !== saved[index] && !savedIds.has(item.id)).length;
      const refreshedLibrary = new Map(applied.map((item) => [item.id, item]));
      const drafted = [...draftsRef.current.values()].filter((item) => !savedIds.has(item.id));
      const refreshedDrafts = refreshSequenceRefs(drafted, refreshedLibrary);
      if (refreshedDrafts.some((item, index) => item !== drafted[index])) {
        const map = new Map(draftsRef.current);
        for (const item of refreshedDrafts) map.set(item.id, item);
        replaceDrafts(map);
      }
      return { applied, followers };
    },
    [replaceDrafts],
  );

  /** 把选中序列的草稿写进工程，节目列表、执行才用新内容；待修复时不保存（不是保存工程文件） */
  const handleSave = useCallback(() => {
    if (selectedSequenceId === TRANSITION_EDIT_ID) return;
    const id = selectedSequenceId;
    const document = currentProject?.document;
    if (id === null || !document) return;
    const draft = draftsRef.current.get(id);
    if (!draft) {
      toast.info("没有未保存的修改");
      return;
    }
    if (runningActionIdsRef.current.has(id)) {
      toast.warning(runningSequenceMessage([draft.name], "保存"));
      return;
    }
    if (getSequenceContentRepairIssue(document, draft, readBasePoses(true))) {
      toast.warning(draft.blocks.length === 0 ? EMPTY_SAVE_MESSAGE : UNREPAIRED_SAVE_MESSAGE);
      return;
    }
    const saved = motionRef.current.sequences.map((item) => (item.id === id ? draft : item));
    const { applied: nextSequences, followers } = followSavedSequences(saved, new Set([id]));
    if (!commitSequences(nextSequences)) {
      toast.error("保存失败");
      return;
    }
    setSavedBatch({ projectKey: currentProject.id, sequences: nextSequences.filter(item => item.id === id) });
    setDraft(id, null);
    toast.success(
      `已保存「${draft.name}」，节目列表已更新${followers > 0 ? `，引用它的 ${followers} 个序列跟着更新` : ""}`,
    );
  }, [selectedSequenceId, currentProject, commitSequences, setDraft, followSavedSequences, readBasePoses]);

  /**
   * 保存所有能保存的草稿（离开动作页时用）；待修复的、对应动作正在运行的留着草稿，
   * 分别返回它们的名字
   */
  const handleSaveAll = useCallback((): SaveAllResult => {
    const document = currentProject?.document;
    const drafted = draftsRef.current;
    if (!document || drafted.size === 0) return { saved: 0, blocked: [], running: [] };
    const savable = new Map<number, ActionSequenceConfig>();
    const basePoses = readBasePoses(true);
    const blocked: string[] = [];
    const running: string[] = [];
    for (const [id, draft] of drafted) {
      if (runningActionIdsRef.current.has(id)) running.push(draft.name);
      else if (getSequenceContentRepairIssue(document, draft, basePoses)) blocked.push(draft.name);
      else savable.set(id, draft);
    }
    if (savable.size > 0) {
      const saved = motionRef.current.sequences.map((item) => savable.get(item.id) ?? item);
      const { applied: nextSequences } = followSavedSequences(saved, new Set(savable.keys()));
      if (!commitSequences(nextSequences)) {
        toast.error("保存失败");
        return { saved: 0, blocked, running };
      }
      setSavedBatch({ projectKey: currentProject.id, sequences: nextSequences.filter(item => savable.has(item.id)) });
      replaceDrafts(new Map([...draftsRef.current].filter(([id]) => !savable.has(id))));
      toast.success(`已保存 ${savable.size} 个动作序列，节目列表已更新`);
    }
    if (blocked.length > 0) {
      toast.warning(`${blocked.map((name) => `「${name}」`).join("")}待修复，没有保存`);
    }
    if (running.length > 0) toast.warning(runningSequenceMessage(running, "保存"));
    return { saved: savable.size, blocked, running };
  }, [currentProject, commitSequences, replaceDrafts, followSavedSequences, readBasePoses]);

  /**
   * 退回到某一步：序列的增删、顺序、名字和节目列表写回工程；
   * 还在的序列保持当前已保存的版本（保存不撤销），看到的内容和它不同就作为草稿。
   */
  const restoreEditorSnapshot = useCallback(
    (target: EditorSnapshot): boolean => {
      const current = motionRef.current;
      const currentById = new Map(current.sequences.map((item) => [item.id, item]));
      const nextApplied: ActionSequenceConfig[] = [];
      const nextDrafts = new Map<number, ActionSequenceConfig>();
      for (const shown of target.sequences) {
        // 撤销删除时用删除前已保存的版本
        const base = currentById.get(shown.id) ?? target.applied.get(shown.id) ?? shown;
        const applied = base.name === shown.name ? base : { ...base, name: shown.name };
        nextApplied.push(applied);
        if (!sameSequence(shown, applied)) nextDrafts.set(shown.id, shown);
      }
      const appliedChanged =
        target.programs !== current.programs ||
        nextApplied.length !== current.sequences.length ||
        nextApplied.some((item, index) => item !== current.sequences[index]);
      if (appliedChanged && !commitMotionProjection({ sequences: nextApplied, programs: target.programs })) {
        return false;
      }
      replaceDrafts(nextDrafts);
      return true;
    },
    [commitMotionProjection, replaceDrafts],
  );

  /** 撤销 / 重做后切到被改的序列；改的就是当前序列或只改了节目列表时不切 */
  const focusRestoredSequence = useCallback(
    (from: EditorSnapshot, to: EditorSnapshot) => {
      const ids = new Set(to.sequences.map((item) => item.id));
      const changed = changedSequenceIds(from, to).filter((id) => ids.has(id));
      if (
        selectedSequenceId !== null &&
        ids.has(selectedSequenceId) &&
        (changed.length === 0 || changed.includes(selectedSequenceId))
      ) {
        setSelection((prev) => pruneSequenceSelection([...to.sequences], prev));
        return;
      }
      handleSequenceSelect(changed[0] ?? to.sequences[0]?.id ?? null);
    },
    [selectedSequenceId, handleSequenceSelect],
  );

  const stepEditorHistory = useCallback(
    (direction: "undo" | "redo"): boolean => {
      const channel = transitionRef.current?.channel;
      if (!(channel ? canEditTransition(channel) : canEditRef.current)) return false;
      // 拖动没收到松手（如指针被系统取消）时先把它记完，免得一直撤销不了
      finishOpenStep();
      if (pendingStepRef.current) return false;
      if (transitionRef.current) {
        const target = stepTransitionHistory(direction);
        if (!target) return false;
        if (target.channel) {
          setActiveRightTab("selection");
          setCursorMs(0);
        }
        setSelection((prev) => pruneSequenceSelection([target.sequence], prev));
        return true;
      }
      const { past, future } = editorHistoryRef.current;
      const target = direction === "undo" ? past.at(-1) : future.at(-1);
      if (!target) return false;
      const current = captureEditor();
      if (!restoreEditorSnapshot(target)) return false;
      replaceEditorHistory(
        direction === "undo"
          ? { past: past.slice(0, -1), future: [...future, current] }
          : { past: [...past, current], future: future.slice(0, -1) },
      );
      focusRestoredSequence(current, target);
      return true;
    },
    [captureEditor, restoreEditorSnapshot, replaceEditorHistory, focusRestoredSequence, finishOpenStep, transitionRef,
      stepTransitionHistory, canEditTransition],
  );

  const handleUndoEdit = useCallback(() => stepEditorHistory("undo"), [stepEditorHistory]);
  const handleRedoEdit = useCallback(() => stepEditorHistory("redo"), [stepEditorHistory]);

  useEffect(() => {
    announceDroppedTransitionsRef.current = (count) => {
      // 只撤销丢弃过渡的那一步；之后又有修改时让用户自己逐步撤销。
      const history = editorHistoryRef.current;
      toast.warning(`已丢弃 ${count} 个自定义通道过渡`, {
        id: DROPPED_TRANSITIONS_TOAST_ID,
        action: {
          label: "撤销",
          onClick: () => {
            if (transitionRef.current) toast.info("正在编辑通道过渡，保存或取消后再撤销");
            else if (editorHistoryRef.current !== history) toast.info("之后还有修改，请用撤销逐步恢复");
            else stepEditorHistory("undo");
          },
        },
      });
    };
  }, [stepEditorHistory, transitionRef]);

  // 换了一条动作：上一条里指着的、画着的都作废；“照样改”带到别的动作里也能用
  useEffect(() => {
    poseEdit.set({ shared: null, order: null, alternate: null, trial: null });
  }, [poseEdit, sequence?.id]);
  // 谁也没选、或选到了这一组以外：3D 不再只露这一组
  useEffect(() => {
    const { focusIds } = poseEdit.get();
    if (!focusIds) return;
    const inside = selectedObjectIds.length > 0 && selectedObjectIds.every((id) => focusIds.includes(id));
    if (!inside) poseEdit.set({ focusIds: null });
  }, [poseEdit, selectedObjectIds]);
  // 撤销退回去的改动不再提
  useEffect(() => {
    poseEdit.set({ recent: forgetUndone(poseEdit.get().recent, sequence?.blocks) });
  }, [poseEdit, sequence]);
  // 拆开、或打开被引用的动作以后，接着选中同一批模型的同一下
  const pendingPick = useSyncExternalStore(poseEdit.subscribe, () => poseEdit.get().pending);
  useEffect(() => {
    if (!pendingPick || !sequence || pendingPick.sequenceId !== sequence.id) return;
    poseEdit.set({ pending: null });
    const blockIds = blockIdsInSpan(sequence, pendingPick.objectIds, pendingPick);
    if (blockIds.length === 0) return;
    setSelection(selectionFromBlockIds(blockIds));
    setCursorMs(clampCursorMs(pendingPick.endMs));
    setCursorRevealRequestId((id) => id + 1);
  }, [pendingPick, sequence, poseEdit]);

  const value = useMemo(
    (): ActionBuilderContextValue => ({
      sequences,
      draftSequenceIds,
      sequence,
      selectedSequenceId: transition ? null : selectedSequenceId,
      transitionDraft: transition?.channel?.pair ?? null,
      channelTransitionDraft: transition?.channel ?? null,
      selection,
      selectedBlockId,
      selectedObjectIds,
      cursorMs,
      collisionSource,
      collisionPreview,
      collisionObjectIds,
      inspectingCollision,
      setCollisionPreview,
      handleLocateCollision,
      cursorRevealRequestId,
      activeRightTab,
      selectedProgramNodeId,
      contextSelection,
      programs,
      timelineObjects,
      getTimelineObject,
      sequenceMissingHint,
      dockMode,
      timelinePxPerSecond,
      canPasteBlock: (clipboard.blocks?.blocks.length ?? 0) > 0,
      foreignSequenceName,
      phaseInputMode,
      handlePhaseInputModeChange: setPhaseInputMode,
      timelineViewMode,
      handleTimelineViewModeChange: setTimelineViewMode,
      curveAxis,
      handleCurveAxisChange: setCurveAxis,
      curveGraph,
      handleCurveGraphChange: setCurveGraph,
      curveUnderlay,
      handleCurveUnderlayChange: setCurveUnderlay,
      poseCursorFollow,
      handlePoseCursorFollowChange: setPoseCursorFollow,
      setActiveRightTab,
      liveMode,
      setLiveMode,
      handleSequenceSelect,
      handleSelectionChange,
      handleObjectSelect,
      handleObjectsSelect,
      handleObjectsFollow,
      handleCursorChange,
      handlePlaybackCursorChange,
      timelinePlaying,
      handleTimelinePlayingChange: setTimelinePlaying,
      handleTimelineScrubbingChange: setIsScrubbing,
      handleInsertTimelineBlock,
      handleReplaceTimelineBlock,
      handleApplyPoseAxisWrite,
      handleBatchEdit,
      handleBatchEditEnd,
      handleUpdatePosesFromLive,
      handleScaleTimelineBlocks,
      handleScaleTimelineBlocksEnd,
      handleSetPassSpeedMode,
      handleInsertSpeedPoints,
      handleInsertSequenceRef,
      handleExplodeSequenceRefs,
      handleDragPoseAxis,
      handleDragPoseAxisEnd,
      handleViewportObjectsPick,
      handleViewportObjectDoubleClick,
      handlePoseHandleDragStart,
      handlePoseHandleDrag,
      handlePoseHandleDragEnd,
      posePreview,
      handlePosePreviewDragStart,
      handlePosePreviewDrag,
      handlePosePreviewDragEnd,
      handlePreviewPoseAxisWrite,
      clearPosePreview,
      handleResizeDynamicPreset,
      getTransitionDefaults,
      handleTransitionDefaultsChange,
      handleUpdateSegmentSettings,
      handleWriteSegmentProfiles,
      handleRetimeSegmentCurves,
      handleAlignSegments,
      handleBlockDelete,
      handleExplodePresets,
      handleRelayoutPreset,
      handleAddMarker,
      handleRenameMarker,
      handleSetMarkerTime,
      handleShiftMarkers,
      handleShiftMarkersEnd,
      handleDeleteMarkers,
      handleTrajectoryModeChange,
      handleLoopChange,
      handleMoveRatesChange,
      handleBlockCopy,
      handleBlockPaste,
      handleSequenceCopy,
      handleSequencePaste,
      handleSequenceSaveAs,
      handleTimelinePxPerSecondChange,
      handleCreatePose,
      handleCreateSetEnabled,
      handleCreateSequence,
      handleSaveCurrentPose,
      handleSaveShape,
      handleSaveShapeAtCursor,
      handleReferencePair,
      handleGenerateTransition,
      handleCancelTransition,
      handleEditChannelTransitions,
      handleSelectChannelTransition,
      handleResetChannelTransition,
      handleSaveChannelTransitions,
      transitionLeavePending: transitionLeave !== null,
      handleResolveTransitionLeave,
      handleStaggerSegments,
      getLivePose,
      handleRenameSequence,
      handleDeleteSequence,
      handleApplyStaticPreset,
      handleApplyDynamicPreset,
      handleProgramNodeSelect: setSelectedProgramNodeId,
      handleProgramItemNoteChange,
      handleChannelNoteChange,
      handleChapterAdd,
      handleChapterRename,
      handleProgramItemInsert,
      handleProgramItemRemove,
      handleProgramItemMove,
      handleSave,
      handleSaveAll,
      canUndoEdit: (transition ?? editorHistory).past.length > 0,
      canRedoEdit: (transition ?? editorHistory).future.length > 0,
      handleUndoEdit,
      handleRedoEdit,
      lastPersistError,
      sequenceIssues,
    }),
    [
      sequences,
      draftSequenceIds,
      sequence,
      transition,
      selectedSequenceId,
      selection,
      selectedBlockId,
      selectedObjectIds,
      cursorMs,
      collisionSource,
      collisionPreview,
      collisionObjectIds,
      inspectingCollision,
      setCollisionPreview,
      handleLocateCollision,
      cursorRevealRequestId,
      activeRightTab,
      liveMode,
      selectedProgramNodeId,
      contextSelection,
      programs,
      timelineObjects,
      sequenceMissingHint,
      dockMode,
      timelinePxPerSecond,
      clipboard,
      foreignSequenceName,
      phaseInputMode,
      timelineViewMode,
      curveAxis,
      curveGraph,
      curveUnderlay,
      poseCursorFollow,
      lastPersistError,
      sequenceIssues,
      getTimelineObject,
      handleSequenceSelect,
      handleSelectionChange,
      handleObjectSelect,
      handleObjectsSelect,
      handleObjectsFollow,
      handleCursorChange,
      handlePlaybackCursorChange,
      timelinePlaying,
      handleInsertTimelineBlock,
      handleReplaceTimelineBlock,
      handleApplyPoseAxisWrite,
      handleBatchEdit,
      handleBatchEditEnd,
      handleUpdatePosesFromLive,
      handleScaleTimelineBlocks,
      handleScaleTimelineBlocksEnd,
      handleSetPassSpeedMode,
      handleInsertSpeedPoints,
      handleInsertSequenceRef,
      handleExplodeSequenceRefs,
      handleDragPoseAxis,
      handleDragPoseAxisEnd,
      handleViewportObjectsPick,
      handleViewportObjectDoubleClick,
      handlePoseHandleDragStart,
      handlePoseHandleDrag,
      handlePoseHandleDragEnd,
      posePreview,
      handlePosePreviewDragStart,
      handlePosePreviewDrag,
      handlePosePreviewDragEnd,
      handlePreviewPoseAxisWrite,
      clearPosePreview,
      handleResizeDynamicPreset,
      getTransitionDefaults,
      handleTransitionDefaultsChange,
      handleUpdateSegmentSettings,
      handleWriteSegmentProfiles,
      handleRetimeSegmentCurves,
      handleAlignSegments,
      handleBlockDelete,
      handleExplodePresets,
      handleRelayoutPreset,
      handleAddMarker,
      handleRenameMarker,
      handleSetMarkerTime,
      handleShiftMarkers,
      handleShiftMarkersEnd,
      handleDeleteMarkers,
      handleTrajectoryModeChange,
      handleLoopChange,
      handleMoveRatesChange,
      handleBlockCopy,
      handleBlockPaste,
      handleSequenceCopy,
      handleSequencePaste,
      handleSequenceSaveAs,
      handleTimelinePxPerSecondChange,
      handleCreatePose,
      handleCreateSetEnabled,
      handleCreateSequence,
      handleSaveCurrentPose,
      handleSaveShape,
      handleSaveShapeAtCursor,
      handleReferencePair,
      handleGenerateTransition,
      handleCancelTransition,
      handleEditChannelTransitions,
      handleSelectChannelTransition,
      handleResetChannelTransition,
      handleSaveChannelTransitions,
      transitionLeave,
      handleResolveTransitionLeave,
      handleStaggerSegments,
      getLivePose,
      handleRenameSequence,
      handleDeleteSequence,
      handleApplyStaticPreset,
      handleApplyDynamicPreset,
      handleProgramItemNoteChange,
      handleChannelNoteChange,
      handleChapterAdd,
      handleChapterRename,
      handleProgramItemInsert,
      handleProgramItemRemove,
      handleProgramItemMove,
      handleSave,
      handleSaveAll,
      editorHistory,
      handleUndoEdit,
      handleRedoEdit,
    ],
  );

  return (
    <ActionBuilderContext.Provider value={value}>
      <PoseEditStoreContext.Provider value={poseEdit}>
        <LivePoseBridge lookupRef={livePoseRef} collisionPosesRef={collisionPosesRef} />
        <CollisionMenuProvider>{children}</CollisionMenuProvider>
      </PoseEditStoreContext.Provider>
    </ActionBuilderContext.Provider>
  );
};
