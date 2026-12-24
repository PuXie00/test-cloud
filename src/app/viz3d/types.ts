import type { ControlType } from "@/app/project/configuration-types";
import type { VirtualAxisId, VirtualAxisValues } from "@/app/project/project-document-types";

export type Vec3 = { x: number; y: number; z: number };

export type SlotRect = { left: number; top: number; width: number; height: number };

export type Disposable = { dispose: () => void };

export type Viz3DColorKey =
  | "canvas"
  | "background"
  | "muted"
  | "primary"
  | "show"
  | "secondary"
  | "warning"
  | "destructive"
  | "foreground"
  | "mutedForeground"
  | "border";

export type Viz3DColorMap = Record<Viz3DColorKey, number>;

/** 地面网格总尺寸（米），0 表示不显示网格。 */
export const GRID_SIZE_PRESETS = [0, 10, 20, 40, 80] as const;
export type GridSizeM = (typeof GRID_SIZE_PRESETS)[number];

export type AxesConfig = { size: number };

export type Viz3DOptions = {
  pixelRatioCap?: number;
  fps?: number;
};

export type SceneObjectStatus =
  | "ready"
  | "running"
  | "warning"
  | "alarm"
  | "disabled"
  | "offline";

export type PresetShape = "cube" | "cyl" | "sphere" | "ring" | "sqRing" | "prism6";

export type ModelFormat = "obj" | "glb";

export type ModelSource = { id: string };

export type LoadModelOptions = {
  id?: string;
  targetSize?: number;
  format?: ModelFormat;
  name?: string;
  /** OBJ 的 .mtl 和贴图，File.name 与 mtllib、MTL 贴图项里的文件名一致 */
  assets?: readonly File[];
};

export type ModelLoadedPayload =
  | { id: string; ok: true; format: ModelFormat }
  | { id: string; ok: false; error: string };

export type HoistAxisConfig = {
  key: string;
  motorId: string | null;
  mount: { x: number; z: number };
  index: number;
  /** 同主控+同口 0 基显示序号；未绑定或电机缺失为 null */
  motorDisplayIndex: number | null;
};

/** 模型朝向可编辑欧拉轴（与侧栏 / 旋转 Gizmo 一致） */
export type ModelRotationAxis = "x" | "y" | "z";

export type SceneObjectConfig = {
  id: string;
  name?: string;
  shape: PresetShape;
  dimensions: { w: number; h: number; d: number };
  /** 预设圆环 / 方环中空部分的 XZ 尺寸（米）：圆环 w = d = 内径，方环为内框宽 / 深；缺省按默认壁厚 */
  holeDimensions?: { w: number; d: number };
  position: Vec3;
  /** 3D 模型变换中心相对几何中心的局部偏移（米），不改变吊点/运动基准 */
  centerOffset: Vec3;
  /** 模型朝向，弧度（工程侧存 deg） */
  rotation: Vec3;
  /**
   * 允许的模型旋转轴；缺省视为 XYZ。
   * 带 v2/v3 的控制类型由工程侧同步为仅 `y`。
   */
  rotationAxes?: readonly ModelRotationAxis[];
  color: string;
  /** 导入模型是否用 color 染色（只染没贴图的材质）；缺省 false 保持模型自己的材质。预设形状始终用 color */
  tintModel?: boolean;
  status?: SceneObjectStatus;
  model?: ModelSource;
  hoistAxes?: HoistAxisConfig[];
  /** 选中的电机：序号牌和吊环变青 */
  selectedMotorIds?: string[];
  /** 三屏里正在看属性的电机：浅色圈，和选中（要动的）是两回事 */
  inspectedMotorIds?: string[];
  showHoistPoints?: boolean;
  /** 只画这些电机的吊点；缺省全画 */
  hoistMotorIds?: string[];
  /** 哪些吊点带序号牌；缺省都带 */
  hoistLabels?: "all" | "unbound" | "none";
  /** 电机还分着：机身画成亮玻璃，棱线和吊环用物体颜色 */
  uncoupled?: boolean;
  /** 没有实时数据：机身只剩虚线空壳。和 uncoupled 不会同时成立 */
  offline?: boolean;
  /** 虚轴 → 3D 姿态的 PLC 运动学参数；缺省表示无虚轴，走遥测 deviceType 映射 */
  kinematics?: VirtualAxisKinematics;
  /**
   * 挂载的父物体 id：根节点挂到父物体运动枢轴下，自动叠加父物体实时姿态；
   * 此时 position / rotation 为相对父物体的局部值
   */
  parentId?: string | null;
};

