import path from 'node:path'
import { hostname } from 'node:os'
import { app, ipcMain, utilityProcess, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { parsePanelSensitivity, parseSavedPanelSensitivity, toSavedPanelSensitivity } from '../../../shared/panel/sensitivity'
import { PANEL_CHANNELS, type PanelLamp, type PanelStopScope } from '../../../shared/panel/types'
import { inspectPanelFirmwarePackage } from './firmware-package'
import { readPanelSetting, savePanelSetting } from './settings'
import { PanelSupervisor } from './supervisor'
import { PanelStop } from './stop'
import { PanelJog } from './jog'
import type { PanelJogRequest } from '../../../shared/panel/jog'
import { getCurrentProjectName, onCurrentProjectChange } from '../project/service'
import { getCsocketApiService } from '../cSocket'
import { mayMaintainPanelFirmware } from '../auth'
import { parseMasterStatusAck } from '../../../shared/csocket/plc-master-status'
import { axisMotionDownloadBlock, type AxisInfo } from '../../../shared/csocket/axis-info'
import type { CppAckResult } from '../../../shared/csocket/types'

function lampsValid(payload: unknown): payload is PanelLamp[] {
  return Array.isArray(payload) && payload.length <= 256 && payload.every(lamp =>
    lamp && typeof lamp.control === 'string' && lamp.control.length > 0 && lamp.control.length <= 64 &&
    Array.isArray(lamp.rgb) && lamp.rgb.length === 3 &&
    lamp.rgb.every((value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 255))
}

let service: PanelSupervisor | undefined
let stop: PanelStop | undefined
let jog: PanelJog | undefined
let dmxActive = false
let installingSoftware = false
let softwareUpdateGeneration = 0
let trustedStopSender: ((event: IpcMainInvokeEvent) => boolean) | undefined

/** 仅在有效帧流结束时清一次基准，不能用全零帧代替断开。 */
function resetPanelDmx() {
  if (!dmxActive) return
  dmxActive = false
  getCsocketApiService().sendPanelDmx(null)
}

/** 软件安装和按键板维护互斥。启动安装失败时恢复输入，旧运动请求仍需作废。 */
export function beginSoftwareUpdate(): boolean {
  if (installingSoftware || service?.firmwareMotionBlocked) return false
  installingSoftware = true
  softwareUpdateGeneration++
  jog?.reset()
  resetPanelDmx()
  return true
}

export function cancelSoftwareUpdate(): void {
  installingSoftware = false
}

export const panelMotionFence = () => {
  const fence = stop?.fence ?? { blocked: false, generation: 0 }
  return {
    blocked: installingSoftware || fence.blocked || !!service?.firmwareMotionBlocked,
    generation: fence.generation + (service?.firmwareGeneration ?? 0) + softwareUpdateGeneration,
  }
}

export const panelStopGeneration = () => stop?.fence.generation ?? 0
export const interruptPanelJog = (ids?: number[]) => jog?.interrupt(ids)

export function observePanelStop(event: IpcMainInvokeEvent, items: unknown, send: () => Promise<CppAckResult>) {
  return stop && trustedStopSender?.(event) ? stop.fromScreen(items, send) : send()
}

export function registerPanelHandlers(
  getWindow: () => BrowserWindow | null,
  getUrl: () => string,
  workerEnv: () => Record<string, string | undefined>,
) {
  if (service) return service
  const trustedContents = () => {
    const window = getWindow()
    if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return null
    const contents = window.webContents
    try {
      const expected = new URL(getUrl())
      const actual = new URL(contents.getURL())
      if (actual.protocol !== expected.protocol || actual.host !== expected.host) return null
      if (actual.protocol === 'file:' && actual.pathname !== expected.pathname) return null
      return contents
    } catch { return null }
  }
  const trustedSender = (event: IpcMainInvokeEvent | IpcMainEvent) =>
    event.sender === trustedContents() && event.senderFrame === event.sender.mainFrame
  trustedStopSender = trustedSender
  const publish = (channel: string, payload: unknown) => {
    try {
      // 渲染进程被系统终止后窗口仍在，send 会在 Electron 内部持续报错。
      const contents = trustedContents()
      if (contents && !contents.isCrashed()) contents.send(channel, payload)
    } catch {
      // 窗口重载期间继续下发实体总停，新窗口通过 getStatus 领取结果。
    }
  }

  const consoleId = process.env.YZ_PANEL_CONSOLE_ID?.trim() || hostname()
  const entry = path.join(process.env.APP_ROOT, 'dist-electron', 'main', 'hardware-service.js')
  const enabled = process.env.IS_HARDWARE === 'true'
  const userData = enabled ? app.getPath('userData') : undefined
  const motion = new PanelJog(getCsocketApiService, message => publish(PANEL_CHANNELS.jogFault, message))
  jog = motion
  const allowed = () => enabled && manager.status.state === 'online' && manager.status.keyLocked === false &&
    !stopControl.diagnostic && !panelMotionFence().blocked && !!trustedContents() &&
    !!stopControl.scope.project && stopControl.scope.project === getCurrentProjectName()
  const stopControl = new PanelStop(() => {
    motion.reset()
    resetPanelDmx()
    broadcastStatus(manager.status)
  })
  function broadcastStatus(status: typeof manager.status) {
    if (status.state !== 'online' || status.keyLocked !== false) {
      motion.reset()
      resetPanelDmx()
    }
    const { blocked, generation } = stopControl.fence
    publish(PANEL_CHANNELS.status, { ...status, stopBlocked: blocked, stopGeneration: generation })
  }
  stop = stopControl
  const manager: PanelSupervisor = new PanelSupervisor(enabled, consoleId,
    session => utilityProcess.fork(entry, [], {
      serviceName: 'YZ Hardware Panel',
      env: { ...workerEnv(), YZ_PANEL_SESSION: String(session), YZ_PANEL_CONSOLE_ID: consoleId },
    }),
    broadcastStatus,
    input => {
      if (manager.status.state !== 'online' || stopControl.diagnostic) {
        publish(PANEL_CHANNELS.input, { ...input, diagnosticOnly: true })
        return
      }
      if (input.control === 'StopAll' && input.type === 'keydown') motion.reset()
      const request = input.control === 'StopAll' && input.type === 'keydown'
        ? stopControl.request() : undefined
      publish(PANEL_CHANNELS.input, request ? { ...input, stopRequest: request } : input)
    },
    frame => {
      if (allowed()) motion.frame(frame)
      else motion.reset()
      publish(PANEL_CHANNELS.motion, frame)
    },
    packet => {
      if (!allowed()) return resetPanelDmx()
      dmxActive = true
      getCsocketApiService().sendPanelDmx(packet)
    },
  )
  if (enabled) onCurrentProjectChange(info => {
    motion.reset()
    stopControl.changeProject(info)
    publish(PANEL_CHANNELS.stopScope, stopControl.scope)
  })
  ipcMain.handle(PANEL_CHANNELS.jog, (event, request: PanelJogRequest) => {
    if (!enabled || !trustedSender(event)) return false
    if (request?.type !== 'stop' && !allowed()) {
      motion.reset()
      return false
    }
    return motion.request(request, stopControl.fence.generation)
  })
  ipcMain.handle(PANEL_CHANNELS.getStatus, event => {
    if (!trustedSender(event)) throw new Error('仅限控台主窗口')
    const status = manager.status
    const { blocked, generation } = stopControl.fence
    return { ...status, stopBlocked: blocked, stopGeneration: generation, pendingStop: stopControl.pendingStop }
  })
  ipcMain.on(PANEL_CHANNELS.lights, (event, session: number, lamps: unknown) => {
    if (trustedSender(event) && lampsValid(lamps)) manager.setLights(session, lamps)
  })
  ipcMain.handle(PANEL_CHANNELS.getStopScope, event => {
    if (!trustedSender(event)) throw new Error('仅限控台主窗口')
    return stopControl.scope
  })
  ipcMain.on(PANEL_CHANNELS.stopTargets, (event, scope: PanelStopScope, plcIds: unknown) => {
    if (enabled && trustedSender(event)) stopControl.setTargets(scope, plcIds)
  })
  ipcMain.handle(PANEL_CHANNELS.stopResult, (event, id: string) =>
    trustedSender(event) && typeof id === 'string' ? stopControl.result(id) : false)
  ipcMain.on(PANEL_CHANNELS.diagnostic, (event, active: unknown) => {
    const accepted = trustedSender(event) && typeof active === 'boolean'
    if (accepted) {
      motion.reset()
      if (active) resetPanelDmx()
      stopControl.diagnostic = active as boolean
      manager.setDiagnostic(active as boolean)
    }
    event.returnValue = accepted
  })
  const maintenanceBlock = (): string | undefined => {
    if (installingSoftware) return '正在安装软件更新'
    if (stopControl.fence.blocked) return '正在总停止'
    const project = getCurrentProjectName()
    const ids = project ? stopControl.knownTargets : []
    if (!ids || (project && stopControl.scope.project !== project)) return '等待当前工程的主控清单'
    const api = getCsocketApiService()
    const masters = parseMasterStatusAck(api.getMasterStatusSnapshot()) ?? []
    const active = masters.some(plc => plc.masterStatus >= 0 && plc.masterStatus !== 2)
    const missing = ids.length > 0 && (api.getStatus().state !== 'connected' ||
      ids.some(id => !masters.some(plc => plc.deviceId === id && plc.masterStatus === 2)))
    if (active || missing) return '请先暂停工程所有主控并停止运行任务'
    const axes = api.getAxisInfoSnapshot().data
    if (Array.isArray(axes) && axisMotionDownloadBlock(axes as AxisInfo[])) return '等待运动轴停止'
  }
  ipcMain.handle(PANEL_CHANNELS.getDiagnostics, async event => {
    if (!trustedSender(event) || !stopControl.diagnostic) return null
    const firmwarePackage = await inspectPanelFirmwarePackage()
    if (!trustedSender(event) || !stopControl.diagnostic) return null
    const snapshot = manager.diagnostics(maintenanceBlock())
    return { ...snapshot, firmwarePackage, canUpgrade: snapshot.canUpgrade && firmwarePackage.state !== 'missing' }
  })
  function registerSetting<T extends object>(config: {
    file: string
    get: string
    set: string
    parse: (value: unknown) => T | null
    // 本机文件与 IPC 格式不同时，分别给出读、写方式。
    load?: (value: unknown) => T | null
    store?: (value: T) => object
    current: () => T
    apply: (value: T) => void
  }) {
    const file = userData && path.join(userData, config.file)
    const saved = file && readPanelSetting(file, config.load ?? config.parse)
    if (saved) config.apply(saved)
    ipcMain.handle(config.get, event => {
      if (!enabled || !trustedSender(event)) throw new Error('仅限硬件控台主窗口')
      return config.current()
    })
    ipcMain.handle(config.set, (event, value: unknown) => {
      if (!file || !trustedSender(event) || !stopControl.diagnostic) return false
      const next = config.parse(value)
      if (!next || !savePanelSetting(file, config.store?.(next) ?? next)) return false
      config.apply(next)
      return true
    })
  }
  registerSetting({
    file: 'panel-sensitivity.json', get: PANEL_CHANNELS.getSensitivity, set: PANEL_CHANNELS.setSensitivity,
    parse: parsePanelSensitivity, load: parseSavedPanelSensitivity, store: toSavedPanelSensitivity,
    current: () => manager.sensitivity, apply: value => manager.setSensitivity(value),
  })
  ipcMain.handle(PANEL_CHANNELS.firmwareUpgrade, async (event, session: unknown) => {
    if (!trustedSender(event) || typeof session !== 'number' || !stopControl.diagnostic) return false
    const scope = stopControl.scope
    const diagnostic = manager.diagnosticGeneration
    if (!(await mayMaintainPanelFirmware())) return false
    if ((await inspectPanelFirmwarePackage()).state === 'missing') return false
    if (!trustedSender(event) || scope !== stopControl.scope || diagnostic !== manager.diagnosticGeneration ||
        !stopControl.diagnostic || maintenanceBlock()) return false
    return manager.startFirmwareUpgrade(session)
  })
  service = manager
  manager.start()
  return manager
}

/** 主窗口刷新或渲染进程退出后灯光先清空，下一次加载后按新上下文重建。 */
export function resetPanelRenderer(): void {
  jog?.reset()
  resetPanelDmx()
  stop?.resetRenderer()
  service?.setDiagnostic(false)
  if (service) service.setLights(service.status.session, [])
}

let waitingForPanelExit = false

/** Electron 不会等待异步监听器。先拦住 will-quit，硬件服务退场或超时后再继续。 */
export function shutdownPanel(event: Pick<Electron.Event, 'preventDefault'>): void {
  if (waitingForPanelExit) {
    event.preventDefault()
    return
  }
  jog?.reset()
  const stopped = service?.stop()
  if (!stopped) return
  event.preventDefault()
  waitingForPanelExit = true
  // IPC 已断开时 stop 可能立即完成，等当前退出事件处理完再发起下一次退出。
  void stopped.then(() => setImmediate(() => {
    waitingForPanelExit = false
    app.quit()
  }))
}
