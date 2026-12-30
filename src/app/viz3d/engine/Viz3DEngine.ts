import "../babylon/side-effects";
import { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import { _CommonDispose } from "@babylonjs/core/Engines/engine.common";
import { Engine } from "@babylonjs/core/Engines/engine";
import { WebGPUEngine } from "@babylonjs/core/Engines/webgpuEngine";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Camera } from "@babylonjs/core/Cameras/camera";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import type { Scene } from "@babylonjs/core/scene";
import { CreateScreenshotUsingRenderTargetAsync } from "@babylonjs/core/Misc/screenshotTools";
import { Emitter } from "../events";
import type { DisplayLengthUnit } from "@/app/project/display-length-units";
import type {
  AlignAxis,
  AlignEdge,
  BoundingBoxKind,
  CameraPose,
  CellOrientation,
  Disposable,
  DriveUnitLabelFields,
  LoadModelOptions,
  ModelLoadedPayload,
  PivotChangePayload,
  RecordingOptions,
  RecordingStatePayload,
  SceneObjectConfig,
  SceneObjectStatus,
  ScreenRect,
  PickArea,
  PickTarget,
  SelectionMode,
  SetupMotionRangePreview,
  PickMode,
  SlotRect,
  TelemetrySnapshotInput,
  ToolMode,
  TransformEndPayload,
  TransformMode,
  Vec3,
  GridSizeM,
  HoistTravelInput,
  MotorTagAnchor,
  MotorTagCell,
  SavedView,
  ViewPreset,
  ViewportCellId,
  ViewportLayout,
  ViewportSplit,
  ViewportState,
  VirtualAxisId,
  VirtualAxisValues,
  Viz3DColorMap,
  Viz3DOptions,
} from "../types";
import { DEFAULT_GRID_SIZE_M, normalizeGridSizeM } from "../helpers/grid-config";
import { mergeFocusBounds, resolveFocusFit, type FocusBounds } from "../cameras/camera-focus";
import { recordPreviewVideo } from "../output/record-preview-video";
import { VideoRecorder, isRecordingSupported } from "../output/VideoRecorder";
import { canEditObjectFromStatus } from "../state/object-edit-lock";
import { ModelLoader, resolveModelCacheId } from "../loaders/ModelLoader";
import { TelemetryController } from "../state/TelemetryController";
import { SceneManager } from "./SceneManager";
import { domGetCssVar, readThemeColors } from "./ThemeBridge";
import { SceneObject } from "../objects/SceneObject";
import { SceneObjectRegistry } from "../objects/SceneObjectRegistry";
import {
  shouldShowTransformCenterMarker,
  TransformCenterMarker,
} from "../objects/TransformCenterMarker";
import { SelectionManager } from "../state/SelectionManager";
import { MotorSelectionManager } from "../state/MotorSelectionManager";
import { SelectionBoxManager } from "../state/SelectionBoxManager";
import { PickController } from "../picking/PickController";
import { objectModeSelection } from "../picking/object-mode-pick";
import { raycastGroundPlane } from "../picking/raycast-ground";
import { ViewportManager } from "../viewports/ViewportManager";
import { clipRectToCell } from "../viewports/ViewportLayout";
import { projectWorldToCell } from "../viewports/project-to-cell";
import { ViewportSaver } from "../cameras/ViewportSaver";
import { alignByBounds, distributeByBounds, type AlignBoundsItem } from "../tools/SceneBuildTools";
import {
  computeAxisScreenDirections,
  DEFAULT_AXIS_SCREEN_DIRECTIONS,
  type AxisScreenDirections,
} from "../tools/axis-screen-direction";
import { TransformController } from "../tools/TransformController";
import {
  intersectModelRotationAxes,
  resolveModelRotationAxes,
} from "../tools/rotation-xy-constraint";
import { MultiTransformPivot, computeSelectionCentroid } from "../tools/multi-transform-pivot";
import { SingleTransformPivot } from "../tools/single-transform-pivot";
import { shouldAbortFailedTransformCommit } from "../tools/transform-commit-guard";
import {
  applyWorldTransform,
  applyWorldTransformUnderParent,
  readWorldTransform,
  refreshWorldMatrixChain,
} from "../tools/read-world-transform";
import {
  resolveTransformCenterOffset,
  type TransformCenterPreset,
} from "../tools/transform-center";
import { BoundingBox } from "../state/BoundingBox";
import { MeasureTool, type MeasureState } from "../measure/MeasureTool";
import { MeasureOverlay } from "../measure/MeasureOverlay";
import { formatMeasureLength, rulerLengthMm } from "../measure/measure-rulers";
import { projectRulerToCell } from "../measure/project-ruler";
import { resolveMeasurePoint } from "../measure/resolve-measure-point";
import { mergeBoxSelection, selectIdsInScreenRect, type BoxSelectMode } from "../picking/box-select-screen";
import { isTransformToolMode } from "../tool-mode";
import { PRESET_LIGHT_LAYER, TOP_VIEW_CAPTURE_LAYER } from "../babylon/layers";
import {
  getWorldBounds,
  type WorldBounds,
} from "../babylon/utils";
import type { SceneObjectHandle } from "../objects/SceneObjectRegistry";
import {
  DEFAULT_TOP_VIEW_MAX_EDGE_PX,
  resolveTopViewBoundsMm,
  resolveTopViewPixelSize,
  type CaptureObjectTopViewOptions,
  type ObjectTopViewCapture,
} from "./capture-object-top-view";
import { resolveVirtualAxisTransform } from "../telemetry/virtual-axis-mapper";
import { GoShadowController, type GoShadowEntry } from "../state/GoShadowController";
import { SetupMotionRangeController } from "../state/SetupMotionRangeController";
import { SetupMotionRangeOverlay } from "../state/SetupMotionRangeOverlay";
import {
  SequencePreviewController,
  type SequencePreviewEntries,
} from "../state/SequencePreviewController";
import { DimmedObjects } from "../state/DimmedObjects";
import {
  DEFAULT_HOIST_LABEL_MODE,
  parseHoistLabelMode,
  resolveHoistLabelText,
  type HoistLabelMode,
} from "../hoist-label-mode";
import {
  PoseHandleController,
  type ActionIssueOutline,
  type PoseHandleHost,
  type TurnArc,
} from "../pose-handles/PoseHandleController";
import { PoseHandleOverlay } from "../pose-handles/PoseHandleOverlay";
import type { MotionPathSample } from "../pose-handles/motion-path-types";
import type {
  PoseFormationEvent,
  PoseFormationInfo,
  PoseFormationRequest,
} from "../pose-handles/pose-formation";
import type { PoseWorldBox } from "../pose-handles/pose-handle-kinematics";
import type { CellProjector } from "../pose-handles/pose-handle-layout";
import { normalizeVec, subVec, type Pt, type Ray as PoseRay } from "../pose-handles/pose-handle-math";
import type {
  PoseHandleBlockedEvent,
  PoseHandleDragEndEvent,
  PoseHandleDragEvent,
  PoseHandleDragStartEvent,
  PoseHandleTarget,
} from "../pose-handles/pose-handle-types";

export type { CaptureObjectTopViewOptions, ObjectTopViewCapture } from "./capture-object-top-view";

export type Viz3DEventMap = {
  ready: void;
  resize: SlotRect;
  selectionChange: string[];
  motorSelectionChange: string[];
  objectClick: { id: string | null; mode: SelectionMode };
  pickClick: { target: PickTarget | null; mode: SelectionMode; clearOnMiss: boolean };
  viewChange: ViewPreset;
  gridSizeChange: GridSizeM;
  layoutChange: ViewportLayout;
  /** 布局、分隔、当前格、最大化或某格视角 / 投影 / 跟随变化 */
  viewportChange: ViewportState;
  modeChange: ToolMode;
  transformStart: { id: string };
  transformEnd: TransformEndPayload;
  transformEndBatch: TransformEndPayload[];
  transformCancel: void;
  modelLoaded: ModelLoadedPayload;
  /** 测量标尺增删改、选中或吸附开关变化 */
  measureChange: MeasureState;
  recordingState: RecordingStatePayload;
  hoistLabelModeChange: HoistLabelMode;
  axisScreenChange: AxisScreenDirections;
  /** 框选（物体模式）结束：选中了哪些 */
  boxSelect: { ids: string[]; mode: BoxSelectMode };
  /** 双击物体（空白处为 null） */
  objectDoubleClick: { id: string | null };
  /** 动作页位姿手柄：开始拖、拖动中、松手 / 取消、按在拖不了的手柄上 */
  poseHandleDragStart: PoseHandleDragStartEvent;
  poseHandleDrag: PoseHandleDragEvent;
  poseHandleDragEnd: PoseHandleDragEndEvent;
  poseHandleBlocked: PoseHandleBlockedEvent;
  /** 动作页右键队形：算好的各台虚轴 1，交给动作编辑器写进位姿 */
  poseFormation: PoseFormationEvent;
  /** 动作页位姿手柄的目标换了（右键菜单据此刷新队形工具） */
  poseHandlesChange: void;
};

export class Viz3DEngine implements Disposable {
  readonly events = new Emitter<Viz3DEventMap>();

  private canvas: HTMLCanvasElement | null = null;
  private babylonEngine: AbstractEngine | null = null;
  /** 使异步 WebGPU 初始化可被 unmount 取消 */
  private mountGeneration = 0;
  private pixelRatioCap = 2;
  private sceneManager: SceneManager | null = null;
  private objectRegistry: SceneObjectRegistry | null = null;
  private selectionManager: SelectionManager | null = null;
  private motorSelectionManager: MotorSelectionManager | null = null;
  private pickController: PickController | null = null;
  private viewportManager: ViewportManager | null = null;
  private axisScreenDirections: AxisScreenDirections = DEFAULT_AXIS_SCREEN_DIRECTIONS;
  private readonly viewportSaver = new ViewportSaver();
  private mode: ToolMode = "select";
  private hoistLabelMode: HoistLabelMode = DEFAULT_HOIST_LABEL_MODE;
  private videoRecorder: VideoRecorder | null = null;
  private previewVideo: AbortController | null = null;
  private colors = readThemeColors(domGetCssVar);
  private telemetryController: TelemetryController | null = null;
  private goShadowController: GoShadowController | null = null;
  private setupMotionRangeController: SetupMotionRangeController | null = null;
  private setupMotionRangeOverlay: SetupMotionRangeOverlay | null = null;
  private sequencePreviewController: SequencePreviewController | null = null;
  private poseHandles: PoseHandleController | null = null;
  private poseHandleOverlay: PoseHandleOverlay | null = null;
  private poseHandleTargets: PoseHandleTarget[] = [];
  private sharedPoseHandle = false;
  private actionIssueOutlines: readonly ActionIssueOutline[] = [];
  private turnArcs: readonly TurnArc[] = [];
  private setupMotionRangePreview: readonly SetupMotionRangePreview[] = [];
  /** 动作页成员标识：非成员 visibility 0.7；跨 unmount 保留，dispose 时清空 */
  private readonly dimmedObjects = new DimmedObjects();
  /** 吊点电机的实时情况（key = motorId）；跨 setObjects 保留，新建的吊点也立即显示 */
  private hoistTravel: ReadonlyMap<string, HoistTravelInput> = new Map();
  private pickAreas: readonly PickArea[] = [];
  /** Session display unit for telemetry labels; default mm until React injects. */
  private displayLengthUnit: DisplayLengthUnit = "mm";
  private slotElement: HTMLElement | null = null;
  private transformController: TransformController | null = null;
  private readonly boundingBoxes = new Map<string, BoundingBox>();
  private modelLoader: ModelLoader | null = null;
  /** 标尺数据跟引擎走：画布重挂、切页面都保留，换工程时清空 */
  private readonly measureTool = new MeasureTool(
    (x, y, cellId, options) => this.resolveMeasurePointAt(x, y, cellId, options),
    (rulers, cellId) => this.projectRulersInCell(rulers, cellId),
    () => this.events.emit("measureChange", this.measureTool.getState()),
  );
  private measureOverlay: MeasureOverlay | null = null;
  /** 标尺属于哪个工程；undefined = 还没设置过 */
  private measureProjectId: string | null | undefined = undefined;
  private boxSelectEnabled = true;
  private pickMode: PickMode = "object";
  /** 点选、框选都跳过的物体（工程物体 id），如控制页、动作页的占位物体 */
  private unpickableSnapshotIds: ReadonlySet<string> = new Set();
  /** 搭建界面专属：变换中心标记等场景编辑可视化 */
  private sceneEditEnabled = false;
  private selectionBoxManager: SelectionBoxManager | null = null;
  private transformCenterMarker: TransformCenterMarker | null = null;
  private singleTransformPivot: SingleTransformPivot | null = null;
  private singleTransformMemberId: string | null = null;
  private multiTransformPivot: MultiTransformPivot | null = null;
  private multiTransformMemberIds: string[] = [];
  private mounted = false;
  private visibilityHandler: (() => void) | null = null;
  /** mount 异步完成前暂存，bootstrap 后刷入 */
  private pendingSavedView: SavedView | null = null;