/** 与汇川 PLC 正解一致的虚轴解释参数；吊点坐标取自 hoistAxes */
export type VirtualAxisKinematics = {
  controlType: ControlType;
  /** 模型运行方向：1 正向（v1 增大下降），2 反向（v1 增大上升）；只影响 v1 */
  runDirection: 1 | 2;
  /** 原点到滑轮距离（mm），PLC BaseHeight */
  pulleyDistance: number;
  /** 升降上限（mm），PLC maxheight */
  maxHeight: number;
  /** 多点摆初始倾斜方向（deg），PLC betainit */
  betaInit: number;
};

export type SelectionMode = "single" | "toggle" | "deselect";

/** 3D 点选 / 框选对象：物体，或吊点电机（搭建调试） */
export type PickMode = "object" | "motor";

export const VIEW_PRESETS = ["top", "bottom", "front", "back", "side", "left", "persp", "iso"] as const;
export type ViewPreset = (typeof VIEW_PRESETS)[number];

/** Current screen-right, screen-up and outward camera axes in world coordinates. */
export type CellOrientation = { right: Vec3; up: Vec3; towardCamera: Vec3 };

/** 一格视口的相机状态 */
export type SavedCameraView = {
  target: [number, number, number];
  alpha: number;
  beta: number;
  zoomRadius: number;
  orthoHalfHeight: number;
  preset: ViewPreset;
  focalLengthMm: number;
  /** 旧视图未指定时，由 preset 推断投影方式。 */
  orthographic?: boolean;
};

export type ViewportLayout = "single" | "dual" | "quad";

export type ViewportSplit = { x: number; y: number };

/**
 * 视口格：main 是主透视格（单视图那一格，也是双视图、四视图的左上格），
 * 其余按所在位置命名，每格的视角都可以自己改。
 */
export type ViewportCellId = "main" | "dualRight" | "quadTopRight" | "quadBottomLeft" | "quadBottomRight";

export type SecondaryViewportCellId = Exclude<ViewportCellId, "main">;

/** 工程落盘 / 视口恢复：顶层字段是主格相机，其余格和各页面布局可缺省 */
export type SavedView = SavedCameraView & {
  /** 地面网格总尺寸（米），0 表示隐藏 */
  gridSize: GridSizeM;
  /** 主格以外各格的相机；缺省用该格默认视角 */
  cells?: Partial<Record<SecondaryViewportCellId, SavedCameraView>>;
  /** 单 / 双 / 四视图（所有页面共用一套）；缺省单视图 */
  layout?: ViewportLayout;
  /** 格间分隔比例；缺省各一半 */
  split?: ViewportSplit;
};

/** 一格视口在区域里的位置（占整块画布的比例）与相机概况，供界面画格名和分隔条 */
export type ViewportCellInfo = {
  id: ViewportCellId;
  rect: SlotRect;
  preset: ViewPreset;
  orthographic: boolean;
  followTarget: string | null;
};

export type ViewportState = {
  layout: ViewportLayout;
  split: ViewportSplit;
  activeCellId: ViewportCellId;
  maximizedCellId: ViewportCellId | null;
  cells: ViewportCellInfo[];
};

export type CameraPose = { position: Vec3; target: Vec3 };

export type ToolMode = "select" | "translate" | "rotate" | "scale" | "measure";

export type ScreenRect = { left: number; top: number; width: number; height: number };

export type TransformMode = "translate" | "rotate" | "scale";

export type AlignAxis = "x" | "y" | "z";
export type AlignEdge = "min" | "center" | "max";

