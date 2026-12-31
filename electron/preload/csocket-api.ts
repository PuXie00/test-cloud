import { ipcRenderer, type IpcRendererEvent } from 'electron'
import type { AssetWriteCommand } from '../../shared/asset/commands'
import type { ActionDataSaveItem } from '../../shared/csocket/action-data-save'
import type { SafetyGroupWriteItem } from '../../shared/csocket/safety-group'
import { CSOCKET_CHANNELS } from '../../shared/csocket/channels'
import { getObservedStopGeneration } from './panel-api'
import type { AxisDetailFrame } from '../../shared/csocket/axis-detail'
import type { AxisInfo } from '../../shared/csocket/axis-info'
import type { DeviceOwner } from '../../shared/csocket/device-owners'
import type { LogExportResult } from '../../shared/csocket/operation-log'
import type { SignalRuleSet, SignalTrigger, TimecodeFrame } from '../../shared/external-signals'
import type {
  CsocketConfigureContext,
  CsocketMessageEvent,
  CsocketResult,
  CppAckResult,
  CsocketSendOpts,
} from '../../shared/csocket/types'

type MsgHandler = (msg: CppAckResult) => void

const onChannel = <T>(channel: string, cb: (payload: T) => void): (() => void) => {
  const listener = (_e: IpcRendererEvent, payload: T) => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const invokeSend =
  <Result = CppAckResult, Item = unknown>(channel: string) =>
  (items: Item[], opts?: CsocketSendOpts): Promise<Result> =>
    ipcRenderer.invoke(channel, items, opts, getObservedStopGeneration())

const invokeOptionalSend =
  (channel: string) =>
  (items?: unknown[], opts?: CsocketSendOpts): Promise<CppAckResult> =>
    ipcRenderer.invoke(channel, items, opts, getObservedStopGeneration())

/** preload 仅转发业务 IPC；WebSocket 连接生命周期由 main 管理 */
export const createCsocketApi = () => ({
  assetWrite: (command: AssetWriteCommand): Promise<CppAckResult> =>
    ipcRenderer.invoke(CSOCKET_CHANNELS.assetWrite, command),
  configure: (ctx: CsocketConfigureContext) =>
    ipcRenderer.invoke(CSOCKET_CHANNELS.configure, ctx) as Promise<CsocketResult<null>>,
  openProject: invokeSend(CSOCKET_CHANNELS.openProject),
  downloadPlcProject: invokeSend(CSOCKET_CHANNELS.downloadPlcProject),
  addDevicePlc: invokeSend(CSOCKET_CHANNELS.addDevicePlc),
  deleteDevicePlc: invokeSend(CSOCKET_CHANNELS.deleteDevicePlc),

  // Motor
  configureAxisParamMotor: invokeSend(CSOCKET_CHANNELS.configureAxisParamMotor),
  enableMotor: invokeSend(CSOCKET_CHANNELS.enableMotor),
  resetAlarmMotor: invokeSend(CSOCKET_CHANNELS.resetAlarmMotor),
  clear731AlarmMotor: invokeSend(CSOCKET_CHANNELS.clear731AlarmMotor),
  lightSlaveMotor: invokeSend(CSOCKET_CHANNELS.lightSlaveMotor),
  setPositionMotor: invokeSend(CSOCKET_CHANNELS.setPositionMotor),
  jogMotor: invokeSend(CSOCKET_CHANNELS.jogMotor),
  moveAbsMotor: invokeSend(CSOCKET_CHANNELS.moveAbsMotor),
  stopMotor: invokeSend(CSOCKET_CHANNELS.stopMotor),
  eStopMotor: invokeSend(CSOCKET_CHANNELS.eStopMotor),
  torqueTestMotor: invokeSend(CSOCKET_CHANNELS.torqueTestMotor),
  brakeTestMotor: invokeSend(CSOCKET_CHANNELS.brakeTestMotor),
  commTestMotor: invokeSend(CSOCKET_CHANNELS.commTestMotor),
  readAxisStateMotor: invokeSend(CSOCKET_CHANNELS.readAxisStateMotor),
  readAxisDiagnosticsPolling: invokeSend<CppAckResult<AxisInfo>, { deviceId: number }>(CSOCKET_CHANNELS.readAxisDiagnosticsPolling),
  readAxisStatusMotor: invokeSend(CSOCKET_CHANNELS.readAxisStatusMotor),
  configureAxisRunParamMotor: invokeSend(CSOCKET_CHANNELS.configureAxisRunParamMotor),
  readAxisRunParamMotor: invokeSend(CSOCKET_CHANNELS.readAxisRunParamMotor),

  // Model
  addModelWithDefaultValues: invokeSend(CSOCKET_CHANNELS.addModelWithDefaultValues),
  modifyModelType: invokeSend(CSOCKET_CHANNELS.modifyModelType),
  scanAllMaster: invokeOptionalSend(CSOCKET_CHANNELS.scanAllMaster),
  coupleModel: invokeSend(CSOCKET_CHANNELS.coupleModel),
  enableModel: invokeSend(CSOCKET_CHANNELS.enableModel),
  resetModel: invokeOptionalSend(CSOCKET_CHANNELS.resetModel),
  jogModel: invokeSend(CSOCKET_CHANNELS.jogModel),
  moveTargetModel: invokeSend(CSOCKET_CHANNELS.moveTargetModel),
  stopModel: invokeSend(CSOCKET_CHANNELS.stopModel),
  eStopModel: invokeSend(CSOCKET_CHANNELS.eStopModel),
  configureModelParamModel: invokeSend(CSOCKET_CHANNELS.configureModelParamModel),
  configureRailBindingModel: invokeSend(CSOCKET_CHANNELS.configureRailBindingModel),
  readModelInfo: invokeSend(CSOCKET_CHANNELS.readModelInfo),

  // PLC
  simulationSwitchPlc: invokeSend(CSOCKET_CHANNELS.simulationSwitchPlc),
  allStopPlc: invokeOptionalSend(CSOCKET_CHANNELS.allStopPlc),
  busResetPlc: invokeSend(CSOCKET_CHANNELS.busResetPlc),
  resetPlc: invokeOptionalSend(CSOCKET_CHANNELS.resetPlc),
  actionStop: invokeSend<CppAckResult[]>(CSOCKET_CHANNELS.actionStop),
  ruleStartPlc: invokeSend(CSOCKET_CHANNELS.ruleStartPlc),
  ruleDeletePlc: invokeOptionalSend(CSOCKET_CHANNELS.ruleDeletePlc),
  addMotorPlc: invokeSend(CSOCKET_CHANNELS.addMotorPlc),
  syncMotorPlc: invokeSend(CSOCKET_CHANNELS.syncMotorPlc),
  deleteMotorPlc: invokeSend(CSOCKET_CHANNELS.deleteMotorPlc),
  addModelPlc: invokeSend(CSOCKET_CHANNELS.addModelPlc),
  deleteModelPlc: invokeSend(CSOCKET_CHANNELS.deleteModelPlc),
  downloadPlcInfoPlc: invokeSend(CSOCKET_CHANNELS.downloadPlcInfoPlc),
  clearConfigPlc: invokeOptionalSend(CSOCKET_CHANNELS.clearConfigPlc),
  actionReady: invokeSend<CppAckResult[], ActionDataSaveItem>(CSOCKET_CHANNELS.actionReady),
  actionCancelPrepare: invokeSend<CppAckResult[]>(CSOCKET_CHANNELS.actionCancelPrepare),
  actionGo: invokeSend<CppAckResult[]>(CSOCKET_CHANNELS.actionGo),
  actionSpeedScale: invokeSend<CppAckResult[]>(CSOCKET_CHANNELS.actionSpeedScale),
  disconnectMotionConfigPlc: invokeSend(CSOCKET_CHANNELS.disconnectMotionConfigPlc),
  writeSafetyGroupPlc: invokeSend<CppAckResult, SafetyGroupWriteItem>(CSOCKET_CHANNELS.writeSafetyGroupPlc),

  // PLC 读取 / 状态查询
  projectVerifyPlc: invokeOptionalSend(CSOCKET_CHANNELS.projectVerifyPlc),
  scanMasterPlc: invokeOptionalSend(CSOCKET_CHANNELS.scanMasterPlc),
  readSlaveDevicesPlc: invokeOptionalSend(CSOCKET_CHANNELS.readSlaveDevicesPlc),
  slaveCommErrorPlc: invokeOptionalSend(CSOCKET_CHANNELS.slaveCommErrorPlc),
  readRuleListPlc: invokeOptionalSend(CSOCKET_CHANNELS.readRuleListPlc),
  autoListReadPlc: invokeOptionalSend(CSOCKET_CHANNELS.autoListReadPlc),

  // 操作日志与报警记录
  logQuery: invokeSend(CSOCKET_CHANNELS.logQuery),
  logExport: () => ipcRenderer.invoke(CSOCKET_CHANNELS.logExport) as Promise<LogExportResult>,
  logFilterOptions: invokeOptionalSend(CSOCKET_CHANNELS.logFilterOptions),
  logAlarmReview: invokeSend(CSOCKET_CHANNELS.logAlarmReview),
  logWrite: invokeSend(CSOCKET_CHANNELS.logWrite),

  // 软件授权
  authLocalStatus: invokeOptionalSend(CSOCKET_CHANNELS.authLocalStatus),
  authActivate: invokeSend(CSOCKET_CHANNELS.authActivate),
  authVerify: invokeOptionalSend(CSOCKET_CHANNELS.authVerify),
  authSkip: invokeOptionalSend(CSOCKET_CHANNELS.authSkip),
  getLicenseSnapshot: () =>
    ipcRenderer.invoke(CSOCKET_CHANNELS.getLicenseSnapshot) as Promise<CppAckResult>,


  getMasterStatusSnapshot: () =>
    ipcRenderer.invoke(CSOCKET_CHANNELS.getMasterStatusSnapshot) as Promise<CppAckResult>,
  getModelInfoSnapshot: () =>
    ipcRenderer.invoke(CSOCKET_CHANNELS.getModelInfoSnapshot) as Promise<CppAckResult>,
  getAxisInfoSnapshot: () =>
    ipcRenderer.invoke(CSOCKET_CHANNELS.getAxisInfoSnapshot) as Promise<CppAckResult>,
  setDeviceOwners: (owners: DeviceOwner[]): Promise<void> =>
    ipcRenderer.invoke(CSOCKET_CHANNELS.setDeviceOwners, owners),
  setAxisDetailSelection: (deviceIds: number[]): Promise<void> =>
    ipcRenderer.invoke(CSOCKET_CHANNELS.setAxisDetailSelection, deviceIds),
  onAxisDetailFrame: (cb: (frame: AxisDetailFrame) => void) => onChannel(CSOCKET_CHANNELS.axisDetailFrame, cb),

  onReadMasterStatusPolling: (cb: MsgHandler) => onChannel(CSOCKET_CHANNELS.readMasterStatusPolling, cb),
  onReadModelInfoPolling: (cb: MsgHandler) => onChannel(CSOCKET_CHANNELS.readModelInfoPolling, cb),
  onReadAxisInfoPolling: (cb: MsgHandler) => onChannel(CSOCKET_CHANNELS.readAxisInfoPolling, cb),
  onReadActionRun: (cb: MsgHandler) => onChannel(CSOCKET_CHANNELS.readActionRun, cb),
  onVerifyProject: (cb: MsgHandler) => onChannel(CSOCKET_CHANNELS.verifyProject, cb),
  onClockSync: (cb: MsgHandler) => onChannel(CSOCKET_CHANNELS.clockSync, cb),
  setSignalRules: (set: SignalRuleSet): Promise<CppAckResult<{ ruleSetId: string }>> =>
    ipcRenderer.invoke(CSOCKET_CHANNELS.setSignalRules, set),
  getSignalConnected: (): Promise<boolean> => ipcRenderer.invoke(CSOCKET_CHANNELS.getSignalConnected),
  onSignalConnection: (cb: (connected: boolean) => void) => onChannel(CSOCKET_CHANNELS.signalConnection, cb),
  onSignalTrigger: (cb: (event: SignalTrigger) => void) => onChannel(CSOCKET_CHANNELS.signalTrigger, cb),
  onTimecode: (cb: (frame: TimecodeFrame | null) => void) => onChannel(CSOCKET_CHANNELS.timecode, cb),
  onLog: (cb: MsgHandler) => onChannel(CSOCKET_CHANNELS.logPush, cb),
  onLicense: (cb: MsgHandler) => onChannel(CSOCKET_CHANNELS.licensePush, cb),
})

export type CsocketApi = ReturnType<typeof createCsocketApi>