  mount(canvas: HTMLCanvasElement, options: Viz3DOptions = {}): void {
    if (this.mounted && this.canvas === canvas) {
      this.resize();
      return;
    }

    this.unmount();

    this.canvas = canvas;
    this.slotElement = canvas.parentElement;
    this.pixelRatioCap = options.pixelRatioCap ?? 2;
    canvas.style.touchAction = "none";

    const generation = ++this.mountGeneration;
    this.mounted = true;
    // 由调用方在 mount 后再次 applySavedView；避免刷入上一次工程的 pending
    this.pendingSavedView = null;

    const hostDocument = canvas.ownerDocument;
    this.visibilityHandler = () => {
      if (!this.babylonEngine || !this.mounted) {
        return;
      }
      if (hostDocument.hidden) {
        this.babylonEngine.stopRenderLoop();
        return;
      }
      this.babylonEngine.runRenderLoop(() => {
        this.renderFrame();
      });
    };
    hostDocument.addEventListener("visibilitychange", this.visibilityHandler);

    void this.bootstrapAndStart(generation);
  }

  unmount(): void {
    this.mountGeneration += 1;

    if (!this.mounted && !this.babylonEngine) {
      return;
    }

    this.previewVideo?.abort();
    this.cancelRecording();
    this.babylonEngine?.stopRenderLoop();

    if (this.visibilityHandler) {
      this.canvas?.ownerDocument.removeEventListener("visibilitychange", this.visibilityHandler);
      this.visibilityHandler = null;
    }

    this.releaseSingleTransform();
    this.singleTransformPivot?.dispose();
    this.singleTransformPivot = null;

    this.releaseMultiTransform();
    this.multiTransformPivot?.dispose();
    this.multiTransformPivot = null;

    this.transformController?.dispose();
    this.transformController = null;

    this.transformCenterMarker?.dispose();
    this.transformCenterMarker = null;

    this.boundingBoxes.forEach((bbox) => bbox.dispose());
    this.boundingBoxes.clear();

    this.selectionBoxManager?.dispose();
    this.selectionBoxManager = null;

    this.setupMotionRangeController?.dispose();
    this.setupMotionRangeController = null;
    this.setupMotionRangeOverlay?.dispose();
    this.setupMotionRangeOverlay = null;


    this.objectRegistry?.dispose();
    this.objectRegistry = null;
    this.selectionManager = null;
    this.motorSelectionManager = null;
    this.pickController = null;

    this.modelLoader?.dispose();
    this.modelLoader = null;

    this.telemetryController?.dispose();
    this.telemetryController = null;

    this.goShadowController?.dispose();
    this.goShadowController = null;

    this.sequencePreviewController?.dispose();
    this.sequencePreviewController = null;

    this.measureTool.cancelDrag();
    this.measureOverlay?.dispose();
    this.measureOverlay = null;

    this.poseHandles?.dispose();
    this.poseHandles = null;
    this.poseHandleOverlay?.dispose();
    this.poseHandleOverlay = null;

    this.viewportManager?.dispose();
    this.viewportManager = null;
    // 保留 pendingSavedView：remount 后仍可刷入（ViewportSlot 也会再推一次）

    this.sceneManager?.dispose();
    this.sceneManager = null;

    this.babylonEngine?.dispose();
    this.babylonEngine = null;

    this.canvas = null;
    this.slotElement = null;
    this.mounted = false;
  }

  resize(): void {
    if (!this.babylonEngine || !this.canvas) {
      return;
    }

    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }

    const ratio = Math.min(
      this.canvas.ownerDocument.defaultView?.devicePixelRatio || 1,
      this.pixelRatioCap,
    );
    // setHardwareScalingLevel internally calls engine.resize() which sets
    // canvas.width = clientWidth / scalingLevel = clientWidth * ratio (DPR-scaled).
    // DO NOT call setSize() afterward — that would override the DPR-scaled canvas
    // back to CSS dimensions, causing scene.pick to double-scale its coordinates.
    this.babylonEngine.setHardwareScalingLevel(1 / ratio);

