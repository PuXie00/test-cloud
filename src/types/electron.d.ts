import type { RecordingAPI } from '../../shared/recording'
import type { PanelApi } from '../../shared/panel/types'
import type { ConsoleDisplaysAPI } from '../../shared/console-displays'
import type { KeyboardAnchor, SystemKeyboardMode } from '../../shared/system-keyboard'
/**
 * 渲染进程 Window API
 * 数据契约见 shared/project/types
 */
import type {
  CreateProjectParams,
  DeleteProjectParams,
  DiffEntry,
  ExportProjectParams,
  HistoryBackupParams,
  HistoryDiffParams,
  HistoryEntry,
  HistoryListParams,
  HistoryRestoreParams,
  ImportProjectParams,
  OpenProjectParams,
  ProjectDocumentLike,
  ProjectResult,
  ProjectSummary,
  RenameProjectParams,
  SaveAsProjectParams,
  SaveProjectParams,
} from '../../shared/project/types'
import type { ProjectRecoveryAPI } from '../../shared/project/recovery'
import type {
  StoredUpdatePackage,
  UpdateCheckResult,
  UpdateDownloadProgress,
  UpdateImportProgress,
  UpdatePickedFile,
  UpdateResult,
  UpdateScanCandidate,
  UpdateStatus,
} from '../../shared/update/types'
import type { ActionDataSaveItem } from '../../shared/csocket/action-data-save'
import type { SafetyGroupWriteItem } from '../../shared/csocket/safety-group'
import type { AxisDetailFrame } from '../../shared/csocket/axis-detail'
import type { SignalRuleSet, SignalTrigger, TimecodeFrame } from '../../shared/external-signals'
import type { AxisInfo } from '../../shared/csocket/axis-info'
import type { DeviceOwner } from '../../shared/csocket/device-owners'
import type { AssetWriteCommand } from '../../shared/asset/commands'
import type { LicenseAck, LicenseActivateItem } from '../../shared/csocket/license'
import type {
  LogAlarmReview,
  LogAlarmReviewParams,
  LogFilterOptions,
  LogQueryPage,
  LogExportResult,
  LogQueryParams,
  LogRecord,
  LogWriteParams,
} from '../../shared/csocket/operation-log'
import type {
  CsocketConfigureContext,
  CsocketMessageEvent,
  CppAckResult,
  CsocketSendOpts,
} from '../../shared/csocket/types'
export type { CppAckResult };
import type { ConfigResult, DeviceConfigCatalog } from '../../shared/config'
import type { AssetReadAPI } from '../../shared/asset/types'
import type { KinematicsSolveResult } from '../../shared/kinematics/types'
import type { AiRendererMessage, AiWriteRequest, AiWriteResult } from '../../shared/ai-bridge/types'
import type { AuthAPI } from '../../electron/preload/auth-api'
export type { AuthAPI }
import type { HaAPI } from '../../electron/preload/ha-api'
export type { HaAPI }

export type {
  CreateProjectParams,
  DeleteProjectParams,
  DiffEntry,
  ExportProjectParams,
  HistoryBackupParams,
  HistoryDiffParams,
  HistoryEntry,
  HistoryListParams,
  HistoryRestoreParams,
  ImportProjectParams,
  OpenProjectParams,
  ProjectDocumentLike,
  ProjectResult,
  ProjectSummary,
  RenameProjectParams,
  SaveAsProjectParams,
  SaveProjectParams,
} from '../../shared/project/types'

export type ProjectModelEntry = {
  modelId: string
  fileName: string
  ext: string // glb | obj
  sizeBytes: number
}

export type ProjectModelImportResult = ProjectModelEntry & {
  /** OBJ 引用了、但没找到或格式不支持的材质文件和贴图 */
  missingAssets: string[]
}

export type ProjectModelData = {
  data: ArrayBuffer
  fileName: string
  ext: string
  /** OBJ 的 .mtl 和贴图 */
  assets: { name: string; data: ArrayBuffer }[]
}

