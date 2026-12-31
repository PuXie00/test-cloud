import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron'
import path from 'node:path'
import type { AssetWriteCommand } from '../../../shared/asset/commands'
import type { ActionDataSaveItem } from '../../../shared/csocket/action-data-save'
import type {
  LogAlarmReviewParams,
  LogExportResult,
  LogQueryParams,
  LogWriteParams,
} from '../../../shared/csocket/operation-log'
import { CSOCKET_CHANNELS } from '../../../shared/csocket/channels'
import { isSafetyGroupWrite } from '../../../shared/csocket/safety-group'
import { isDeviceOwners } from '../../../shared/csocket/device-owners'
import type { LicenseActivateItem } from '../../../shared/csocket/license'
import type {
  CppAckResult,
  CsocketConfigureContext,
  CsocketSendOpts,
} from '../../../shared/csocket/types'
import { getProjectDir } from '../project/paths'
import { getCurrentProjectName } from '../project/service'
import { rendererStopGeneration } from '../panel/motion-access'
import type { CsocketApiService } from './api'
import { exportProjectLog } from './operation-log-export'

let registered = false

async function exportCurrentProjectLog(event: IpcMainInvokeEvent): Promise<LogExportResult> {
  const name = getCurrentProjectName()
  if (!name) throw new Error('没有打开工程')
  const projectDir = getProjectDir(name)
  const win = BrowserWindow.fromWebContents(event.sender)
  if (!win) throw new Error('找不到导出窗口')

  let defaultPath = `${name}.log`
  while (true) {
    const selected = await dialog.showSaveDialog(win, {
      title: '导出工程日志',
      defaultPath,
      filters: [{ name: '日志文件', extensions: ['log'] }],
      properties: ['showOverwriteConfirmation'],
    })
    if (selected.canceled || !selected.filePath) return { canceled: true }

    const exactName = path.extname(selected.filePath).toLowerCase() === '.log'
    const destination = exactName ? selected.filePath : `${selected.filePath}.log`
    try {
      await exportProjectLog(projectDir, destination, exactName)
      return { canceled: false }
    } catch (err) {
      // 补后缀后的文件名可能已经存在，让用户在保存框确认该文件。
      if (exactName || (err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      defaultPath = destination
    }
  }
}

type ItemsHandler = (
  items: unknown[],
  opts?: CsocketSendOpts,
) => Promise<CppAckResult | CppAckResult[]>

type OptionalItemsHandler = (
  items?: unknown[],
  opts?: CsocketSendOpts,
) => Promise<CppAckResult>

const handleItems = (channel: string, fn: ItemsHandler) => {
  ipcMain.handle(channel, async (_e, items: unknown[], opts?: CsocketSendOpts, generation = 0) =>
    rendererStopGeneration.run(generation, fn, items, opts),
  )
}

const handleOptionalItems = (channel: string, fn: OptionalItemsHandler) => {
  ipcMain.handle(
    channel,
    async (_e, items?: unknown[], opts?: CsocketSendOpts, generation = 0) =>
      rendererStopGeneration.run(generation, fn, items, opts),
  )
}

export type ObservePlcStop = (
  event: IpcMainInvokeEvent, targets: unknown, send: () => Promise<CppAckResult>,
) => Promise<CppAckResult>

export const registerCppSocketIpc = (api: CsocketApiService, observeStop?: ObservePlcStop): void => {
  if (registered) return
  registered = true

  api.wireClientEvents()
  ipcMain.handle(CSOCKET_CHANNELS.assetWrite, (_e, command: AssetWriteCommand) => api.assetWrite(command))
  ipcMain.handle(CSOCKET_CHANNELS.setSignalRules, (_e, set: unknown) => api.setSignalRules(set))
  ipcMain.handle(CSOCKET_CHANNELS.getSignalConnected, () => api.getSignalConnected())

  // 连接 / 心跳 / 重连由 main 自管，不向 UI 暴露 connect/disconnect/getStatus

  ipcMain.handle(
    CSOCKET_CHANNELS.configure,
    async (_e, ctx: CsocketConfigureContext) => api.configure(ctx),
  )

  handleItems(CSOCKET_CHANNELS.openProject, (items, opts) =>
    api.openProject(items as Parameters<CsocketApiService['openProject']>[0], opts),
  )
  handleItems(CSOCKET_CHANNELS.downloadPlcProject, (items, opts) =>
    api.downloadPlcProject(items as { deviceId: number }[], opts),
  )
  handleItems(CSOCKET_CHANNELS.addDevicePlc, (items, opts) =>
    api.addDevicePlc(items as Parameters<CsocketApiService['addDevicePlc']>[0], opts),
  )
  handleItems(CSOCKET_CHANNELS.deleteDevicePlc, (items, opts) =>
    api.deleteDevicePlc(items as Parameters<CsocketApiService['deleteDevicePlc']>[0], opts),
  )

  // Motor
  handleItems(CSOCKET_CHANNELS.configureAxisParamMotor, (items, opts) =>
    api.configureAxisParamMotor(
      items as Parameters<CsocketApiService['configureAxisParamMotor']>[0],
      opts,
    ),
  )
  handleItems(CSOCKET_CHANNELS.enableMotor, (items, opts) =>
    api.enableMotor(items as Parameters<CsocketApiService['enableMotor']>[0], opts),
  )
  handleItems(CSOCKET_CHANNELS.resetAlarmMotor, (items, opts) =>
    api.resetAlarmMotor(items as Parameters<CsocketApiService['resetAlarmMotor']>[0], opts),
  )
  handleItems(CSOCKET_CHANNELS.clear731AlarmMotor, (items, opts) =>
    api.clear731AlarmMotor(items as Parameters<CsocketApiService['clear731AlarmMotor']>[0], opts),
  )
  handleItems(CSOCKET_CHANNELS.lightSlaveMotor, (items, opts) =>
    api.lightSlaveMotor(items as { deviceId: number }[], opts),
  )
  handleItems(CSOCKET_CHANNELS.setPositionMotor, (items, opts) =>
    api.setPositionMotor(
      items as Parameters<CsocketApiService['setPositionMotor']>[0],
      opts,
    ),
  )
  handleItems(CSOCKET_CHANNELS.jogMotor, (items, opts) =>
    api.jogMotor(
      items as Parameters<CsocketApiService['jogMotor']>[0],
      opts,
    ),
  )
  handleItems(CSOCKET_CHANNELS.moveAbsMotor, (items, opts) =>
    api.moveAbsMotor(
      items as Parameters<CsocketApiService['moveAbsMotor']>[0],
      opts,
    ),
  )
  handleItems(CSOCKET_CHANNELS.stopMotor, (items, opts) =>
    api.stopMotor(items as Parameters<CsocketApiService['stopMotor']>[0], opts),
  )
  handleItems(CSOCKET_CHANNELS.eStopMotor, (items, opts) =>
    api.eStopMotor(items as { deceleration: number }[], opts),
  )
  handleItems(CSOCKET_CHANNELS.torqueTestMotor, (items, opts) =>
    api.torqueTestMotor(items, opts),
  )
  handleItems(CSOCKET_CHANNELS.brakeTestMotor, (items, opts) =>
    api.brakeTestMotor(items, opts),
  )
  handleItems(CSOCKET_CHANNELS.commTestMotor, (items, opts) =>
    api.commTestMotor(items as Parameters<CsocketApiService['commTestMotor']>[0], opts),
  )
  handleItems(CSOCKET_CHANNELS.readAxisStateMotor, (items, opts) =>
    api.readAxisStateMotor(items, opts),
  )
  handleItems(CSOCKET_CHANNELS.readAxisDiagnosticsPolling, (items, opts) =>
    api.readAxisDiagnosticsPolling(items as Parameters<CsocketApiService['readAxisDiagnosticsPolling']>[0], opts),
  )
  handleItems(CSOCKET_CHANNELS.readAxisStatusMotor, (items, opts) =>
    api.readAxisStatusMotor(items, opts),
  )
  handleItems(CSOCKET_CHANNELS.configureAxisRunParamMotor, (items, opts) =>
    api.configureAxisRunParamMotor(
      items as Parameters<CsocketApiService['configureAxisRunParamMotor']>[0],
      opts,
    ),
  )
  handleItems(CSOCKET_CHANNELS.readAxisRunParamMotor, (items, opts) =>
    api.readAxisRunParamMotor(items as Parameters<CsocketApiService['readAxisRunParamMotor']>[0], opts),
  )

  // Model
  handleItems(CSOCKET_CHANNELS.addModelWithDefaultValues, (items, opts) =>
    api.addModelWithDefaultValues(
      items as Parameters<CsocketApiService['addModelWithDefaultValues']>[0],
      opts,
    ),
  )
  handleItems(CSOCKET_CHANNELS.modifyModelType, (items, opts) =>
    api.modifyModelType(
      items as Parameters<CsocketApiService['modifyModelType']>[0],
      opts,
    ),
  )
  handleItems(CSOCKET_CHANNELS.scanAllMaster, (items, opts) =>
    api.scanAllMaster(items, opts),
  )
  handleItems(CSOCKET_CHANNELS.coupleModel, (items, opts) =>
    api.coupleModel(items as Parameters<CsocketApiService['coupleModel']>[0], opts),
  )
  handleItems(CSOCKET_CHANNELS.enableModel, (items, opts) =>
    api.enableModel(items as Parameters<CsocketApiService['enableModel']>[0], opts),
  )
  handleOptionalItems(CSOCKET_CHANNELS.resetModel, (items, opts) =>
    api.resetModel(items as Parameters<CsocketApiService['resetModel']>[0], opts),
  )
  handleItems(CSOCKET_CHANNELS.jogModel, (items, opts) =>
    api.jogModel(items as Parameters<CsocketApiService['jogModel']>[0], opts),
  )
  handleItems(CSOCKET_CHANNELS.moveTargetModel, (items, opts) =>
    api.moveTargetModel(
      items as Parameters<CsocketApiService['moveTargetModel']>[0],
      opts,
    ),
  )
  handleItems(CSOCKET_CHANNELS.stopModel, (items, opts) =>
    api.stopModel(items as Parameters<CsocketApiService['stopModel']>[0], opts),
  )
  handleItems(CSOCKET_CHANNELS.eStopModel, (items, opts) =>
    api.eStopModel(items as Parameters<CsocketApiService['eStopModel']>[0], opts),
  )
  handleItems(CSOCKET_CHANNELS.configureModelParamModel, (items, opts) =>
    api.configureModelParamModel(
      items as Parameters<CsocketApiService['configureModelParamModel']>[0],
      opts,
    ),
  )
  handleItems(CSOCKET_CHANNELS.configureRailBindingModel, (items, opts) =>
    api.configureRailBindingModel(
      items as Parameters<CsocketApiService['configureRailBindingModel']>[0],
      opts,
    ),
  )
  handleItems(CSOCKET_CHANNELS.readModelInfo, (items, opts) =>
    api.readModelInfo(items, opts),
  )

  // PLC
  handleItems(CSOCKET_CHANNELS.simulationSwitchPlc, (items, opts) =>
    api.simulationSwitchPlc(
      items as { deviceId: number; switchFlag: number }[],
      opts,
    ),
  )
  ipcMain.handle(CSOCKET_CHANNELS.allStopPlc, (event, items, opts) => {
    const send = () => api.allStopPlc(items, opts)
    return observeStop ? observeStop(event, items, send) : send()
  })
  handleItems(CSOCKET_CHANNELS.busResetPlc, (items, opts) =>
    api.busResetPlc(items as Parameters<CsocketApiService['busResetPlc']>[0], opts),
  )
  handleOptionalItems(CSOCKET_CHANNELS.resetPlc, (items, opts) =>
    api.resetPlc(items as Parameters<CsocketApiService['resetPlc']>[0], opts),
  )
  handleItems(CSOCKET_CHANNELS.actionStop, (items, opts) =>
    api.actionStop(items as Parameters<CsocketApiService['actionStop']>[0], opts),
  )
  handleItems(CSOCKET_CHANNELS.ruleStartPlc, (items, opts) =>
    api.ruleStartPlc(items as Parameters<CsocketApiService['ruleStartPlc']>[0], opts),
  )
  handleOptionalItems(CSOCKET_CHANNELS.ruleDeletePlc, (items, opts) =>
    api.ruleDeletePlc(items as Parameters<CsocketApiService['ruleDeletePlc']>[0], opts),
  )
  handleItems(CSOCKET_CHANNELS.syncMotorPlc, (items, opts) =>
    api.syncMotorPlc(
      items as Parameters<CsocketApiService['syncMotorPlc']>[0],
      opts,
    ),
  )
  handleItems(CSOCKET_CHANNELS.addMotorPlc, (items, opts) =>
    api.syncMotorPlc(
      items as Parameters<CsocketApiService['syncMotorPlc']>[0],
      opts,
    ),
  )
  handleItems(CSOCKET_CHANNELS.deleteMotorPlc, (items, opts) =>
    api.syncMotorPlc(
      items as Parameters<CsocketApiService['syncMotorPlc']>[0],
      opts,
    ),
  )
  handleItems(CSOCKET_CHANNELS.addModelPlc, (items, opts) =>
    api.addModelPlc(
      items as Parameters<CsocketApiService['addModelPlc']>[0],
      opts,
    ),
  )
  handleItems(CSOCKET_CHANNELS.deleteModelPlc, (items, opts) =>
    api.deleteModelPlc(
      items as Parameters<CsocketApiService['deleteModelPlc']>[0],
      opts,
    ),
  )
  handleItems(CSOCKET_CHANNELS.downloadPlcInfoPlc, (items, opts) =>
    api.downloadPlcInfoPlc(
      items as Parameters<CsocketApiService['downloadPlcInfoPlc']>[0],
      opts,
    ),
  )
  handleOptionalItems(CSOCKET_CHANNELS.clearConfigPlc, (items, opts) =>
    api.clearConfigPlc(items, opts),
  )
  handleItems(CSOCKET_CHANNELS.actionReady, (items, opts) =>
    api.actionReady(items as ActionDataSaveItem[], opts),
  )
  handleItems(CSOCKET_CHANNELS.actionCancelPrepare, (items, opts) =>
    api.actionCancelPrepare(items as Parameters<CsocketApiService['actionCancelPrepare']>[0], opts),
  )
  handleItems(CSOCKET_CHANNELS.actionGo, (items, opts) =>
    api.actionGo(items as Parameters<CsocketApiService['actionGo']>[0], opts),
  )
  handleItems(CSOCKET_CHANNELS.actionSpeedScale, (items, opts) =>
    api.actionSpeedScale(items as Parameters<CsocketApiService['actionSpeedScale']>[0], opts),
  )
  handleItems(CSOCKET_CHANNELS.disconnectMotionConfigPlc, (items, opts) =>
    api.disconnectMotionConfigPlc(items as { motionFlag: number }[], opts),
  )
  handleItems(CSOCKET_CHANNELS.writeSafetyGroupPlc, async (items, opts) => {
    if (!isSafetyGroupWrite(items)) {
      return { success: false, code: 'INVALID_SAFETY_GROUP', message: '安全组编号、启用状态或成员无效' }
    }
    return api.writeSafetyGroupPlc(items, opts)
  })

  // PLC 读取 / 状态查询
  handleOptionalItems(CSOCKET_CHANNELS.projectVerifyPlc, (items, opts) =>
    api.projectVerifyPlc(items, opts),
  )
  handleOptionalItems(CSOCKET_CHANNELS.scanMasterPlc, (items, opts) =>
    api.scanMasterPlc(items, opts),
  )
  handleOptionalItems(CSOCKET_CHANNELS.readSlaveDevicesPlc, (items, opts) =>
    api.readSlaveDevicesPlc(items, opts),
  )
  handleOptionalItems(CSOCKET_CHANNELS.slaveCommErrorPlc, (items, opts) =>
    api.slaveCommErrorPlc(items, opts),
  )
  handleOptionalItems(CSOCKET_CHANNELS.readRuleListPlc, (items, opts) =>
    api.readRuleListPlc(items, opts),
  )
  handleOptionalItems(CSOCKET_CHANNELS.autoListReadPlc, (items, opts) =>
    api.autoListReadPlc(items, opts),
  )

  // 操作日志与报警记录
  ipcMain.handle(CSOCKET_CHANNELS.logExport, exportCurrentProjectLog)
  handleItems(CSOCKET_CHANNELS.logQuery, (items, opts) =>
    api.logQuery(items as LogQueryParams[], opts),
  )
  handleOptionalItems(CSOCKET_CHANNELS.logFilterOptions, (items, opts) =>
    api.logFilterOptions(items, opts),
  )
  handleItems(CSOCKET_CHANNELS.logAlarmReview, (items, opts) =>
    api.logAlarmReview(items as LogAlarmReviewParams[], opts),
  )
  handleItems(CSOCKET_CHANNELS.logWrite, (items, opts) =>
    api.logWrite(items as LogWriteParams[], opts),
  )

  ipcMain.handle(CSOCKET_CHANNELS.getMasterStatusSnapshot, () =>
    api.getMasterStatusSnapshot(),
  )
  ipcMain.handle(CSOCKET_CHANNELS.getModelInfoSnapshot, () => api.getModelInfoSnapshot())
  ipcMain.handle(CSOCKET_CHANNELS.getAxisInfoSnapshot, () => api.getAxisInfoSnapshot())
  ipcMain.handle(CSOCKET_CHANNELS.setDeviceOwners, (_e, owners: unknown) => {
    if (!isDeviceOwners(owners)) throw new TypeError('设备归属应为 [设备 id, 主控 id] 列表')
    api.setDeviceOwners(owners)
  })

  const watched = new WeakSet<Electron.WebContents>()
  ipcMain.handle(CSOCKET_CHANNELS.setAxisDetailSelection, ({ sender }, ids: number[]) => {
    const owner = sender.id
    if (!Array.isArray(ids)) throw new TypeError('电机选择应为数组')
    if (!watched.has(sender)) {
      watched.add(sender)
      const release = () => api.setAxisDetailSelection(owner, [], () => {})
      sender.on('did-navigate', release)
      sender.on('render-process-gone', release)
      sender.once('destroyed', release)
    }
    api.setAxisDetailSelection(owner, ids, frame => {
      if (!sender.isDestroyed()) sender.send(CSOCKET_CHANNELS.axisDetailFrame, frame)
    })
  })

  // 软件授权
  handleOptionalItems(CSOCKET_CHANNELS.authLocalStatus, (items, opts) => api.authLocalStatus(items, opts))
  handleItems(CSOCKET_CHANNELS.authActivate, (items, opts) =>
    api.authActivate(items as LicenseActivateItem[], opts),
  )
  handleOptionalItems(CSOCKET_CHANNELS.authVerify, (items, opts) => api.authVerify(items, opts))
  handleOptionalItems(CSOCKET_CHANNELS.authSkip, () => api.authSkip())
  ipcMain.handle(CSOCKET_CHANNELS.getLicenseSnapshot, () => api.getLicenseSnapshot())
}