    this.events.emit("resize", {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    });
  }

  /** @deprecated continuous render loop handles frames */
  invalidate(): void {
    // no-op
  }

  getCanvasDocument(): Document | null {
    return this.canvas?.ownerDocument ?? null;
  }

  getSlotRect(): SlotRect {
    if (!this.canvas) {
      return { left: 0, top: 0, width: 0, height: 0 };
    }
    const rect = this.canvas.getBoundingClientRect();
    return {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    };
  }

  setGridVisible(visible: boolean): void {
    if (!this.sceneManager || (this.getGridSize() !== 0) === visible) return;
    this.sceneManager.setGridVisible(visible);
    this.events.emit("gridSizeChange", this.getGridSize());
  }

  getGridSize(): GridSizeM {
    return this.sceneManager?.getGridSize() ?? DEFAULT_GRID_SIZE_M;
  }

  setGridSize(size: GridSizeM): void {
    const next = normalizeGridSizeM(size);
    if (!this.sceneManager) return;
    if (this.sceneManager.getGridSize() === next) return;
    this.sceneManager.setGridSize(next);
    this.events.emit("gridSizeChange", next);
  }

  getHoistLabelMode(): HoistLabelMode {
    return this.hoistLabelMode;
  }

  setHoistLabelMode(mode: HoistLabelMode): void {
    const next = parseHoistLabelMode(mode);
    if (this.hoistLabelMode === next) return;
    this.hoistLabelMode = next;
    for (const handle of this.objectRegistry?.list() ?? []) {
      handle.refreshHoistLabels(next);
    }
    this.events.emit("hoistLabelModeChange", next);
  }

  setAxesVisible(_visible: boolean): void {
    // axes helper not implemented
  }

  setTheme(): void {
    this.colors = readThemeColors(domGetCssVar);
    this.sceneManager?.applyColors(this.colors);
    this.objectRegistry?.applyColors(this.colors);
    this.selectionBoxManager?.setColor(primaryColorHex(this.colors));
    this.transformCenterMarker?.setColor(this.colors.warning);
  }

  setObjects(configs: SceneObjectConfig[]): void {
    const shouldReattach = this.releaseTransformAttachmentsForObjectSync();
    this.objectRegistry?.sync(configs);
    this.applyDimmedObjects();
    this.applyHoistTravel();
    this.syncTransformRotationAxes();
    if (shouldReattach) {
      this.syncTransformAttachment();
    }
  }

  updateObject(id: string, config: SceneObjectConfig): void {
    const shouldReattach = this.releaseTransformAttachmentsForObjectSync();
    this.objectRegistry?.get(id)?.applyConfig(config);
    this.objectRegistry?.syncMountParents();
    this.applyDimmedObjects();
    this.applyHoistTravel();
    this.syncTransformRotationAxes();
    if (shouldReattach) {
      this.syncTransformAttachment();
    }
  }

  removeObject(id: string): void {
    const shouldReattach = this.releaseTransformAttachmentsForObjectSync();
    this.objectRegistry?.remove(id);
    if (this.getSelection().includes(id)) {
      this.setSelection(this.getSelection().filter((value) => value !== id));
      return;
    }
    if (shouldReattach) {
      this.syncTransformAttachment();
    }
  }

  getObjectIds(): string[] {
    return this.objectRegistry?.list().map((handle) => handle.id) ?? [];
  }

  setStatus(id: string, status: SceneObjectStatus | undefined): void {
    this.objectRegistry?.get(id)?.setStatus(status);
  }

  setSelection(ids: string[]): void {
    this.selectionManager?.set(ids);
  }

  getSelection(): string[] {
    return this.selectionManager?.getSelection() ?? [];
  }

  clearSelection(): void {
    this.selectionManager?.clear();
  }

  /** 首个选中电机；无选中为 null */
  getMotorSelection(): string | null {
    return this.motorSelectionManager?.getSelection()[0] ?? null;
  }

  getMotorSelectionIds(): string[] {
    return this.motorSelectionManager?.getSelection() ?? [];
  }

  setMotorSelection(id: string | null): void {
    this.setMotorSelectionIds(id ? [id] : []);
  }

  setMotorSelectionIds(ids: readonly string[]): void {
    if (ids.length > 0) {
      this.selectionManager?.clear();
    }
    this.motorSelectionManager?.set(ids);
  }

  clearMotorSelection(): void {
    this.motorSelectionManager?.clear();
  }

  /** 相机位姿；缺省为当前格 */
  getPose(cellId?: ViewportCellId): CameraPose | null {
    if (!this.viewportManager) return null;
    return cellId ? this.viewportManager.getCell(cellId).getPose() : this.viewportManager.getPose();
  }

  observeCellOrientation(id: ViewportCellId, listener: (orientation: CellOrientation) => void): () => void {
    return this.viewportManager?.getCell(id).observeOrientation(listener) ?? (() => {});
  }

  /** 当前格切透视 / 正交 */
  setOrthographicEnabled(enabled: boolean): void {
    if (!this.viewportManager) return;
    this.setCellOrthographic(this.viewportManager.getActiveCellId(), enabled);
  }

  isOrthographic(): boolean {
    return this.viewportManager?.getActiveCell().isOrthographic() ?? false;
  }

  getViewPreset(): ViewPreset {
    return this.viewportManager?.getActiveCell().getPreset() ?? "persp";
  }

  getViewportState(): ViewportState | null {
    return this.viewportManager?.getState() ?? null;
  }

  setActiveCell(id: ViewportCellId): void {
    this.viewportManager?.setActiveCell(id);
  }

  /** 画布坐标所在的格设为当前格；返回该格 */
  activateCellAt(canvasX: number, canvasY: number): ViewportCellId | null {
    const id = this.getCellIdAt(canvasX, canvasY);
    if (id) {
      this.setActiveCell(id);
    }
    return id;
  }

  getCellIdAt(canvasX: number, canvasY: number): ViewportCellId | null {
    return this.viewportManager?.getCellIdAt(canvasX, canvasY, this.getLocalSlotRect()) ?? null;
  }

  /** 格子在画布里的矩形（CSS px） */
  getCellRect(id: ViewportCellId): SlotRect | null {
    return this.viewportManager?.getCellRect(id, this.getLocalSlotRect()) ?? null;
  }

  toggleMaximizeCell(id: ViewportCellId): void {
    this.viewportManager?.toggleMaximize(id);
  }

  setCellView(id: ViewportCellId, preset: ViewPreset, preserveFraming = false): void {
    if (!this.viewportManager) return;
    this.viewportManager.setCellView(id, preset, preserveFraming);
    if (id === this.viewportManager.getActiveCellId()) {
      this.events.emit("viewChange", preset);
    }
  }

  setCellOrthographic(id: ViewportCellId, enabled: boolean): void {
    if (!this.viewportManager) return;
    this.viewportManager.setCellOrthographic(id, enabled);
    if (id === this.viewportManager.getActiveCellId()) {
      this.events.emit("viewChange", this.viewportManager.getCell(id).getPreset());
    }
  }

  setCellFollowTarget(id: ViewportCellId, objectId: string | null): void {
    this.viewportManager?.setCellFollowTarget(id, objectId);
  }

  private emitViewportState(): void {
    const state = this.viewportManager?.getState();
    if (state) {
      this.events.emit("viewportChange", state);
    }
  }

  private emitLayoutChangeIfNeeded(before: ViewportLayout): void {
    const after = this.viewportManager?.getLayout();
    if (after && after !== before) {
      this.events.emit("layoutChange", after);
    }
  }

  getSavedView(): SavedView | null {
    if (!this.viewportManager) return null;
    return {
      ...this.viewportManager.getSavedView(),
      gridSize: this.getGridSize(),
    };
  }

  /** 同一工程重开会复用画布。上次启动失败时重新挂载，启动中或已有场景时只恢复视图。 */
  restoreProjectView(canvas: HTMLCanvasElement, view: SavedView): void {
    if (this.canvas !== canvas) this.mount(canvas);
    this.applySavedView(view);
  }

  applySavedView(view: SavedView): void {
    if (!this.viewportManager) {
      this.pendingSavedView = view;
      return;
    }
    const before = this.viewportManager.getLayout();
    this.viewportManager.applySavedView(view);
    this.setGridSize(view.gridSize);
    this.pendingSavedView = null;
    this.emitLayoutChangeIfNeeded(before);
    this.events.emit("viewChange", this.getViewPreset());
  }

  /** 截当前格为 PNG data URL（最长边约 960px）；多格时只截当前那一格 */
  captureCoverPngBase64(): string | null {
    const src = this.canvas;
    const engine = this.babylonEngine;
    if (!src || !engine || !this.sceneManager || !this.viewportManager) return null;
    if (src.clientWidth <= 0 || src.clientHeight <= 0 || src.width <= 0 || src.height <= 0) return null;
    try {
      // WebGPU 呈现后可回收上一帧的纹理；在保存操作里提交新帧并立即复制当前格。
      engine.beginFrame();
      try {
        this.renderFrame();
      } finally {
        engine.endFrame();
      }
      const crop = this.resolveCoverCrop(src.width, src.height);
      if (crop.width <= 0 || crop.height <= 0) return null;
      const scale = Math.min(1, 960 / Math.max(crop.width, crop.height));
      const offscreen = src.ownerDocument.createElement("canvas");
      offscreen.width = Math.max(1, Math.round(crop.width * scale));
      offscreen.height = Math.max(1, Math.round(crop.height * scale));
      const ctx = offscreen.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(src, crop.left, crop.top, crop.width, crop.height, 0, 0, offscreen.width, offscreen.height);
      // 正常场景的背景不透明。空帧交给保存流程保留原有封面。
      const { data } = ctx.getImageData(0, 0, offscreen.width, offscreen.height);
      for (let alphaIndex = 3; alphaIndex < data.length; alphaIndex += 4) {
        if (data[alphaIndex] > 0) return offscreen.toDataURL("image/png");
      }
      return null;
    } catch {
      return null;
    }
  }

  /** 当前格在画布像素坐标里的范围；单视图就是整块画布 */
  private resolveCoverCrop(canvasW: number, canvasH: number): SlotRect {
    const full = { left: 0, top: 0, width: canvasW, height: canvasH };
    const manager = this.viewportManager;
    const cssW = this.canvas?.clientWidth ?? 0;
    const cssH = this.canvas?.clientHeight ?? 0;
    if (!manager || cssW <= 0 || cssH <= 0) return full;
    const rect = manager.getCellRect(manager.getActiveCellId(), {
      left: 0,
      top: 0,
      width: cssW,
      height: cssH,
    });
    if (!rect) return full;
    const sx = canvasW / cssW;
    const sy = canvasH / cssH;
    return {
      left: Math.round(rect.left * sx),
      top: Math.round(rect.top * sy),
      width: Math.round(rect.width * sx),
      height: Math.round(rect.height * sy),
    };
  }

  /**
   * Offscreen ortho top-down of one controlled object in local XZ.
   * Does not mutate the live viewport camera.
   * Aligns with MultiPointAxesCanvas: svgX=-x, svgY=z; units mm vs Babylon m.
   */
  async captureObjectTopViewPng(
    objectId: string,
    options?: CaptureObjectTopViewOptions,
  ): Promise<ObjectTopViewCapture | null> {
    const scene = this.sceneManager?.scene;
    const engine = this.babylonEngine;
    const handle = this.objectRegistry?.get(objectId);
    if (!scene || !engine || !handle) return null;

    const dims = handle.getConfig().dimensions;
    const boundsMm = resolveTopViewBoundsMm(dims);
    const pixels = resolveTopViewPixelSize(dims, options?.maxEdgePx ?? DEFAULT_TOP_VIEW_MAX_EDGE_PX);
    if (!boundsMm || !pixels) return null;

    const halfW = dims.w / 2;
    const halfD = dims.d / 2;
    const visual = asTransformNode(handle.selectionBoundsTarget);
    const meshes = visual.getChildMeshes(false);
    if (meshes.length === 0) return null;

    const savedLayerMasks = meshes.map((mesh) => mesh.layerMask);
    this.transformController?.setHelperVisible(false);

    const camera = new FreeCamera(
      `viz3d-top-capture-${objectId}`,
      new Vector3(0, Math.max(dims.h, 0.5) + 1, 0),
      scene,
      false,
    );
    camera.parent = visual;
    camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
    // Flip X so screen-right = model -X (matches svgX = -x). Top = model -Z (matches svgY = z).
    camera.orthoLeft = halfW;
    camera.orthoRight = -halfW;
    camera.orthoTop = halfD;
    camera.orthoBottom = -halfD;
    camera.minZ = 0.01;
    camera.maxZ = Math.max(dims.h, 0.5) * 4 + 10;
    // Look down local -Y with camera up along local -Z.
    camera.rotation.set(Math.PI / 2, Math.PI, 0);
    camera.layerMask = TOP_VIEW_CAPTURE_LAYER;

    try {
      for (const mesh of meshes) {
        if (mesh.name.includes("viz3d-front-marker")) continue;
        mesh.layerMask = TOP_VIEW_CAPTURE_LAYER | (mesh.layerMask & PRESET_LIGHT_LAYER);
      }

      const pngBase64 = await CreateScreenshotUsingRenderTargetAsync(
        engine,
        camera,
        { width: pixels.widthPx, height: pixels.heightPx },
        "image/png",
        1,
        true,
        undefined,
        false,
        false,
        true,
      );

      if (!pngBase64) return null;
      return {
        pngBase64,
        boundsMm,
        widthPx: pixels.widthPx,
        heightPx: pixels.heightPx,
      };
    } catch {
      return null;
    } finally {
      meshes.forEach((mesh, index) => {
        mesh.layerMask = savedLayerMasks[index] ?? 0x0fffffff;
      });
      camera.dispose();
      if (isTransformToolMode(this.mode)) {
        this.transformController?.setHelperVisible(true);
      }
    }
  }

  /**
   * 已绑电机的吊点和位置线线头落在每一格的哪里（画布坐标），给电机牌子定位。
   * 吊点、线头都不在格子里的不给；有一头在相机后面时投影不可信，两头都用看得见的那一头。
   */
  getMotorTagCells(): MotorTagCell[] {
    const manager = this.viewportManager;
    if (!manager || !this.objectRegistry) return [];
    const motors = this.objectRegistry.list().flatMap((handle) =>
      (handle.getConfig().hoistAxes ?? []).flatMap((axis) => {
        const ends = axis.motorId ? handle.getHoistTravelEnds(axis.motorId) : undefined;
        if (!axis.motorId || !ends) return [];
        const label = resolveHoistLabelText(this.hoistLabelMode, axis.index, axis.motorDisplayIndex);
        return [{ motorId: axis.motorId, objectId: handle.id, axisIndex: axis.index, label, ends }];
      }),
    );
    return manager.getCellRects(this.getLocalSlotRect()).map(({ id, rect }) => {
      const camera = manager.getCell(id).camera;
      const anchors = motors.flatMap(({ ends, ...motor }): MotorTagAnchor[] => {
        const hoist = projectWorldToCell(ends.hoist, camera, rect);
        const end = projectWorldToCell(ends.end, camera, rect);
        if (!hoist.visible && !end.visible) return [];
        const from = hoist.inFront ? hoist : end;
        const to = end.inFront ? end : hoist;
        return [{ ...motor, hoist: { x: from.x, y: from.y }, end: { x: to.x, y: to.y } }];
      });
      return { rect, anchors };
    });
  }

  /**
   * 画布上的牌子占的地方：单击落在里面就选它代表的电机。
   * 牌子自己不接指针，所以在牌子上拖动、滚轮缩放、触屏手势和在画布上一样。
   */
  setPickAreas(areas: readonly PickArea[]): void {
    this.pickAreas = areas;
  }

  /** 当前格切到预设视角 */
  setView(preset: ViewPreset): void {
    if (!this.viewportManager) return;
    this.setCellView(this.viewportManager.getActiveCellId(), preset);
  }

  /** 单 / 双 / 四视图（所有页面共用一套） */
  setLayout(layout: ViewportLayout): void {
    if (!this.viewportManager) return;
    const before = this.viewportManager.getLayout();
    this.viewportManager.setLayout(layout);
    this.emitLayoutChangeIfNeeded(before);
  }

  getLayout(): ViewportLayout {
    return this.viewportManager?.getLayout() ?? "single";
  }

  setSplit(split: ViewportSplit): void {
    this.viewportManager?.setSplit(split);
  }

  getSplit(): ViewportSplit {
    return this.viewportManager?.getSplit() ?? { x: 0.5, y: 0.5 };
  }

  setMode(mode: ToolMode): void {
    if (mode !== "measure") {
      this.measureTool.cancelDrag();
    }
    this.mode = mode;
    this.applyModeCursor();

    if (isTransformToolMode(mode)) {
      this.ensureTransformController();
      this.transformController?.setHelperVisible(true);
      this.transformController?.setMode(mode);
      this.transformController?.setEnabled(true);
      this.syncTransformAttachment();
    } else {
      this.teardownTransformUI();
    }

    this.setOrbitEnabled(true);
    this.events.emit("modeChange", mode);
  }

  /** 菜单打开等场合临时停掉轨道输入；恢复时各格按正交 / 跟随重新锁旋转 */
  setOrbitEnabled(enabled: boolean): void {
    this.viewportManager?.setOrbitEnabled(enabled);
  }

  /**
   * 双指拖动转视角、捏合缩放，始终作用于第一根手指按下时激活的格。
   * 转动的方向、灵敏度同鼠标拖转；正交 / 跟随时同样不转，仍可缩放。
   */
  orbitAndZoomTouch(dx: number, dy: number, zoomFactor: number): void {
    const cell = this.viewportManager?.getActiveCell();
    if (!cell) return;
    cell.orbitTouch(dx, dy);
    cell.zoomTouch(zoomFactor);
  }

  /** 三指及以上平移：同双指只作用于第一根手指按下时激活的格 */
  panTouch(dx: number, dy: number): void {
    const cell = this.viewportManager?.getActiveCell();
    if (!cell) return;
    const rect = this.getCellRect(cell.id);
    if (rect) cell.panTouch(dx, dy, rect.height);
  }

  /** 记下当前格的视角，返回退回这一刻的函数（第三根手指落下时撤回双指已做的转动和缩放） */
  captureTouchView(): (() => void) | null {
    const cell = this.viewportManager?.getActiveCell();
    if (!cell) return null;
    const view = cell.getSavedView();
    return () => cell.applySavedView(view);
  }

  orbitFromCube(id: ViewportCellId, dx: number, dy: number): void {
    const cell = this.viewportManager?.getCell(id);
    if (!cell || cell.getFollowTarget()) return;
    this.setActiveCell(id);
    if (cell.isOrthographic()) this.setCellOrthographic(id, false);
    cell.orbitByPixels(dx, dy);
  }

  /** 当前格滚轮缩放 */
  applyWheelZoom(deltaY: number): void {
    this.viewportManager?.getActiveCell().applyWheelZoom(deltaY);
  }

  /** 光标所在格滚轮缩放（不切当前格） */
  applyWheelZoomAt(canvasX: number, canvasY: number, deltaY: number): void {
    const id = this.getCellIdAt(canvasX, canvasY);
    if (!id || !this.viewportManager) return;
    this.viewportManager.getCell(id).applyWheelZoom(deltaY);
  }

  getMode(): ToolMode {
    return this.mode;
  }

  hitsTransformHandle(canvasX: number, canvasY: number): boolean {
    return this.transformController?.hitsHandle(canvasX, canvasY) ?? false;
  }

  /** 正按着移动 / 旋转工具的箭头、方块或环（不含中心圆环） */
  isTransformHandleDragging(): boolean {
    return this.transformController?.isPreciseHandleDragging() ?? false;
  }

  setTransformMode(mode: TransformMode): void {
    this.transformController?.setMode(mode);
  }

  setPivot(id: string, offset: Vec3): PivotChangePayload | null {
    if (!this.canEditObject(id)) {
      return null;
    }
    const handle = this.objectRegistry?.get(id);
    if (!handle) {
      return null;
    }
    const shouldReattach = this.releaseTransformAttachmentsForObjectSync();
    handle.setCenterOffset(offset);
    const config = handle.getConfig();
    this.refreshBoundingBox(id);
    if (shouldReattach) {
      this.syncTransformAttachment();
    }
    return {
      id,
      position: config.position,
      centerOffset: config.centerOffset,
    };
  }

  setTransformCenter(id: string, preset: TransformCenterPreset): PivotChangePayload | null {
    const handle = this.objectRegistry?.get(id);
    if (!handle) {
      return null;
    }
    return this.setPivot(id, resolveTransformCenterOffset(preset, handle.getConfig().dimensions));
  }

  setObjectColor(id: string, hex: string): void {
    this.objectRegistry?.get(id)?.setColor(hex);
  }

  /** 调色预览只改材质；传 null 恢复工程配置的颜色和染色开关。 */
  previewObjectColor(id: string, hex: string | null): void {
    this.objectRegistry?.get(id)?.previewColor(hex);
  }

  align(ids: string[], axis: AlignAxis, edge: AlignEdge): TransformEndPayload[] {
    return this.applyObjectLayout(ids, (items) => alignByBounds(items, axis, edge));
  }

  distribute(ids: string[], axis: AlignAxis): TransformEndPayload[] {
    return this.applyObjectLayout(ids, (items) => distributeByBounds(items, axis));
  }

  /** 按世界包围盒算出目标位置再写回；只返回确实移动了的物体，没动就是空数组 */
  private applyObjectLayout(
    ids: string[],
    resolve: (items: AlignBoundsItem[]) => Record<string, Vec3>,
  ): TransformEndPayload[] {
    const shouldReattach = this.releaseTransformAttachmentsForObjectSync();
    const editableIds = ids.filter((id) => this.canEditObject(id));
    const items = editableIds.flatMap((id) => {
      const handle = this.objectRegistry?.get(id);
      if (!handle) {
        return [];
      }
      const node = asTransformNode(handle.object3d);
      node.computeWorldMatrix(true);
      const world = node.getAbsolutePosition();
      const bounds = handle.getWorldBounds();
      return [
        {
          id,
          position: { x: world.x, y: world.y, z: world.z },
          min: bounds.min,
          max: bounds.max,
        },
      ];
    });
    const targets = resolve(items);
    // 子物体跟随父物体：先摆父物体，子物体再按世界坐标落位，否则会被父物体带偏
    const parentsFirst = [...editableIds].sort((a, b) => this.mountDepth(a) - this.mountDepth(b));
    const payloads = parentsFirst.flatMap((id) => {
      const target = targets[id];
      if (!target || this.isAtWorldPosition(id, target)) {
        return [];
      }
      const payload = this.applyPosition(id, target);
      return payload ? [payload] : [];
    });
    if (shouldReattach) {
      this.syncTransformAttachment();
    }
    return payloads;
  }

  /** 当前格里 +X、+Z 在屏幕上的朝向，对齐和均布的图标跟着它转 */
  getAxisScreenDirections(): AxisScreenDirections {
    return this.axisScreenDirections;
  }

  /** 每帧算一次，只在跨过 45° 档位时通知，转视角时界面不会每帧刷新 */
  private syncAxisScreenDirections(): void {
    const camera = this.viewportManager?.getActiveCamera();
    if (!camera) {
      return;
    }
    const next = computeAxisScreenDirections(camera.getViewMatrix());
    if (next.x === this.axisScreenDirections.x && next.z === this.axisScreenDirections.z) {
      return;
    }
    this.axisScreenDirections = next;
    this.events.emit("axisScreenChange", next);
  }

  private mountDepth(id: string): number {
    let depth = 0;
    let parent = this.objectRegistry?.getMountParent(id);
    while (parent) {
      depth += 1;
      parent = this.objectRegistry?.getMountParent(parent.id);
    }
    return depth;
  }

  private isAtWorldPosition(id: string, position: Vec3): boolean {
    const handle = this.objectRegistry?.get(id);
    if (!handle) {
      return false;
    }
    const node = asTransformNode(handle.object3d);
    if (node.parent) {
      refreshWorldMatrixChain(node.parent as TransformNode);
    }
    node.computeWorldMatrix(true);
    const world = node.getAbsolutePosition();
    return (
      Math.abs(world.x - position.x) < POSITION_EPSILON_M &&
      Math.abs(world.y - position.y) < POSITION_EPSILON_M &&
      Math.abs(world.z - position.z) < POSITION_EPSILON_M
    );
  }

  addBoundingBox(id: string, kind: BoundingBoxKind): void {
    const handle = this.objectRegistry?.get(id);
    if (!handle) {
      return;
    }
    this.removeBoundingBox(id);
    const node = asTransformNode(handle.object3d);
    const bbox = new BoundingBox(node, kind, this.colors.warning);
    bbox.update(readObjectBounds(handle) as never);
    this.boundingBoxes.set(id, bbox);
  }

  removeBoundingBox(id: string): void {
    const bbox = this.boundingBoxes.get(id);
    if (!bbox) {
      return;
    }
    bbox.dispose();
    this.boundingBoxes.delete(id);
  }

  createAIModel(): never {
    throw new Error("AI model generation not implemented");
  }

  async loadModel(input: File | string, opts?: LoadModelOptions): Promise<string> {
    if (!this.modelLoader) {
      throw new Error("Viz3DEngine not initialized");
    }
    const key = resolveModelCacheId(input, opts);
    try {
      const { id, format } = await this.modelLoader.load(input, opts);
      this.events.emit("modelLoaded", { id, ok: true, format });
      return id;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.events.emit("modelLoaded", { id: key, ok: false, error: message });
      throw error;
    }
  }

  getModelIds(): string[] {
    return this.modelLoader?.ids() ?? [];
  }

  getModelNativeSizeMm(
    id: string,
  ): { width: number; height: number; depth: number } | undefined {
    return this.modelLoader?.getNativeSizeMm(id);
  }

  clearModels(): void {
    this.modelLoader?.clear();
  }

  saveViewport(name: string): void {
    if (!this.viewportManager) {
      return;
    }
    this.viewportSaver.save(name, this.viewportManager.getPose());
  }

  restoreViewport(name: string): boolean {
    const pose: CameraPose | undefined = this.viewportSaver.restore(name);
    if (!pose || !this.viewportManager) {
      return false;
    }
    this.viewportManager.applyPose(pose);
    return true;
  }

  listViewports(): string[] {
    return this.viewportSaver.list();
  }

  /** 当前格跟随物体（每格各自跟随） */
  setFollowTarget(id: string | null): void {
    if (!this.viewportManager) return;
    this.setCellFollowTarget(this.viewportManager.getActiveCellId(), id);
  }

  getFollowTarget(): string | null {
    return this.viewportManager?.getActiveCell().getFollowTarget() ?? null;
  }

  setFocalLength(mm: number): void {
    this.viewportManager?.setFocalLength(mm);
  }

  getFocalLength(): number {
    return this.viewportManager?.getFocalLength() ?? 50;
  }

  async recordEditorPreview(
    durationMs: number,
    setCursor: (ms: number) => void,
    signal: AbortSignal,
  ): Promise<Blob> {
    if (this.isRecording() || this.previewVideo) throw new Error("请先结束当前录制");
    const engine = this.babylonEngine;
    if (!engine || !this.canvas || !this.viewportManager) throw new Error("3D 视窗尚未就绪");

    const controller = new AbortController();
    this.previewVideo = controller;
    const abort = () => controller.abort(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    try {
      signal.throwIfAborted();
      return await recordPreviewVideo(this.canvas, durationMs, setCursor, (onFrame) => {
        const observer = engine.onEndFrameObservable.add(() => onFrame(performance.now()));
        return () => { engine.onEndFrameObservable.remove(observer); };
      }, controller.signal);
    } finally {
      signal.removeEventListener("abort", abort);
      this.previewVideo = null;
    }
  }

  startRecording(opts?: RecordingOptions): void {
    if (this.previewVideo) throw new Error("正在生成动作序列视频");
    if (this.videoRecorder?.isActive()) return;
    if (!this.canvas || !this.viewportManager) {
      const message = "3D 视窗尚未就绪";
      this.events.emit("recordingState", { state: "error", message });
      throw new Error(message);
    }
    if (!isRecordingSupported(opts?.mimeType) || typeof this.canvas.captureStream !== "function") {
      const message = "当前环境不支持视窗录制";
      this.events.emit("recordingState", { state: "unsupported", message });
      throw new Error(message);
    }
    try {
      this.videoRecorder ??= new VideoRecorder((error) => {
        this.events.emit("recordingState", { state: "error", message: error.message });
      });
      this.videoRecorder.start(this.canvas, opts);
      this.events.emit("recordingState", { state: "recording" });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.events.emit("recordingState", { state: "error", message });
      throw error;
    }
  }

  async stopRecording(): Promise<Blob> {
    if (!this.videoRecorder?.isActive()) {
      throw new Error("当前没有可停止的录制");
    }
    const blob = await this.videoRecorder.stop();
    this.events.emit("recordingState", { state: "idle" });
    return blob;
  }

  /** 放弃当前视窗的录制；切换工程时不把上个工程的视频带过去。 */
  cancelRecording(): void {
    if (!this.videoRecorder) return;
    this.videoRecorder.dispose();
    this.videoRecorder = null;
    this.events.emit("recordingState", { state: "idle" });
  }

  isRecording(): boolean {
    return this.videoRecorder?.isActive() ?? false;
  }

  canEditObject(id: string): boolean {
    const handle = this.objectRegistry?.get(id);
    if (!handle) {
      return false;
    }
    return canEditObjectFromStatus(handle.getConfig().status);
  }

  bindTelemetry(objectId: string, snapshotId: string): void {
    this.telemetryController?.bindTelemetry(objectId, snapshotId);
  }

  resolveSnapshotId(objectId: string): string | null {
    return this.telemetryController?.getBinder().resolveSnapshotId(objectId) ?? null;
  }

  resolveObjectId(snapshotId: string): string | null {
    return this.telemetryController?.getBinder().resolveObjectId(snapshotId) ?? null;
  }

  applyTelemetry(snapshots: TelemetrySnapshotInput[]): void {
    this.telemetryController?.applyTelemetry(snapshots);
  }

  /** Display unit of the logged-in user for drive-unit speed labels (no React hooks here). */
  setDisplayLengthUnit(unit: DisplayLengthUnit): void {
    this.displayLengthUnit = unit;
    this.telemetryController?.setDisplayLengthUnit(unit);
  }

  getDisplayLengthUnit(): DisplayLengthUnit {
    return this.displayLengthUnit;
  }

  applyVirtualAxisPose(objectId: string, values: VirtualAxisValues): void {
    const handle = this.objectRegistry?.get(objectId);
    if (!handle) return;
    const config = handle.getConfig();
    if (!config.kinematics) return;
    handle.applyRuntimeTransform(resolveVirtualAxisTransform(config, values));
  }

  setGoShadows(entries: GoShadowEntry[]): void {
    this.goShadowController?.set(entries);
  }

  clearGoShadows(): void {
    this.goShadowController?.clear();
  }

  setSequencePreview(entries: SequencePreviewEntries): void {
    this.sequencePreviewController?.set(entries);
  }

  clearSequencePreview(): void {
    this.sequencePreviewController?.clear();
  }

  /** 动作页 3D 给游标处有问题的模型套红框。 */
  setActionIssueOutlines(entries: readonly ActionIssueOutline[]): void {
    this.actionIssueOutlines = [...entries];
    this.poseHandles?.setActionIssueOutlines(this.actionIssueOutlines);
  }

  /** 转动轴这次往哪边转、转几圈：手动 GO 的目标、动作页选中的位姿 */
  setTurnArcs(arcs: readonly TurnArc[]): void {
    this.turnArcs = [...arcs];
    this.poseHandles?.setTurnArcs(this.turnArcs);
  }

  setSetupMotionRangePreview(ranges: readonly SetupMotionRangePreview[]): void {
    this.setupMotionRangePreview = [...ranges];
    this.setupMotionRangeController?.set(this.setupMotionRangePreview);
    if (ranges.length === 0) this.setupMotionRangeOverlay?.render([], this.displayLengthUnit);
  }

  /** 动作页位姿手柄：给哪些物体出手柄（空数组收起）。shared：整批只画一个，拖它一起动 */
  setPoseHandles(targets: readonly PoseHandleTarget[], { shared = false }: { shared?: boolean } = {}): void {
    this.poseHandleTargets = [...targets];
    this.sharedPoseHandle = shared;
    this.poseHandles?.setTargets(this.poseHandleTargets, { shared });
    this.events.emit("poseHandlesChange", undefined);
  }

  /** 左键按在位姿手柄上时由手柄接手（返回 true），不再框选 */
  poseHandlePointerDown(canvasX: number, canvasY: number, pointerId: number): boolean {
    return this.poseHandles?.pointerDown({ x: canvasX, y: canvasY }, pointerId) ?? false;
  }

  /** 手柄拖动中返回 true；否则只更新悬停（光标变手形） */
  poseHandlePointerMove(canvasX: number, canvasY: number, pointerId: number, fine: boolean): boolean {
    return this.poseHandles?.pointerMove({ x: canvasX, y: canvasY }, pointerId, fine) ?? false;
  }

  poseHandlePointerUp(pointerId: number): boolean {
    return this.poseHandles?.pointerUp(pointerId) ?? false;
  }

  /** 放弃手柄拖动（位姿回到按下前）；没在拖时返回 false */
  cancelPoseHandleDrag(): boolean {
    return this.poseHandles?.cancel() ?? false;
  }

  /** 指针离开画布时收起悬停 */
  clearPoseHandleHover(): void {
    this.poseHandles?.hover(null);
  }

  isPoseHandleDragging(): boolean {
    return this.poseHandles?.isDragging() ?? false;
  }

  /** 动作页 3D 手柄现在出哪根虚轴的（每台只出一个） */
  getPoseHandleAxis(): VirtualAxisId {
    return this.poseHandles?.getActiveAxis() ?? "v1";
  }

  /** 换成这根虚轴的手柄（数字键 1/2/3、手柄旁的切换）；手柄里都没有这根轴时不换，返回 false */
  setPoseHandleAxis(axis: VirtualAxisId): boolean {
    return this.poseHandles?.setActiveAxis(axis) ?? false;
  }

  /** 动作页右键「队形」能不能用；referenceId 为右键的那台（空白处右键为 null） */
  getPoseFormationInfo(referenceId: string | null): PoseFormationInfo | null {
    return this.poseHandles?.formationInfo(referenceId) ?? null;
  }

  /**
   * 动作页右键「高度对齐到这台」：按手柄的值算好各台虚轴 1，
   * 发 poseFormation 交给动作编辑器写进位姿；用不了时返回 null
   */
  applyPoseFormation(request: PoseFormationRequest): PoseFormationEvent | null {
    const plan = this.poseHandles?.planFormation(request) ?? null;
    if (plan) this.events.emit("poseFormation", plan);
    return plan;
  }

  /** 双击：拾取物体（选不中的穿过去）并发 objectDoubleClick */
  doubleClickAt(canvasX: number, canvasY: number): string | null {
    const target = this.pickPickableAt(canvasX, canvasY);
    const id =
      target?.kind === "object" ? target.id : target?.kind === "hoist-axis" ? target.objectId : null;
    this.events.emit("objectDoubleClick", { id });
    return id;
  }

  /** faintIds：正在调一组时其余的物体，比 ids 更淡 */
  setDimmedObjects(ids: readonly string[], faintIds: readonly string[] = []): void {
    this.dimmedObjects.set(ids, faintIds);
    this.applyDimmedObjects();
  }

  private applyDimmedObjects(): void {
    this.dimmedObjects.apply(this.objectRegistry?.list() ?? []);
  }

  /** 按电机实时情况显示吊点的位置线（线性）/ 表盘指针（无极旋转）并着色；未列出的只留吊点 */
  setHoistTravel(inputs: readonly HoistTravelInput[]): void {
    this.hoistTravel = new Map(inputs.map((input) => [input.motorId, input]));
    this.applyHoistTravel();
  }

  clearHoistTravel(): void {
    this.setHoistTravel([]);
  }

  private applyHoistTravel(): void {
    for (const handle of this.objectRegistry?.list() ?? []) {
      handle.applyHoistTravel(this.hoistTravel);
    }
  }

  showDriveUnitLabel(id: string, fields: DriveUnitLabelFields | null): void {
    this.telemetryController?.showDriveUnitLabel(id, fields);
  }

  enableBoxSelect(on: boolean): void {
    this.boxSelectEnabled = on;
  }

  isBoxSelectEnabled(): boolean {
    return this.boxSelectEnabled;
  }

  /** 物体模式点选 / 框选物体；电机模式只选吊点电机，点到物体无效 */
  setPickMode(mode: PickMode): void {
    this.pickMode = mode;
  }

  getPickMode(): PickMode {
    return this.pickMode;
  }

  /** 这些物体（工程物体 id）点选、框选都选不中，点击会穿过它们 */
  setUnpickableObjects(snapshotIds: Iterable<string>): void {
    this.unpickableSnapshotIds = new Set(snapshotIds);
  }

  private isPickable(engineObjectId: string): boolean {
    if (this.unpickableSnapshotIds.size === 0) return true;
    const snapshotId = this.resolveSnapshotId(engineObjectId);
    return snapshotId === null || !this.unpickableSnapshotIds.has(snapshotId);
  }

  setSceneEditEnabled(enabled: boolean): void {
    this.sceneEditEnabled = enabled;
    if (!enabled) {
      this.transformCenterMarker?.hide();
    }
  }

  /**
   * 框选：只在一格里算（缺省为框起点所在格），框超出格子的部分裁掉。
   * screenRect 是画布坐标（CSS px）。
   */
  pickInRect(
    screenRect: ScreenRect,
    selectionMode: BoxSelectMode = "replace",
    cellId?: ViewportCellId,
  ): string[] {
    if (!this.objectRegistry || !this.selectionManager || !this.viewportManager || !this.sceneManager) {
      return [];
    }

    const slotRect = this.getLocalSlotRect();
    const id =
      cellId ??
      this.viewportManager.getCellIdAt(screenRect.left, screenRect.top, slotRect) ??
      this.viewportManager.getActiveCellId();
    const cellRect = this.viewportManager.getCellRect(id, slotRect);
    const clipped = cellRect ? clipRectToCell(screenRect, cellRect) : null;
    if (!cellRect || !clipped) {
      return selectionMode === "replace" ? [] : this.getSelection();
    }
    const camera = this.viewportManager.getCell(id).camera;
    const projectCorners = (box: WorldBounds) =>
      boundsCorners(box).flatMap((corner) => {
        const projected = projectWorldToCell(corner, camera, cellRect);
        return projected.inFront ? [{ x: projected.x, y: projected.y }] : [];
      });
    screenRect = clipped;

    if (this.pickMode === "motor") {
      const items = this.objectRegistry.list().flatMap((handle) =>
        handle.listHoistPointSelectionTargets().map(({ motorId, target }) => ({
          id: motorId,
          corners: projectCorners(getWorldBounds(target)),
        })),
      );
      const ids = selectIdsInScreenRect(screenRect, items);
      this.setMotorSelectionIds(mergeBoxSelection(this.getMotorSelectionIds(), ids, selectionMode));
      return this.getMotorSelectionIds();
    }

    this.clearMotorSelection();

    const items = this.objectRegistry
      .list()
      .filter((handle) => this.isPickable(handle.id))
      .map((handle) => ({
        id: handle.id,
        corners: projectCorners(readObjectBounds(handle)),
      }));

    const ids = mergeBoxSelection(this.getSelection(), selectIdsInScreenRect(screenRect, items), selectionMode);
    this.selectionManager.set(ids);
    this.events.emit("boxSelect", { ids, mode: selectionMode });
    return ids;
  }

  /** 测量工具用十字光标（Babylon 指针移动时按 scene.defaultCursor 设置画布光标） */
  private applyModeCursor(): void {
    const scene = this.sceneManager?.scene;
    if (!scene) return;
    scene.defaultCursor = this.mode === "measure" ? "crosshair" : "default";
    if (this.canvas) this.canvas.style.cursor = scene.defaultCursor;
  }

  /** 位姿手柄悬停 / 拖动时的光标；null 回到工具的光标 */
  private setPoseHandleCursor(cursor: string | null): void {
    if (!cursor) {
      this.applyModeCursor();
      return;
    }
    const scene = this.sceneManager?.scene;
    if (scene) scene.defaultCursor = cursor;
    if (this.canvas) this.canvas.style.cursor = cursor;
  }

  private createPoseHandleHost(): PoseHandleHost {
    return {
      getCells: () => {
        const manager = this.viewportManager;
        if (!manager) return [];
        return manager.getCellRects(this.getLocalSlotRect()).map(({ id, rect }) => {
          const camera = manager.getCell(id).camera;
          return { id, rect, projector: cellProjector(camera, rect), rayAt: (point: Pt) => cellRay(camera, point) };
        });
      },
      getConfig: (id) => this.objectRegistry?.get(id)?.getConfig(),
      getParentWorld: (id, onShadow) => {
        const parent = this.objectRegistry?.getMountParent(id);
        if (!parent) return null;
        const node = (onShadow ? this.goShadowController?.attachmentPivotOf(parent.id) : undefined) ?? parent.attachmentPivot;
        return node.computeWorldMatrix(true).clone();
      },
      getFormationReferenceBox: (referenceId, moving) => this.getFormationReferenceBox(referenceId, moving),
      setOrbitEnabled: (enabled) => this.setOrbitEnabled(enabled),
      setCursor: (cursor) => this.setPoseHandleCursor(cursor),
      onDragStart: (event) => this.events.emit("poseHandleDragStart", event),
      onDrag: (event) => this.events.emit("poseHandleDrag", event),
      onDragEnd: (event) => this.events.emit("poseHandleDragEnd", event),
      onBlocked: (event) => this.events.emit("poseHandleBlocked", event),
      getMountParentId: (id) => this.objectRegistry?.getMountParent(id)?.id ?? null,
    };
  }

  /** 队形高度对齐的参照物自身和挂载祖先都必须处于本次移动集合以外。 */
  private getFormationReferenceBox(referenceId: string, moving: ReadonlySet<string>): PoseWorldBox | null {
    const registry = this.objectRegistry;
    const handle = registry?.get(referenceId);
    if (!registry || !handle) return null;
    for (let current: SceneObjectHandle | undefined = handle; current; current = registry.getMountParent(current.id)) {
      if (moving.has(current.id)) return null;
    }
    const bounds = readObjectBounds(handle);
    return { bottom: bounds.min.y, top: bounds.max.y, center: worldBoundsCenter(bounds) };
  }

  getMeasureState(): MeasureState {
    return this.measureTool.getState();
  }

  /** 测量模式下的左键 / 单指按下；返回是否由测量工具接手 */
  measurePointerDown(
    canvasX: number,
    canvasY: number,
    input: { pointerId: number; toggleSnap: boolean; coarse: boolean },
  ): boolean {
    if (this.mode !== "measure") return false;
    const cellId = this.getCellIdAt(canvasX, canvasY);
    if (!cellId) return false;
    return this.measureTool.pointerDown({ x: canvasX, y: canvasY, cellId, ...input });
  }

  measurePointerMove(canvasX: number, canvasY: number, input: { pointerId: number; toggleSnap: boolean }): void {
    this.measureTool.pointerMove({ x: canvasX, y: canvasY, ...input });
  }

  measurePointerUp(canvasX: number, canvasY: number, input: { pointerId: number; toggleSnap: boolean }): void {
    this.measureTool.pointerUp({ x: canvasX, y: canvasY, ...input });
  }

  /** 放弃进行中的标尺拖动；没有在拖时返回 false */
  cancelMeasureDrag(): boolean {
    return this.measureTool.cancelDrag();
  }

  isMeasureDragging(): boolean {
    return this.measureTool.isDragging();
  }

  selectMeasurement(id: string | null): void {
    this.measureTool.select(id);
  }

  deleteSelectedMeasurement(): boolean {
    return this.measureTool.deleteSelected();
  }

  clearMeasurements(): void {
    this.measureTool.clear();
  }

  setMeasureSnapVertices(on: boolean): void {
    this.measureTool.setSnapVertices(on);
  }

  /** 选中标尺的长度文字（按当前显示单位） */
  getSelectedMeasurementText(): string | null {
    const id = this.measureTool.getSelectedId();
    const ruler = this.measureTool.getRulers().find((entry) => entry.id === id);
    return ruler ? formatMeasureLength(rulerLengthMm(ruler), this.displayLengthUnit) : null;
  }

  /** 标尺只属于当前工程：换工程（或关闭工程）时清空 */
  setMeasurementProject(projectId: string | null): void {
    if (this.measureProjectId === projectId) return;
    const changed = this.measureProjectId !== undefined;
    this.measureProjectId = projectId;
    if (changed) this.measureTool.clear();
  }

  private resolveMeasurePointAt(
    canvasX: number,
    canvasY: number,
    cellId: ViewportCellId,
    options: { snapVertices: boolean; coarse: boolean },
  ) {
    const manager = this.viewportManager;
    const registry = this.objectRegistry;
    if (!manager || !registry) return null;
    const cellRect = manager.getCellRect(cellId, this.getLocalSlotRect());
    if (!cellRect) return null;
    const handles = registry.list();
    return resolveMeasurePoint(
      canvasX,
      canvasY,
      {
        camera: manager.getCell(cellId).camera,
        cellRect,
        targets: handles.map((handle) => asTransformNode(handle.object3d)),
        hoistAnchors: handles.flatMap((handle) => handle.listHoistPointAnchors()),
      },
      options,
    );
  }

  private projectRulersInCell(rulers: readonly { id: string; a: Vec3; b: Vec3 }[], cellId: ViewportCellId) {
    const manager = this.viewportManager;
    const cellRect = manager?.getCellRect(cellId, this.getLocalSlotRect());
    if (!manager || !cellRect) return [];
    const camera = manager.getCell(cellId).camera;
    return rulers.flatMap((ruler) => {
      const projected = projectRulerToCell(ruler, camera, cellRect);
      return projected ? [projected] : [];
    });
  }

  private renderMeasureOverlay(slotRect: SlotRect): void {
    const overlay = this.measureOverlay;
    const manager = this.viewportManager;
    if (!overlay || !manager) return;
    // 同 Blender：标尺只在测量工具里显示
    overlay.setVisible(this.mode === "measure");
    if (this.mode !== "measure") return;
    overlay.render(
      manager.getCellRects(slotRect).map(({ id, rect }) => ({ id, rect, camera: manager.getCell(id).camera })),
      this.measureTool.getRulers(),
      this.measureTool.getSelectedId(),
      this.measureTool.getDragSnap(),
      (ruler) => formatMeasureLength(rulerLengthMm(ruler), this.displayLengthUnit),
    );
  }

  /** 当前格聚焦到物体 */
  focusObject(id: string): void {
    const handle = this.objectRegistry?.get(id);
    if (!handle || !this.viewportManager) {
      return;
    }
    const box = readObjectBounds(handle);
    const center = worldBoundsCenter(box);
    const distance = worldBoundsMaxExtent(box) * 2.5;
    this.viewportManager.focusOnWorldPoint(center, distance);
  }

  /** 聚焦当前选中物体（支持多选），保留观察方向，平滑缩放居中；缺省作用于当前格 */
  focusSelection(cellId?: ViewportCellId): void {
    const objectRegistry = this.objectRegistry;
    if (!objectRegistry) {
      return;
    }
    const bounds = mergeFocusBounds(
      this.getSelection().flatMap((id) => {
        const handle = objectRegistry.get(id);
        return handle ? [readObjectBounds(handle)] : [];
      }),
    );
    if (bounds) {
      this.focusBoundsInCell(bounds, cellId);
    }
  }

  /**
   * 看全这些物体的动作：这一格的相机框住它们整段扫过的范围（和现在的样子），保留观察方向；
   * samples 为各台按时间取的虚轴值（挂载的父物体也可以给，子物体叠加父物体那一刻的姿态）
   */
  focusMotionRange(
    objectIds: readonly string[],
    samples: ReadonlyMap<string, readonly MotionPathSample[]>,
    cellId?: ViewportCellId,
  ): boolean {
    const objectRegistry = this.objectRegistry;
    if (!objectRegistry) {
      return false;
    }
    const boxes = objectIds.flatMap((id) => {
      const handle = objectRegistry.get(id);
      return handle ? [readObjectBounds(handle)] : [];
    });
    const range = this.poseHandles?.motionRangeBounds(objectIds, samples) ?? null;
    const bounds = mergeFocusBounds(range ? [...boxes, range] : boxes);
    if (!bounds) {
      return false;
    }
    this.focusBoundsInCell(bounds, cellId);
    return true;
  }

  private focusBoundsInCell(bounds: FocusBounds, cellId?: ViewportCellId): void {
    const viewportManager = this.viewportManager;
    if (!viewportManager) {
      return;
    }
    const cell = viewportManager.getCell(cellId ?? viewportManager.getActiveCellId());
    const rect = viewportManager.getCellRect(cell.id, this.getLocalSlotRect());
    const aspect = rect && rect.height > 0 ? rect.width / rect.height : 1;
    const fit = resolveFocusFit(bounds, {
      fov: cell.camera.fov,
      aspect,
      orthographic: cell.isOrthographic(),
    });

    cell.focusAnimated(fit.center, fit.distance, fit.orthoHalfHeight);
  }

  pickAt(
    canvasX: number,
    canvasY: number,
    mode: SelectionMode = "single",
    clearOnMiss = true,
  ): PickTarget | null {
    if (!this.pickController || !this.objectRegistry || !this.selectionManager || !this.viewportManager) {
      return null;
    }

    const slotRect = this.getLocalSlotRect();
    const target = this.viewportManager.getPickTarget(canvasX, canvasY, slotRect);
    if (!target) {
      return null;
    }

    const pickTarget = this.pickAreaTargetAt(canvasX, canvasY) ?? this.pickPickableAt(canvasX, canvasY);

    if (this.pickMode === "motor") {
      return this.pickMotorTarget(pickTarget, mode, clearOnMiss);
    }

    const selection = objectModeSelection(pickTarget);
    if (selection?.kind === "motor") {
      if (mode === "deselect") this.deselectMotor(selection.id);
      else this.setMotorSelection(selection.id);
    } else if (selection?.kind === "object") {
      if (mode !== "deselect") this.clearMotorSelection();
      this.selectionManager.select(selection.id, mode);
    } else if (mode === "single" && clearOnMiss) {
      this.selectionManager.clear();
      this.clearMotorSelection();
    }

    this.events.emit("pickClick", { target: pickTarget, mode, clearOnMiss });
    const hitId =
      pickTarget?.kind === "object"
        ? pickTarget.id
        : pickTarget?.kind === "hoist-axis"
          ? pickTarget.objectId
          : null;
    this.events.emit("objectClick", { id: hitId, mode });
    return pickTarget;
  }

  private pickAreaTargetAt(canvasX: number, canvasY: number): PickTarget | null {
    return this.pickAreas.find(({ rect }) =>
      canvasX >= rect.left && canvasX <= rect.left + rect.width &&
      canvasY >= rect.top && canvasY <= rect.top + rect.height)?.target ?? null;
  }

  private deselectMotor(id: string): void {
    this.motorSelectionManager?.set(this.getMotorSelectionIds().filter((current) => current !== id));
  }

  /** 电机模式：点吊点电机选中，点物体或未绑定吊点无效，点空白清空 */
  private pickMotorTarget(
    pickTarget: PickTarget | null,
    mode: SelectionMode,
    clearOnMiss: boolean,
  ): PickTarget | null {
    const motorId =
      pickTarget?.kind === "motor"
        ? pickTarget.id
        : pickTarget?.kind === "hoist-axis"
          ? (pickTarget.motorId ?? null)
          : null;

    if (motorId && mode === "deselect") {
      this.deselectMotor(motorId);
    } else if (motorId) {
      const current = this.getMotorSelectionIds();
      this.setMotorSelectionIds(
        mode === "toggle"
          ? current.includes(motorId)
            ? current.filter((id) => id !== motorId)
            : [...current, motorId]
          : [motorId],
      );
    } else if (!pickTarget && mode === "single" && clearOnMiss) {
      this.clearMotorSelection();
    }

    this.events.emit("pickClick", { target: pickTarget, mode, clearOnMiss });
    return pickTarget;
  }

  /** 拾取能选中的物体（选不中的物体点击会穿过去），不改选择 */
  private pickPickableAt(canvasX: number, canvasY: number): PickTarget | null {
    if (!this.pickController || !this.objectRegistry || !this.viewportManager) {
      return null;
    }
    const target = this.viewportManager.getPickTarget(canvasX, canvasY, this.getLocalSlotRect());
    if (!target) {
      return null;
    }
    const targets = this.objectRegistry
      .list()
      .filter((handle) => this.isPickable(handle.id))
      .map((handle) => asTransformNode(handle.object3d));
    return this.pickController.pick(canvasX, canvasY, target.camera, targets);
  }

  /** 仅拾取，不改选择（供拖放绑定） */
  peekPickAt(canvasX: number, canvasY: number): PickTarget | null {
    if (!this.pickController || !this.objectRegistry || !this.viewportManager) {
      return null;
    }

    const slotRect = this.getLocalSlotRect();
    const target = this.viewportManager.getPickTarget(canvasX, canvasY, slotRect);
    if (!target) {
      return null;
    }

    const targets = this.objectRegistry
      .list()
      .map((handle) => asTransformNode(handle.object3d));
    return this.pickController.pick(canvasX, canvasY, target.camera, targets);
  }

  pickGroundAt(canvasX: number, canvasY: number): Vec3 | null {
    if (!this.viewportManager) {
      return null;
    }

    const slotRect = this.getLocalSlotRect();
    const target = this.viewportManager.getPickTarget(canvasX, canvasY, slotRect);
    if (!target) {
      return null;
    }

    return raycastGroundPlane(canvasX, canvasY, target.camera);
  }

  dispose(): void {
    this.unmount();
    this.dimmedObjects.clear();
    this.hoistTravel = new Map();
    this.events.clear();
  }

  private getLocalSlotRect(): SlotRect {
    if (!this.canvas) {
      return { left: 0, top: 0, width: 0, height: 0 };
    }
    return {
      left: 0,
      top: 0,
      width: this.canvas.clientWidth,
      height: this.canvas.clientHeight,
    };
  }

  private async bootstrapAndStart(generation: number): Promise<void> {
    try {
      await this.bootstrapCore(generation);
    } catch (err) {
      if (generation !== this.mountGeneration || !this.mounted) return;
      console.error("[Viz3D] engine bootstrap failed", err);
      // 同一工程重开时会复用画布，释放这次未完成的挂载，允许重新初始化。
      this.unmount();
      return;
    }

    if (generation !== this.mountGeneration || !this.mounted) {
      return;
    }

    if (this.pendingSavedView && this.viewportManager) {
      this.viewportManager.applySavedView(this.pendingSavedView);
      this.setGridSize(this.pendingSavedView.gridSize);
      this.pendingSavedView = null;
    }
    if (this.viewportManager) {
      this.events.emit("layoutChange", this.viewportManager.getLayout());
      this.events.emit("viewChange", this.getViewPreset());
      this.emitViewportState();
    }

    this.babylonEngine?.runRenderLoop(() => {
      this.renderFrame();
    });
    this.events.emit("ready", undefined);
  }

  /** 优先 WebGPU，不可用或初始化失败时回退 WebGL */
  private async createPreferredEngine(canvas: HTMLCanvasElement): Promise<AbstractEngine> {
    const webglOptions = {
      preserveDrawingBuffer: true,
      stencil: true,
      antialias: true,
      adaptToDeviceRatio: false,
    } as const;

    let webgpu: WebGPUEngine | undefined;
    try {
      if (await WebGPUEngine.IsSupportedAsync) {
        // Babylon 9.23 的 CreateAsync 没有向外传递 initAsync 的拒绝，失败时会一直等待。
        webgpu = new WebGPUEngine(canvas, {
          antialias: true,
          stencil: true,
          adaptToDeviceRatio: false,
        });
        await webgpu.initAsync();
        if (import.meta.env.DEV) {
          console.info("[Viz3D] using WebGPU");
        }
        return webgpu;
      }
    } catch (err) {
      if (webgpu) {
        try {
          webgpu.dispose();
        } catch {
          // 申请设备失败时 Babylon 的 dispose 会在访问未创建的 GPU 资源时中断。
          // 仍需清掉构造时注册的画布事件和引擎实例。
          _CommonDispose(webgpu, canvas);
          AbstractEngine.prototype.dispose.call(webgpu);
        }
      }
      console.warn("[Viz3D] WebGPU init failed, falling back to WebGL", err);
    }

    if (import.meta.env.DEV) {
      console.info("[Viz3D] using WebGL");
    }
    return new Engine(canvas, true, webglOptions);
  }

  private async bootstrapCore(generation: number): Promise<void> {
    if (!this.canvas) {
      return;
    }

    const colors = readThemeColors(domGetCssVar);
    const engine = await this.createPreferredEngine(this.canvas);

    if (generation !== this.mountGeneration || !this.mounted || !this.canvas) {
      engine.dispose();
      return;
    }

    this.babylonEngine = engine;
    this.sceneManager = new SceneManager(engine, colors);
    this.sceneManager.attachEnvironment();

    const scene = this.sceneManager.scene;
    this.viewportManager = new ViewportManager(scene, () => this.emitViewportState());

    this.colors = readThemeColors(domGetCssVar);
    this.modelLoader = new ModelLoader(scene);
    const registry = new SceneObjectRegistry(sceneContainer(scene), (config) =>
      new SceneObject(
        config,
        scene,
        this.colors,
        (id) => this.modelLoader?.get(id),
        () => this.hoistLabelMode,
      ),
    );
    this.objectRegistry = registry;
    const objectBoundsLookup = (id: string) => registry.get(id)?.selectionBoundsTarget;
    this.selectionBoxManager = new SelectionBoxManager(
      objectBoundsLookup,
      primaryColorHex(this.colors),
    );
    this.selectionManager = new SelectionManager((ids) => {
      const visibleIds = ids.filter((id) => registry.get(id));
      this.selectionBoxManager?.syncObjects(visibleIds, objectBoundsLookup);
      this.events.emit("selectionChange", ids);
      if (isTransformToolMode(this.mode)) {
        this.syncTransformAttachment();
      }
    });
    this.pickController = new PickController();

    this.telemetryController = new TelemetryController(
      registry,
      this.sceneManager.getLabelRenderer(),
      () => {},
      () => {},
    );
    this.telemetryController.setDisplayLengthUnit(this.displayLengthUnit);

    this.goShadowController = new GoShadowController(
      scene,
      (id) => registry.get(id),
      this.colors,
      (id) => registry.getMountParent(id),
    );
    this.setupMotionRangeController = new SetupMotionRangeController(
      scene,
      (id) => registry.get(id),
      this.colors,
      (id) => registry.getMountParent(id),
    );
    this.setupMotionRangeController.set(this.setupMotionRangePreview);

    this.sequencePreviewController = new SequencePreviewController(
      scene,
      (id) => registry.get(id),
      this.colors,
      (id) => registry.getMountParent(id),
    );

    this.motorSelectionManager = new MotorSelectionManager((motorIds) => {
      this.events.emit("motorSelectionChange", motorIds);
    });

    if (this.slotElement) {
      this.measureOverlay = new MeasureOverlay(this.slotElement);
      this.poseHandleOverlay = new PoseHandleOverlay(this.slotElement);
      this.setupMotionRangeOverlay = new SetupMotionRangeOverlay(this.slotElement);
    }
    this.poseHandles = new PoseHandleController(
      this.createPoseHandleHost(),
      this.poseHandleOverlay,
      this.canvas?.ownerDocument.defaultView ?? window,
    );
    this.poseHandles.setTargets(this.poseHandleTargets, { shared: this.sharedPoseHandle });
    this.poseHandles.setActionIssueOutlines(this.actionIssueOutlines);
    this.poseHandles.setTurnArcs(this.turnArcs);
    this.applyModeCursor();

    this.resize();
  }

  private renderFrame(): void {
    if (!this.babylonEngine || !this.sceneManager || !this.viewportManager) {
      return;
    }

    this.viewportManager.forEachFollowingCell((cell, objectId) => {
      const handle = this.objectRegistry?.get(objectId);
      if (handle) {
        cell.applyFollow(worldBoundsCenter(readObjectBounds(handle)));
      }
    });

    this.selectionBoxManager?.update();
    this.syncTransformCenterMarker();

    const slotRect = this.getLocalSlotRect();
    const now = performance.now();
    const rangeReadouts = this.setupMotionRangeController?.update(now) ?? [];
    this.viewportManager.tick(now);
    this.viewportManager.render(this.sceneManager.scene, slotRect);
    this.syncAxisScreenDirections();

    this.renderMeasureOverlay(slotRect);
    this.poseHandles?.render();
    this.setupMotionRangeOverlay?.render(rangeReadouts, this.displayLengthUnit);

    // 屏幕标签固定画在主透视格（不随当前格跳；多格时 DOM 数量不翻倍）
    const labelCellId = this.viewportManager.getLabelCellId();
    const labelRect = this.viewportManager.getCellRect(labelCellId, slotRect);
    if (this.slotElement && labelRect && labelRect.width > 0 && labelRect.height > 0) {
      this.telemetryController?.syncLabelPositions();
      this.sceneManager.renderLabels(
        this.viewportManager.getCell(labelCellId).camera,
        labelRect,
        this.slotElement,
      );
    }
  }

  private syncTransformCenterMarker(): void {
    const selectedIds = this.getSelection();
    if (!shouldShowTransformCenterMarker(this.mode, selectedIds, this.sceneEditEnabled)) {
      this.transformCenterMarker?.hide();
      return;
    }

    const id = selectedIds[0];
    const handle = id ? this.objectRegistry?.get(id) : undefined;
    const scene = this.sceneManager?.scene;
    if (!handle || !scene) {
      this.transformCenterMarker?.hide();
      return;
    }

    if (!this.transformCenterMarker) {
      this.transformCenterMarker = new TransformCenterMarker(scene, this.colors.warning);
    }

    const dimensions = handle.getConfig().dimensions;
    const maxExtent = Math.max(dimensions.w, dimensions.h, dimensions.d);
    const markerSize = Math.min(0.28, Math.max(0.08, maxExtent * 0.08));
    this.transformCenterMarker.show(handle.getTransformCenterWorldPosition(), markerSize);
  }

  private teardownTransformUI(): void {
    this.releaseSingleTransform();
    this.releaseMultiTransform();
    if (!this.transformController) {
      return;
    }
    this.transformController.detach();
    this.transformController.setHelperVisible(false);
    this.transformController.setEnabled(false);
  }

  private releaseTransformAttachmentsForObjectSync(): boolean {
    const shouldReattach = Boolean(
      this.transformController &&
      isTransformToolMode(this.mode) &&
      this.getEditableSelection().length > 0,
    );
    if (!shouldReattach) {
      return false;
    }
    this.transformController?.detach();
    this.releaseSingleTransform();
    this.releaseMultiTransform();
    return true;
  }

  private ensureTransformController(): void {
    if (this.transformController || !this.sceneManager || !this.viewportManager) {
      return;
    }

    this.transformController = new TransformController(this.sceneManager.scene, {
      onOrbitToggle: (enabled) => {
        this.viewportManager?.setOrbitEnabled(enabled);
      },
      onChange: () => {},
      onDragStart: () => {
        if (this.multiTransformMemberIds.length > 1) {
          const firstId = this.multiTransformMemberIds[0];
          if (firstId) {
            this.events.emit("transformStart", { id: firstId });
          }
          return;
        }
        const id = this.getTransformTargetId();
        if (id) {
          this.events.emit("transformStart", { id });
        }
      },
      onCommit: () => {
        if (this.multiTransformMemberIds.length > 1) {
          this.commitMultiTransform();
          return;
        }
        if (this.singleTransformMemberId) {
          this.commitSingleTransform();
          return;
        }
        // Single: object is attached directly (not under multi-pivot); bake handles mounts.
        const id = this.getTransformTargetId();
        const handle = id ? this.objectRegistry?.get(id) : undefined;
        if (
          shouldAbortFailedTransformCommit({
            mode: "single",
            targetId: id,
            canEdit: Boolean(id && this.canEditObject(id)),
            hasHandle: Boolean(handle),
            payloadCount: 0,
          })
        ) {
          this.abortTransformDrag();
          return;
        }
        this.events.emit("transformEnd", this.captureAndBakeObjectPose(handle!));
      },
      onCancel: () => {
        this.emitTransformCancel();
      },
    });

    if (isTransformToolMode(this.mode)) {
      this.transformController.setMode(this.mode);
      this.transformController.setEnabled(true);
      this.syncTransformAttachment();
    }
  }

  private getEditableSelection(): string[] {
    return this.getSelection().filter((id) => this.canEditObject(id));
  }

  /** 选中物体控制类型变化时，刷新旋转 Gizmo 可用轴 */
  private syncTransformRotationAxes(): void {
    if (!this.transformController) {
      return;
    }
    const ids = this.getEditableSelection();
    if (ids.length === 0) {
      return;
    }
    this.transformController.setRotationAxes(
      intersectModelRotationAxes(
        ids.map((id) =>
          resolveModelRotationAxes(this.objectRegistry?.get(id)?.getConfig().rotationAxes),
        ),
      ),
    );
  }

  /** 同时选中父子物体时只拖父物体，子物体随挂载层级移动 */
  private topmostMountSelection(ids: string[]): string[] {
    const selected = new Set(ids);
    return ids.filter((id) => {
      const seen = new Set([id]);
      for (
        let parent = this.objectRegistry?.getMountParent(id);
        parent && !seen.has(parent.id);
        parent = this.objectRegistry?.getMountParent(parent.id)
      ) {
        if (selected.has(parent.id)) return false;
        seen.add(parent.id);
      }
      return true;
    });
  }

  private syncTransformAttachment(): void {
    if (!this.transformController) {
      return;
    }

    const ids = this.topmostMountSelection(this.getEditableSelection());
    if (ids.length === 0) {
      this.releaseSingleTransform();
      this.releaseMultiTransform();
      this.transformController.detach();
      this.multiTransformMemberIds = [];
      return;
    }

    this.syncTransformRotationAxes();

    if (ids.length === 1) {
      this.releaseSingleTransform();
      this.releaseMultiTransform();
      const handle = this.objectRegistry?.get(ids[0]);
      if (!handle) {
        this.transformController.detach();
        this.multiTransformMemberIds = [];
        return;
      }
      const scene = this.sceneManager?.scene;
      if (!scene) {
        this.transformController.detach();
        this.singleTransformMemberId = null;
        return;
      }
      if (!this.singleTransformPivot) {
        this.singleTransformPivot = new SingleTransformPivot(scene);
      }
      this.multiTransformMemberIds = [];
      this.singleTransformPivot.attach(
        asTransformNode(handle.object3d),
        handle.getTransformCenterWorldPosition(),
      );
      this.singleTransformMemberId = handle.id;
      this.transformController.attach(this.singleTransformPivot.pivot);
      return;
    }

    this.releaseSingleTransform();
    const scene = this.sceneManager?.scene;
    if (!scene || !this.objectRegistry) {
      this.transformController.detach();
      return;
    }

    const objects: TransformNode[] = [];
    const worldPositions: Vec3[] = [];

    for (const id of ids) {
      const handle = this.objectRegistry.get(id);
      if (!handle) {
        continue;
      }
      const node = asTransformNode(handle.object3d);
      const world = node.getAbsolutePosition();
      worldPositions.push({ x: world.x, y: world.y, z: world.z });
      objects.push(node);
    }

    if (objects.length < 2) {
      this.releaseMultiTransform();
      this.transformController.detach();
      this.multiTransformMemberIds = [];
      return;
    }

    if (!this.multiTransformPivot) {
      this.multiTransformPivot = new MultiTransformPivot(scene);
    }
    this.multiTransformPivot.mount(scene);
    this.multiTransformPivot.attach(objects, computeSelectionCentroid(worldPositions));
    this.multiTransformMemberIds = ids.filter((id) => this.objectRegistry?.get(id));
    this.transformController.attach(this.multiTransformPivot.pivot);
  }

  private releaseSingleTransform(): void {
    this.singleTransformPivot?.release();
    this.singleTransformMemberId = null;
  }

  private releaseMultiTransform(): void {
    this.multiTransformPivot?.release();
    this.multiTransformMemberIds = [];
  }

  /** Restore drag-start node transforms and emit transformCancel (Provider pairing). */
  abortTransformDrag(onlyWhileDragging = false): void {
    this.transformController?.restoreAndCancel(onlyWhileDragging);
  }

  private emitTransformCancel(): void {
    if (this.multiTransformMemberIds.length > 1) {
      for (const id of this.multiTransformMemberIds) {
        this.refreshBoundingBox(id);
      }
    } else {
      const id = this.getTransformTargetId();
      if (id) {
        this.refreshBoundingBox(id);
      }
    }
    this.events.emit("transformCancel", undefined);
  }

  private commitSingleTransform(): void {
    const id = this.singleTransformMemberId;
    const handle = id ? this.objectRegistry?.get(id) : undefined;
    if (
      shouldAbortFailedTransformCommit({
        mode: "single",
        targetId: id,
        canEdit: Boolean(id && this.canEditObject(id)),
        hasHandle: Boolean(handle),
        payloadCount: 0,
      })
    ) {
      this.abortTransformDrag();
      return;
    }

    const pose = this.captureObjectWorldPose(handle!);
    this.transformController?.detach();
    this.singleTransformPivot?.release();
    this.singleTransformMemberId = null;
    const committed = this.bakeObjectWorldPose(handle!, pose);

    this.refreshBoundingBox(id!);
    this.events.emit("transformEnd", committed);
    this.syncTransformAttachment();
  }

  private commitMultiTransform(): void {
    const ids = [...this.multiTransformMemberIds];
    // Only decide which objects can commit; do NOT read transforms while parented to pivot
    // (getTransform reads local position/rotation/scale).
    const commitIds = ids.filter(
      (id) => this.canEditObject(id) && Boolean(this.objectRegistry?.get(id)),
    );

    if (
      shouldAbortFailedTransformCommit({
        mode: "multi",
        targetId: null,
        canEdit: true,
        hasHandle: true,
        payloadCount: commitIds.length,
      })
    ) {
      this.abortTransformDrag();
      return;
    }

    // Capture world poses while still parented to the gizmo pivot.
    const captured: TransformEndPayload[] = [];
    for (const id of commitIds) {
      const handle = this.objectRegistry?.get(id);
      if (!handle) {
        continue;
      }
      captured.push(this.captureObjectWorldPose(handle));
    }

    this.transformController?.detach();
    this.multiTransformPivot?.release();

    const pivot = this.multiTransformPivot?.pivot;
    if (pivot) {
      pivot.position.set(0, 0, 0);
      pivot.rotation.set(0, 0, 0);
      pivot.scaling.set(1, 1, 1);
      pivot.rotationQuaternion = null;
      pivot.computeWorldMatrix(true);
    }

    const payloads: TransformEndPayload[] = [];
    for (const pose of captured) {
      const handle = this.objectRegistry?.get(pose.id);
      if (!handle) {
        continue;
      }
      payloads.push(this.bakeObjectWorldPose(handle, pose));
      this.refreshBoundingBox(pose.id);
    }

    if (
      shouldAbortFailedTransformCommit({
        mode: "multi",
        targetId: null,
        canEdit: true,
        hasHandle: true,
        payloadCount: payloads.length,
      })
    ) {
      // Handles vanished after release; still pair the Provider transaction.
      this.events.emit("transformCancel", undefined);
      return;
    }

    this.events.emit("transformEndBatch", payloads);

    if (isTransformToolMode(this.mode)) {
      queueMicrotask(() => {
        if (isTransformToolMode(this.mode)) {
          this.syncTransformAttachment();
        }
      });
    }
  }

  private getTransformTargetId(): string | null {
    if (this.multiTransformMemberIds.length === 1) {
      return this.multiTransformMemberIds[0];
    }
    const selection = this.getEditableSelection();
    return selection[0] ?? null;
  }

  private captureObjectWorldPose(handle: {
    id: string;
    object3d: unknown;
  }): TransformEndPayload {
    const world = readWorldTransform(asTransformNode(handle.object3d));
    return { id: handle.id, ...world };
  }

  /**
   * 释放 Gizmo 后把世界姿态写回节点，返回要落盘的姿态：顶层物体为世界值，
   * 挂载子物体为相对父物体的局部值；其它父节点（如多选变换枢轴）保持原样。
   */
  private bakeObjectWorldPose(
    handle: { id: string; object3d: unknown },
    pose: TransformEndPayload,
  ): TransformEndPayload {
    const node = asTransformNode(handle.object3d);
    const mountParent = this.objectRegistry?.getMountParent(handle.id);
    if (mountParent && node.parent === mountParent.attachmentPivot) {
      return { id: pose.id, ...applyWorldTransformUnderParent(node, pose) };
    }
    if (node.parent) {
      return pose;
    }
    applyWorldTransform(node, pose);
    return pose;
  }

  private captureAndBakeObjectPose(handle: {
    id: string;
    object3d: unknown;
  }): TransformEndPayload {
    return this.bakeObjectWorldPose(handle, this.captureObjectWorldPose(handle));
  }

  /** 写入世界坐标；挂载子物体换算成相对父物体的局部坐标，payload 为局部值 */
  private applyPosition(id: string, position: Vec3): TransformEndPayload | null {
    const handle = this.objectRegistry?.get(id);
    if (!handle) {
      return null;
    }
    const node = asTransformNode(handle.object3d);
    if (node.parent) {
      refreshWorldMatrixChain(node.parent as TransformNode);
    }
    node.setAbsolutePosition(new Vector3(position.x, position.y, position.z));
    this.refreshBoundingBox(id);
    const transform = handle.getTransform();
    return { id, ...transform };
  }

  private refreshBoundingBox(id: string): void {
    const bbox = this.boundingBoxes.get(id);
    const handle = this.objectRegistry?.get(id);
    if (!bbox || !handle) {
      return;
    }
    bbox.update(readObjectBounds(handle) as never);
  }
}