/** 工程域门面：window.projectAPI */
export type ProjectAPI = {
  list: () => Promise<ProjectResult<ProjectSummary[]>>
  create: (params: CreateProjectParams) => Promise<ProjectResult<ProjectSummary>>
  open: (
    params: OpenProjectParams,
  ) => Promise<ProjectResult<{ summary: ProjectSummary; document: ProjectDocumentLike }>>
  save: (params: SaveProjectParams) => Promise<ProjectResult<ProjectSummary>>
  saveAs: (params: SaveAsProjectParams) => Promise<ProjectResult<ProjectSummary>>
  rename: (params: RenameProjectParams) => Promise<ProjectResult<ProjectSummary>>
  delete: (params: DeleteProjectParams) => Promise<ProjectResult<null>>
  close: () => Promise<ProjectResult<null>>
  listHistory: (params?: HistoryListParams) => Promise<ProjectResult<HistoryEntry[]>>
  backupHistory: (params: HistoryBackupParams) => Promise<ProjectResult<HistoryEntry>>
  restoreHistory: (
    params: HistoryRestoreParams,
  ) => Promise<ProjectResult<ProjectDocumentLike>>
  diffHistory: (params: HistoryDiffParams) => Promise<ProjectResult<DiffEntry[]>>
  export: (params?: ExportProjectParams) => Promise<ProjectResult<{ filePath: string }>>
  import: (params?: ImportProjectParams) => Promise<ProjectResult<ProjectSummary>>
  recovery?: ProjectRecoveryAPI
  models: {
    list: () => Promise<ProjectResult<ProjectModelEntry[]>>
    import: (params?: {
      sourcePath?: string
    }) => Promise<ProjectResult<ProjectModelImportResult>>
    delete: (params: { modelId: string }) => Promise<ProjectResult<null>>
    read: (params: { modelId: string; includeAssets?: boolean }) => Promise<ProjectResult<ProjectModelData>>
  }
}

type CsocketSendFn<Result = CppAckResult, Item = unknown> = (items: Item[], opts?: CsocketSendOpts) => Promise<Result>

