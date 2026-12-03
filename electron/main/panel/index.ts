import path from 'node:path'
import { hostname } from 'node:os'
import { ipcMain, utilityProcess, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { PANEL_CHANNELS, type PanelLamp, type PanelStopScope } from '../../../shared/panel/types'
import { PanelSupervisor } from './supervisor'
import { PanelStop } from './stop'
import { onCurrentProjectChange } from '../project/service'
import type { CppAckResult } from '../../../shared/csocket/types'

function lampsValid(payload: unknown): payload is PanelLamp[] {
  return Array.isArray(payload) && payload.length <= 256 && payload.every(lamp =>
    lamp && typeof lamp.control === 'string' && lamp.control.length > 0 && lamp.control.length <= 64 &&
    Array.isArray(lamp.rgb) && lamp.rgb.length === 3 &&
    lamp.rgb.every((value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 255))
}

let service: PanelSupervisor | undefined
let stop: PanelStop | undefined
let trustedStopSender: ((event: IpcMainInvokeEvent) => boolean) | undefined

export const panelMotionFence = () => stop?.fence ?? { blocked: false, generation: 0 }

export function observePanelFallbackStop(event: IpcMainInvokeEvent, items: unknown, send: () => Promise<CppAckResult>) {
  return stop && trustedStopSender?.(event) ? stop.observeFallback(items, send) : send()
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

  const consoleId = process.env.YZ_PANEL_CONSOLE_ID?.trim() || hostname()
  const entry = path.join(process.env.APP_ROOT, 'dist-electron', 'main', 'hardware-service.js')
  const enabled = process.env.IS_HARDWARE === 'true'
  const stopControl = new PanelStop(() => {
    broadcastStatus(manager.status)
  })
  function broadcastStatus(status: typeof manager.status) {
    const { blocked, generation } = stopControl.fence
    trustedContents()?.send(PANEL_CHANNELS.status, { ...status, stopBlocked: blocked, stopGeneration: generation })
  }
  stop = stopControl
  if (enabled) onCurrentProjectChange(info => {
    stopControl.changeProject(info)
    trustedContents()?.send(PANEL_CHANNELS.stopScope, stopControl.scope)
  })
  const manager: PanelSupervisor = new PanelSupervisor(enabled, consoleId,
    session => utilityProcess.fork(entry, [], {
      serviceName: 'YZ Hardware Panel',
      env: { ...workerEnv(), YZ_PANEL_SESSION: String(session), YZ_PANEL_CONSOLE_ID: consoleId },
    }),
    broadcastStatus,
    input => {
      if (manager.status.state !== 'online' || stopControl.diagnostic) {
        trustedContents()?.send(PANEL_CHANNELS.input, { ...input, diagnosticOnly: true })
        return
      }
      const request = input.control === 'StopAll' && input.type === 'keydown'
        ? stopControl.request() : undefined
      trustedContents()?.send(PANEL_CHANNELS.input, request ? { ...input, stopRequest: request } : input)
    },
  )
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
    if (accepted) stopControl.diagnostic = active as boolean
    event.returnValue = accepted
  })
  service = manager
  manager.start()
  return manager
}

/** 主窗口刷新或渲染进程退出后灯光先清空，下一次加载后按新上下文重建。 */
export function resetPanelRenderer(): void {
  stop?.resetRenderer()
  if (service) service.setLights(service.status.session, [])
}

export function shutdownPanel(): void { service?.stop() }
