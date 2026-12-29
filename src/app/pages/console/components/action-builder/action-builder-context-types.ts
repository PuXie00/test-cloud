import type { TrajectoryMode } from "@shared/action-sequence";
import type {
  ActionSequenceConfig,
  ModelPose,
  MotionSegmentSettings,
  PassSpeedMode,
  PoseBlock,
  TimelineBlock,
  TransitionDefaults,
} from "@/app/project/action-sequence/types";
import type { ResolvedActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import type { SequenceIssue } from "@/app/project/action-sequence/validate-sequence";
import type { VirtualAxisId, VirtualAxisValues } from "@/app/project/project-document-types";
import type { CapturedPoseRequest } from "@/app/project/capture-pose-sequence";
import type { BatchResult } from "./batch-ops";
import type { CollisionPreview, CollisionSource } from "./collision-preview";
import type { ContextSelection } from "./context-bar/selection-context-bar";
import type { PhaseInputMode } from "./motion-profile/phase-rates";
import type { CurveGraph, TimelineViewMode } from "./timeline/curve-data";
import type { PoseEditTarget } from "./pose-handle-targets";
import type { ActionRightTab } from "./right-panel/action-right-panel";
import type { ChannelTransitionDraft } from "./channel-transition-draft";
import type {
  PoseAxisWrite,
  ScaleBlocksRequest,
  SegmentAlignEdge,
  SegmentProfileWrite,
  SegmentRetimeWrite,
} from "./sequence-ops";
import type { SequenceSelection } from "./sequence-selection";
import type {
  ControlledObject as TimelineControlledObject,
  ProgramNode,
} from "./timeline/timeline-data";

/** 编辑坞形态：随动作序列库选中项变化 */
export type EditorDockMode = "sequence" | "empty";

export type ProgramItemInput = { kind: "sequence"; refId: number; channelIndex?: number };

/** 3D 手柄开始拖时每台物体改哪个位姿；blockId 为 null 时在 atMs 给它加一个 */
export type PoseHandleDragTarget = { objectId: number; blockId: string | null; atMs: number };

/** 3D 手柄拖到的值（绝对值，写入时按行程截断） */
export type PoseHandleDragUpdate = { objectId: number; values: Partial<Record<VirtualAxisId, number>> };

/** 在 3D 里拖了手柄、还没更新或添加的修改 */
export type PosePreview = {
  /** 当前右侧属性在编辑的物体；其余修改中的也保存在 values 中。 */
  activeObjectIds?: readonly number[];
  values: ReadonlyMap<number, VirtualAxisValues>;
  /** 每台改的是哪个位姿：开始拖时就定下，之后点别的模型、游标跟着走都不变 */
  targets: ReadonlyMap<number, PoseEditTarget>;
};

/** 全部保存的结果：blocked = 待修复、running = 对应动作正在运行，这些都留着草稿 */
export type SaveAllResult = { saved: number; blocked: string[]; running: string[] };

export type ActionBuilderContextValue = {
  /** 编辑器里看到的序列：有草稿的用草稿 */
  sequences: ActionSequenceConfig[];
  /** 有未保存草稿的序列 */
  draftSequenceIds: ReadonlySet<number>;
  sequence: ActionSequenceConfig | null;
  selectedSequenceId: number | null;
  selection: SequenceSelection;
  selectedBlockId: string | null;
  selectedObjectIds: number[];
  cursorMs: number;
  collisionSource: CollisionSource | null;
  collisionPreview: CollisionPreview | null;
  collisionObjectIds: readonly number[];
  inspectingCollision: boolean;
  setCollisionPreview: (preview: CollisionPreview | null) => void;
  handleLocateCollision: (ms: number) => void;
  /** 从时间轴以外（3D 里）跳了游标：每次加一，时间轴把游标移进视野 */
  cursorRevealRequestId: number;
  activeRightTab: ActionRightTab;
  /**
   * 「当前位置」开着（联机编辑）：3D 显示实时位置，选中的位姿就是 GO 目标。
   * 和「手动控制」页签同步：在「手动控制」页就开着，切到别的页签就关。
   */
  liveMode: boolean;
  setLiveMode: (on: boolean) => void;
  selectedProgramNodeId: string | null;
  contextSelection: ContextSelection | null;
  programs: ProgramNode[];
  timelineObjects: TimelineControlledObject[];
  getTimelineObject: (objectId: number) => TimelineControlledObject | undefined;
  sequenceMissingHint: boolean;
  /** 编辑坞当前形态 */
  dockMode: EditorDockMode;
  /** 时间轴比例尺（像素/秒）；刻度间隔自适应；有 min/max */
  timelinePxPerSecond: number;
  /** 剪贴板里有动作块（可来自别的序列或工程） */
  canPasteBlock: boolean;
  /** 剪贴板里从别的工程复制来的序列名；没有，或就是本工程的（本工程里用另存），为 null */
  foreignSequenceName: string | null;
  /** 运动区间阶段的填法（按时间 / 按速度），本次运行期间记住 */
  phaseInputMode: PhaseInputMode;
  handlePhaseInputModeChange: (mode: PhaseInputMode) => void;
  /** 时间轴看轨道还是曲线、曲线看哪根虚轴、看位置还是速度；离开动作页再回来也保持 */
  timelineViewMode: TimelineViewMode;
  handleTimelineViewModeChange: (mode: TimelineViewMode) => void;
  curveAxis: VirtualAxisId;
  handleCurveAxisChange: (axis: VirtualAxisId) => void;
  curveGraph: CurveGraph;
  handleCurveGraphChange: (graph: CurveGraph) => void;
  /** 轨道视图的曲线底图：只选了一个物体时铺它的曲线（虚轴、位置 / 速度同曲线视图） */
  curveUnderlay: boolean;
  handleCurveUnderlayChange: (on: boolean) => void;
  /** 选中位姿（同一时刻）时游标跳过去，默认开，本次运行期间记住 */
  poseCursorFollow: boolean;
  handlePoseCursorFollowChange: (on: boolean) => void;
  setActiveRightTab: (tab: ActionRightTab) => void;
  handleSequenceSelect: (sequenceId: number | null) => void;
  handleSelectionChange: (selection: SequenceSelection) => void;
  handleObjectSelect: (objectId: number) => void;
  handleObjectsSelect: (objectIds: number[]) => void;
  /** 轨道上点块时物体跟着块：只改物体选中，不清块的选中（全局选中由调用方一起改） */
  handleObjectsFollow: (objectIds: number[]) => void;
  /** reveal：从时间轴以外跳过去，时间轴把游标移进视野 */
  handleCursorChange: (ms: number, options?: { reveal?: boolean }) => void;
  handlePlaybackCursorChange: (ms: number) => void;
  /** 时间轴在播放（编辑坞报上来）：联机时影子不跟着游标走 */
  timelinePlaying: boolean;
  handleTimelinePlayingChange: (playing: boolean) => void;
  handleTimelineScrubbingChange: (scrubbing: boolean) => void;
  handleInsertTimelineBlock: (block: TimelineBlock) => boolean;
  handleReplaceTimelineBlock: (block: TimelineBlock) => boolean;
  handleApplyPoseAxisWrite: (blockIds: readonly string[], write: PoseAxisWrite) => boolean;
  /**
   * 一批位姿一起改，一次记一步撤销；没改成时说明原因。
   * live：拖动中连续调用，每次都从拖动开始时的序列算，松手调 handleBatchEditEnd
   */
  handleBatchEdit: (
    edit: (current: ActionSequenceConfig) => BatchResult,
    options?: { live?: boolean },
  ) => BatchResult;
  handleBatchEditEnd: () => void;
  /** 取当前：把物体的实时位置写进这些位姿里设定了值的轴 */
  handleUpdatePosesFromLive: (
    blockIds: readonly string[],
    liveFor: (objectId: number) => VirtualAxisValues | null,
  ) => void;
  /**
   * 整体缩放：选中的块从最早到最晚按新总时长等比伸缩，后面的块跟着挪；改不了时提示是哪台哪段。
   * live 为时间轴上拖动中（相对拖动开始），松手调 handleScaleTimelineBlocksEnd
   */
  handleScaleTimelineBlocks: (request: ScaleBlocksRequest, live?: boolean) => boolean;
  handleScaleTimelineBlocksEnd: () => void;
  /** 位姿某轴的经过速度：跟前段 / 跟后段，null 改回自动；带 profileWrite 时同一步改那段曲线 */
  handleSetPassSpeedMode: (
    blockId: string,
    axis: VirtualAxisId,
    mode: PassSpeedMode | null,
    profileWrite?: SegmentProfileWrite,
  ) => boolean;
  /** 在游标处插入变速点：给的区间里游标在中间的切开（曲线不变），切完选中后半段 */
  handleInsertSpeedPoints: (segmentKeys: readonly string[]) => boolean;
  /** 在游标处（或 atMs）引用另一条序列：位置不一样时前面自动加过渡，后面的块和标记往后让 */
  handleInsertSequenceRef: (sourceId: number, atMs?: number) => boolean;
  /** 展开引用：换成里面的块（和源序列不再关联）；不传时展开选中的引用 */
  handleExplodeSequenceRefs: (blockIds?: readonly string[]) => void;
  /** 曲线上拖位姿的值：这些位姿的这根轴都加 deltaValue（相对拖动开始） */
  handleDragPoseAxis: (blockIds: readonly string[], axis: VirtualAxisId, deltaValue: number) => void;
  handleDragPoseAxisEnd: () => void;
  /**
   * 3D 里点选 / 框选物体：游标处有它们的位姿就选中这些位姿，没有就只选物体。
   * selectionChanged 为这次点选改了全局选中（随后同步回来时不清位姿）
   */
  handleViewportObjectsPick: (objectIds: number[], selectionChanged: boolean) => void;
  /** 3D 里双击物体：游标跳到它最近的位姿并选中 */
  handleViewportObjectDoubleClick: (objectId: number) => void;
  /** 3D 位姿手柄开始拖：这一刻没有位姿的先加；返回 false 表示这次拖不了 */
  handlePoseHandleDragStart: (targets: readonly PoseHandleDragTarget[]) => boolean;
  handlePoseHandleDrag: (updates: readonly PoseHandleDragUpdate[]) => void;
  /** 松手（commit）或取消（回到拖动前），整次拖动一步撤销 */
  handlePoseHandleDragEnd: (commit: boolean) => void;
  posePreview: PosePreview | null;
  handlePosePreviewDragStart: (values: ReadonlyMap<number, VirtualAxisValues>) => boolean;
  handlePosePreviewDrag: (updates: readonly PoseHandleDragUpdate[]) => void;
  handlePosePreviewDragEnd: (commit: boolean) => void;
  handlePreviewPoseAxisWrite: (write: PoseAxisWrite) => void;
  clearPosePreview: () => void;
  handleResizeDynamicPreset: (blockId: string, startMs: number, endMs: number) => boolean;
  getTransitionDefaults: (
    resolved: ResolvedActionSequence,
    objectId: number,
  ) => { defaults: TransitionDefaults; limits: TransitionDefaults } | null;
  handleTransitionDefaultsChange: (objectId: number, value: TransitionDefaults | undefined) => boolean;
  handleUpdateSegmentSettings: (
    fromRef: string,
    toRef: string,
    settings: MotionSegmentSettings,
  ) => void;
  /** 多选运动区间改阶段：一次写多段曲线 */
  handleWriteSegmentProfiles: (writes: readonly SegmentProfileWrite[]) => boolean;
  /** 按速度改阶段：曲线时长跟着变，终点和这个物体后面的块一起平移；改不了时提示 */
  handleRetimeSegmentCurves: (writes: readonly SegmentRetimeWrite[]) => boolean;
  /** 位姿对齐：选中的运动区间整段平移到同时启动（start）或同时到达（end），对齐到游标或选中里最早 / 最晚 */
  handleAlignSegments: (
    segmentKeys: readonly string[],
    edge: SegmentAlignEdge,
    target: "cursor" | "extreme",
  ) => boolean;
  handleBlockDelete: (blockIds?: string | string[]) => void;
  /** 拆解预设：换成各物体的关键点位姿；不传时拆选中的预设 */
  handleExplodePresets: (blockIds?: readonly string[]) => void;
  /** 按当前坐标重排预设；不传角度沿用原方向，"auto" 重新取自动方向 */
  handleRelayoutPreset: (blockId: string, angleDeg?: number | "auto") => void;
  /** 在指定时刻（默认播放头）加标记并选中它，返回新标记的 id */
  handleAddMarker: (atMs?: number) => string | null;
  handleRenameMarker: (markerId: string, name: string) => boolean;
  handleSetMarkerTime: (markerId: string, atMs: number) => boolean;
  /** 拖标记：deltaMs 相对拖动开始；松手时调 handleShiftMarkersEnd */
  handleShiftMarkers: (markerIds: readonly string[], deltaMs: number) => void;
  handleShiftMarkersEnd: () => void;
  /** 不传时删选中的标记 */
  handleDeleteMarkers: (markerIds?: readonly string[]) => void;
  handleTrajectoryModeChange: (mode: TrajectoryMode) => void;
  handleLoopChange: (loop: boolean) => void;
  /** 单帧里走到这个位姿用的速度；rates 是各轴改完的全部设置，空对象就是都用搭建默认值 */
  handleMoveRatesChange: (blockId: string, rates: NonNullable<PoseBlock["moveRates"]>) => void;
  handleBlockCopy: () => void;
  handleBlockPaste: () => void;
  handleSequenceCopy: (sequenceId: number) => void;
  handleSequencePaste: () => void;
  /** 另存：把编辑器里看到的内容存成一条新序列，排在原序列后面并打开它；原序列和它的草稿不动。返回错误文案，成功为 null */
  handleSequenceSaveAs: (sequenceId: number, name: string) => string | null;
  handleTimelinePxPerSecondChange: (pxPerSecond: number) => void;
  /** 错峰：选中的区间（每台一段）到达不动，起点依次晚 gapMs 出发 */
  handleStaggerSegments: (keys: readonly string[], gapMs: number) => void;
  /** 存为造型：当前位置存成新的单帧动作序列「造型 N」，不切换正在编的序列 */
  handleSaveShape: (request: CapturedPoseRequest) => void;
  /** 游标处存为造型：序列在游标那一刻的值存成新的单帧动作序列 */
  handleSaveShapeAtCursor: () => void;
  /** 临时编排仅在时间轴显示，点击生成后才进入序列库。 */
  transitionDraft: { firstName: string; secondName: string } | null;
  handleReferencePair: (firstId: number, secondId: number) => boolean;
  handleGenerateTransition: () => boolean;
  handleCancelTransition: () => void;
  channelTransitionDraft: ChannelTransitionDraft | null;
  /** interval：定位到通道内第几段过渡，缺省为第一段 */
  handleEditChannelTransitions: (programId: string, chapterId: string, channelIndex: number, interval?: number) => boolean;
  handleSelectChannelTransition: (index: number, objectId?: number) => void;
  handleResetChannelTransition: () => void;
  handleSaveChannelTransitions: () => boolean;
  /** 通道过渡有未保存的修改，切换序列、通道或双选引用前等待确认 */
  transitionLeavePending: boolean;
  handleResolveTransitionLeave: (choice: "save" | "discard" | "stay") => void;
  /** 在游标处（或给定时刻）给这些物体加位姿 */
  handleCreatePose: (objectIds: number[], atMs?: number) => void;
  handleCreateSetEnabled: (objectIds: number[], enabled: boolean) => void;
  handleCreateSequence: (objectIds: number[]) => void;
  /** 保存当前位姿：有选中序列则在播放头加位姿，否则新建序列（不加入节目） */
  handleSaveCurrentPose: (request: CapturedPoseRequest) => void;
  /** 物体的实时位姿（虚轴1–3），拿不到时为 null；调用时读取，不随遥测重渲染 */
  getLivePose: (objectId: number) => ModelPose | null;
  /** 返回错误文案；成功或名称未变化时返回 null */
  /** 不传 sequenceId 时重命名选中的序列 */
  handleRenameSequence: (name: string, sequenceId?: number) => string | null;
  handleDeleteSequence: () => void;
  handleApplyStaticPreset: (presetId: string, objectIds: number[]) => void;
  handleApplyDynamicPreset: (presetId: string, objectIds: number[]) => void;
  handleProgramNodeSelect: (nodeId: string) => void;
  handleProgramItemNoteChange: (programId: string, chapterId: string, index: number, refId: number, text: string, entryId?: string) => boolean;
  handleChapterAdd: () => void;
  handleChapterRename: (programId: string, chapterId: string, name: string) => boolean;
  handleChannelNoteChange: (programId: string, chapterId: string, channel: number, text: string) => boolean;
  handleProgramItemInsert: (chapterId: string, item: ProgramItemInput, index?: number, programId?: string) => void;
  handleProgramItemRemove: (chapterId: string, index: number, programId?: string, entryId?: string) => void;
  handleProgramItemMove: (chapterId: string, fromIndex: number, toIndex: number, channelIndex?: number, programId?: string, entryId?: string) => void;
  /** 把选中序列的草稿保存到节目列表（不是保存工程）；待修复时提示先修复 */
  handleSave: () => void;
  /** 保存所有能保存的草稿（离开动作页时）；待修复的、动作正在运行的不保存、留着草稿 */
  handleSaveAll: () => SaveAllResult;
  /** 动作编辑页自己的撤销 / 重做（和搭建的工程历史分开），含序列内容和重命名、新建、删除、改节目 */
  canUndoEdit: boolean;
  canRedoEdit: boolean;
  handleUndoEdit: () => boolean;
  handleRedoEdit: () => boolean;
  /** 最近一次非跟踪 motion 写回失败原因；成功后清空 */
  lastPersistError: string | null;
  /** 位姿拖拽松开 / 调参提交后刷新的序列校验（含电机叠加超速、角度保护） */
  sequenceIssues: SequenceIssue[];
};