/** C++ Socket 域门面：window.csocketApi（连接由 main 常驻维护） */
export type CsocketAPI = {
  assetWrite: (command: AssetWriteCommand) => Promise<CppAckResult>
  configure: (ctx: CsocketConfigureContext) => Promise<void>
  openProject: CsocketSendFn
  downloadPlcProject: CsocketSendFn
  addDevicePlc: CsocketSendFn
  deleteDevicePlc: CsocketSendFn

  // Motor
  configureAxisParamMotor: CsocketSendFn
  enableMotor: CsocketSendFn
  resetAlarmMotor: CsocketSendFn
  clear731AlarmMotor: CsocketSendFn
  lightSlaveMotor: CsocketSendFn
  setPositionMotor: CsocketSendFn
  jogMotor: CsocketSendFn
  moveAbsMotor: CsocketSendFn
  stopMotor: CsocketSendFn
  eStopMotor: CsocketSendFn
  torqueTestMotor: CsocketSendFn
  brakeTestMotor: CsocketSendFn
  commTestMotor: CsocketSendFn
  readAxisStateMotor: CsocketSendFn
  readAxisDiagnosticsPolling: CsocketSendFn<CppAckResult<AxisInfo>, { deviceId: number }>
  readAxisStatusMotor: CsocketSendFn
  configureAxisRunParamMotor: CsocketSendFn
  readAxisRunParamMotor: CsocketSendFn

  // Model
  addModelWithDefaultValues: CsocketSendFn
  modifyModelType: CsocketSendFn
  scanAllMaster: CsocketSendFn
  coupleModel: CsocketSendFn
  enableModel: CsocketSendFn
  resetModel: CsocketSendFn
  jogModel: CsocketSendFn
  moveTargetModel: CsocketSendFn
  stopModel: CsocketSendFn
  eStopModel: CsocketSendFn
  configureModelParamModel: CsocketSendFn
  configureRailBindingModel: CsocketSendFn
  readModelInfo: CsocketSendFn

  // PLC
  simulationSwitchPlc: CsocketSendFn
  allStopPlc: CsocketSendFn
  busResetPlc: CsocketSendFn
  resetPlc: CsocketSendFn
  actionStop: CsocketSendFn<CppAckResult[]>
  ruleStartPlc: CsocketSendFn
  ruleDeletePlc: CsocketSendFn
  addMotorPlc: CsocketSendFn
  syncMotorPlc: CsocketSendFn
  deleteMotorPlc: CsocketSendFn
  addModelPlc: CsocketSendFn
  deleteModelPlc: CsocketSendFn
  downloadPlcInfoPlc: CsocketSendFn
  clearConfigPlc: CsocketSendFn
  actionReady: CsocketSendFn<CppAckResult[], ActionDataSaveItem>
  actionCancelPrepare: CsocketSendFn<CppAckResult[]>
  actionGo: CsocketSendFn<CppAckResult[]>
  actionSpeedScale: CsocketSendFn<CppAckResult[]>
  disconnectMotionConfigPlc: CsocketSendFn
  writeSafetyGroupPlc: CsocketSendFn<CppAckResult, SafetyGroupWriteItem>

  // PLC 读取 / 状态查询
  projectVerifyPlc: CsocketSendFn
  scanMasterPlc: CsocketSendFn
  readSlaveDevicesPlc: CsocketSendFn
  slaveCommErrorPlc: CsocketSendFn
  readRuleListPlc: CsocketSendFn
  autoListReadPlc: CsocketSendFn

  // 操作日志与报警记录，均针对当前打开的工程
  logQuery: (items: LogQueryParams[], opts?: CsocketSendOpts) => Promise<CppAckResult<LogQueryPage>>
  logExport: () => Promise<LogExportResult>
  logFilterOptions: (items?: unknown[], opts?: CsocketSendOpts) => Promise<CppAckResult<LogFilterOptions>>
  logAlarmReview: (
    items: LogAlarmReviewParams[],
    opts?: CsocketSendOpts,
  ) => Promise<CppAckResult<LogAlarmReview>>
  /** 界面侧事件（如保存工程）交给 C++ 写入 */
  logWrite: (items: LogWriteParams[], opts?: CsocketSendOpts) => Promise<CppAckResult<LogRecord>>

  // 软件授权（C++ 判断离线期限与到期；回复的 data[0] 是最新授权状态）
  authLocalStatus: (items?: unknown[], opts?: CsocketSendOpts) => Promise<LicenseAck>
  authActivate: (items: LicenseActivateItem[], opts?: CsocketSendOpts) => Promise<LicenseAck>
  authVerify: (items?: unknown[], opts?: CsocketSendOpts) => Promise<LicenseAck>
  /** 开发模式（未打包）跳过授权 */
  authSkip: (items?: unknown[], opts?: CsocketSendOpts) => Promise<LicenseAck>
  getLicenseSnapshot: () => Promise<LicenseAck>

  getMasterStatusSnapshot: () => Promise<CppAckResult>
  getModelInfoSnapshot: () => Promise<CppAckResult>
  getAxisInfoSnapshot: () => Promise<CppAckResult>
  /** 模型、电机各在哪台主控上。主控断开时主进程据此作废它的读数，下载前据此只查要下载的主控 */
  setDeviceOwners: (owners: DeviceOwner[]) => Promise<void>

  onReadMasterStatusPolling: (cb: (msg: CppAckResult) => void) => () => void
  onReadModelInfoPolling: (cb: (msg: CppAckResult) => void) => () => void
  onReadAxisInfoPolling: (cb: (msg: CppAckResult) => void) => () => void
  setAxisDetailSelection: (deviceIds: number[]) => Promise<void>
  onAxisDetailFrame: (cb: (frame: AxisDetailFrame) => void) => () => void
  onReadActionRun: (cb: (msg: CppAckResult) => void) => () => void
  onVerifyProject: (cb: (msg: CppAckResult) => void) => () => void
  onClockSync: (cb: (msg: CppAckResult) => void) => () => void
  setSignalRules: (set: SignalRuleSet) => Promise<CppAckResult<{ ruleSetId: string }>>
  getSignalConnected: () => Promise<boolean>
  onSignalConnection: (cb: (connected: boolean) => void) => () => void
  onSignalTrigger: (cb: (event: SignalTrigger) => void) => () => void
  onTimecode: (cb: (frame: TimecodeFrame | null) => void) => () => void
  /** C++ 新写入的日志（Info|log） */
  onLog: (cb: (msg: CppAckResult<LogRecord>) => void) => () => void
  /** 授权状态变化（含 C++ 迟到的回复） */
  onLicense: (cb: (msg: LicenseAck) => void) => () => void
}