const primaryColorHex = (colors: Viz3DColorMap): string =>
  `#${colors.primary.toString(16).padStart(6, "0")}`;

const asTransformNode = (node: unknown): TransformNode => node as TransformNode;

/** 对齐、均布判断「没动」的容差：0.001 mm */
const POSITION_EPSILON_M = 1e-6;

const readObjectBounds = (handle: SceneObjectHandle): WorldBounds =>
  getWorldBounds(asTransformNode(handle.selectionBoundsTarget));

const worldBoundsCenter = (bounds: WorldBounds): Vec3 => ({
  x: (bounds.min.x + bounds.max.x) / 2,
  y: (bounds.min.y + bounds.max.y) / 2,
  z: (bounds.min.z + bounds.max.z) / 2,
});

const worldBoundsMaxExtent = (bounds: WorldBounds): number => {
  const sx = bounds.max.x - bounds.min.x;
  const sy = bounds.max.y - bounds.min.y;
  const sz = bounds.max.z - bounds.min.z;
  return Math.max(sx, sy, sz, 1);
};

const boundsCorners = (bounds: WorldBounds): Vec3[] => [
  { x: bounds.min.x, y: bounds.min.y, z: bounds.min.z },
  { x: bounds.max.x, y: bounds.min.y, z: bounds.min.z },
  { x: bounds.min.x, y: bounds.max.y, z: bounds.min.z },
  { x: bounds.max.x, y: bounds.max.y, z: bounds.min.z },
  { x: bounds.min.x, y: bounds.min.y, z: bounds.max.z },
  { x: bounds.max.x, y: bounds.min.y, z: bounds.max.z },
  { x: bounds.min.x, y: bounds.max.y, z: bounds.max.z },
  { x: bounds.max.x, y: bounds.max.y, z: bounds.max.z },
];