export type BoundingBoxKind = "box" | "sphere";

export type TransformEndPayload = {
  id: string;
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
};

export type PivotChangePayload = {
  id: string;
  position: Vec3;
  centerOffset: Vec3;
};

export type TelemetryDeviceType = "lift-truss" | "mover" | "rotator" | "lift-pitch";

export type TelemetryBinding = { objectId: string; snapshotId: string };

/** Engine-facing telemetry slice (decoupled from monitor-data). */
export type TelemetrySnapshotInput = {
  snapshotId: string;
  name: string;
  status: SceneObjectStatus;
  deviceType: TelemetryDeviceType;
  values: Record<string, number>;
  speed: number;
  torquePercent: number;
  /** When present, transform is resolved from virtual axes instead of deviceType mapping. */
  virtualAxisValues?: VirtualAxisValues;
};

/** 吊点电机轴类型：线性显示粗线，无极旋转显示表盘指针 */
export type HoistTravelAxisKind = "linear" | "rotary";

/** 电机轴方向：正向时位置增大向下 / 俯视顺时针，反向时向上 / 逆时针 */
export type HoistTravelDirection = "forward" | "reverse";

/** 电机现在怎样，决定吊点上位置线的颜色 */
export type HoistMotorState = "idle" | "moving" | "alarm";

/** 吊点电机的实时情况（位置：线性 mm，无极旋转 °；0 为原位） */
export type HoistTravelInput = {
  motorId: string;
  axisKind: HoistTravelAxisKind;
  direction: HoistTravelDirection;
  /** null：只按状态变色、不画行程（已耦合的整机已经在实际位置上） */
  position: number | null;
  state: HoistMotorState;
};

/** 电机牌子的锚点：吊点和位置线线头在画布上的位置（CSS px）；没有行程时线头是吊环顶 */
export type MotorTagAnchor = {
  motorId: string;
  objectId: string;
  /** 第几个吊点，从 0 起 */
  axisIndex: number;
  /** 序号牌上的字，跟随「吊点序号 / 电机序号」 */
  label: string;
  hoist: { x: number; y: number };
  end: { x: number; y: number };
};

/** 一格视口里的电机牌子 */
export type MotorTagCell = { rect: SlotRect; anchors: MotorTagAnchor[] };

/** 画在画布上面的牌子占的地方（画布坐标）：点在这里等于点中 target */
export type PickArea = { rect: SlotRect; target: PickTarget };

export type Quat = { x: number; y: number; z: number; w: number };

export type RuntimeTransform = {
  /** 物体根世界位置（米） */
  position: Vec3;
  /** 运动枢轴欧拉角（弧度）；存在 rotationQuaternion 时忽略 */
  rotation: Vec3;
  rotationQuaternion?: Quat;
  /** 运动枢轴相对物体根的局部位置（米）：非中心旋转补偿 + PLC 横向滑移 */
  pivotPosition?: Vec3;
  velocity?: Vec3;
};

export type { VirtualAxisId, VirtualAxisValues };

/** 搭建页临时展示的虚轴行程，长度用 mm，角度用 °。 */
export type SetupMotionRangePreview = {
  objectId: string;
  axis: VirtualAxisId;
  min: number;
  max: number;
  /** 多点摆的偏转预览使用摆动 X 的设定角度范围。 */
  swingRange?: { min: number; max: number };
};

export type TrajectoryPoint = Vec3;

export type DriveUnitLabelFields = {
  id?: string;
  position?: string;
  speed?: string;
  load?: string;
};

export type PickTarget =
  | { kind: "motor"; id: string }
  | { kind: "object"; id: string }
  | { kind: "hoist-axis"; objectId: string; axisKey: string; motorId?: string | null };

export type RecordingOptions = {
  fps?: number;
  mimeType?: string;
  videoBitsPerSecond?: number;
};

export type RecordingState = "idle" | "recording" | "unsupported" | "error";

export type RecordingStatePayload = {
  state: RecordingState;
  message?: string;
};