type ConfigAPI = {
  getCatalog: () => Promise<ConfigResult<DeviceConfigCatalog>>
}

export type KinematicsAPI = {
  solve: (items: unknown[]) => Promise<KinematicsSolveResult>
}

export type ConfirmToolParams = {
  title?: string
  message: string
  detail?: string
  confirmLabel?: string
  cancelLabel?: string
  /** 危险操作：使用 warning 图标 */
  danger?: boolean
}

/** 本地 AI 服务：渲染进程推送界面状态与工程配置，并处理 AI 的写入请求（window.aiBridgeApi） */
export type AiBridgeAPI = {
  publish: (message: AiRendererMessage) => void
  /** 注册写入处理，返回注销函数 */
  onWriteRequest: (
    handler: (request: AiWriteRequest) => AiWriteResult | Promise<AiWriteResult>,
  ) => () => void
}

/** 软件升级（window.updateAPI），见 shared/update/types.ts */
export type UpdateAPI = {
  status: () => Promise<UpdateResult<UpdateStatus>>
  /** 弹出选择文件；取消时 code 为 CANCELLED */
  pickPackage: () => Promise<UpdateResult<UpdatePickedFile>>
  /** 选择升级包目录，推荐本机可用的最高版本；取消时 code 为 CANCELLED。 */
  scanDirectory: () => Promise<UpdateResult<UpdateScanCandidate>>
  /** 导入（解压、校验）选好的升级包，过程走 onImportProgress */
  importPackage: (params: { filePath: string; expectedVersion?: string }) => Promise<UpdateResult<StoredUpdatePackage>>
  /** 导入进度，null 表示导入结束；返回注销函数 */
  onImportProgress: (listener: (progress: UpdateImportProgress | null) => void) => () => void
  check: () => Promise<UpdateResult<UpdateCheckResult>>
  download: () => Promise<UpdateResult<StoredUpdatePackage>>
  cancelDownload: () => Promise<UpdateResult<null>>
  /** 成功后软件会退出，安装程序装完再打开 */
  install: (params: { version: string }) => Promise<UpdateResult<null>>
  /** 下载进度，null 表示下载结束；返回注销函数 */
  onProgress: (listener: (progress: UpdateDownloadProgress | null) => void) => () => void
}

/** 工具域门面：window.toolAPI */
export type ToolAPI = {
  setSystemKeyboard?: (mode: SystemKeyboardMode, anchor?: KeyboardAnchor) => void
  confirm: (params: ConfirmToolParams) => Promise<boolean>
  /** 有没保存的修改：有时点窗口 ✕ 先发关闭请求，不直接关（测试 / 纯浏览器环境下没有） */
  setCloseGuard?: (guarded: boolean) => void
  /** 点了窗口 ✕（setCloseGuard 报过有修改时），返回注销函数 */
  onCloseRequest?: (listener: () => void) => () => void
  /** 可以关了：真正关闭窗口 */
  confirmClose?: () => void
}

declare global {
  interface Window {
    panelApi?: PanelApi
    consoleDisplays?: ConsoleDisplaysAPI
    assetAPI: AssetReadAPI
    projectAPI: ProjectAPI
    csocketApi: CsocketAPI
    kinematicsApi: KinematicsAPI
    configAPI: ConfigAPI
    toolAPI: ToolAPI
    recordingAPI?: RecordingAPI
    /** 测试 / 纯浏览器环境下不存在 */
    aiBridgeApi?: AiBridgeAPI
    /** 本机用户与权限；测试 / 纯浏览器环境下不存在 */
    authAPI?: AuthAPI
    /** 软件升级；测试 / 纯浏览器环境下不存在 */
    updateAPI?: UpdateAPI
    /** 主备热备；测试 / 纯浏览器环境下不存在 */
    haAPI?: HaAPI
    /** @deprecated 新域请用 xxxAPI；仅兼容尚未迁移的通道 */
    ipcRenderer: {
      on: (
        channel: string,
        listener: (event: unknown, ...args: unknown[]) => void,
      ) => (() => void) | void
      off: (channel: string, ...args: unknown[]) => void
      send: (channel: string, ...args: unknown[]) => void
      invoke: (channel: string, ...args: unknown[]) => Promise<unknown>
    }
  }
}

export {}