/** 一格视口的投影：在近裁剪面以内（相机背后）的点为 null */
const cellProjector = (camera: Camera, rect: SlotRect): CellProjector => {
  const view = camera.getViewMatrix();
  const near = camera.minZ + 1e-4;
  const right = camera.getDirection(Vector3.Right());
  const forward = camera.getDirection(Vector3.Forward());
  const orthographic = camera.mode === Camera.ORTHOGRAPHIC_CAMERA;
  const scratch = new Vector3();
  const project = (point: Vec3): Pt | null => {
    scratch.set(point.x, point.y, point.z);
    if (Vector3.TransformCoordinates(scratch, view).z < near) return null;
    const projected = projectWorldToCell(point, camera, rect);
    return { x: projected.x, y: projected.y };
  };
  return {
    project,
    pixelsPerMeter: (point) => {
      const a = project(point);
      const b = project({ x: point.x + right.x, y: point.y + right.y, z: point.z + right.z });
      return a && b ? Math.hypot(b.x - a.x, b.y - a.y) : 1;
    },
    viewDirection: (point) => {
      const fallback = { x: forward.x, y: forward.y, z: forward.z };
      if (orthographic) return fallback;
      const eye = camera.globalPosition;
      return normalizeVec(subVec(point, { x: eye.x, y: eye.y, z: eye.z })) ?? fallback;
    },
  };
};

/** 画布坐标处这一格相机的视线 */
const cellRay = (camera: Camera, point: Pt): PoseRay | null => {
  const scene = camera.getScene();
  if (!scene) return null;
  const ray = scene.createPickingRay(point.x, point.y, null, camera);
  const direction = normalizeVec({ x: ray.direction.x, y: ray.direction.y, z: ray.direction.z });
  return direction ? { origin: { x: ray.origin.x, y: ray.origin.y, z: ray.origin.z }, direction } : null;
};

const sceneContainer = (scene: Scene) => ({
  add: (object: unknown) => {
    asTransformNode(object).setParent(null, true);
    void scene;
  },
  remove: (object: unknown) => {
    asTransformNode(object).dispose();
  },
});
