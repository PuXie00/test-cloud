import { ipcRenderer, type IpcRendererEvent } from 'electron'
import type { PanelJogRequest } from '../../shared/panel/jog'
import type { PanelMotionFrame } from '../../shared/panel/motion'
import { PANEL_CHANNELS, type PanelApi, type PanelInput, type PanelStatus, type PanelStopScope } from '../../shared/panel/types'

// Each preload instance records the stop most recently observed by its own window.
let stopGeneration = 0
export const getObservedStopGeneration = () => stopGeneration

export function createPanelApi(): PanelApi {
  let latest: PanelStatus | null = null
  let scope: PanelStopScope | undefined
  let pending: { project: string; plcIds: number[] } | undefined
  const applyScope = (next: PanelStopScope) => {
    scope = next
    if (pending?.project === next.project) ipcRenderer.send(PANEL_CHANNELS.stopTargets, next, pending.plcIds)
    pending = undefined
  }
  ipcRenderer.on(PANEL_CHANNELS.stopScope, (_event: IpcRendererEvent, next: PanelStopScope) => applyScope(next))
  const subscribers = new Set<(status: PanelStatus) => void>()
  ipcRenderer.on(PANEL_CHANNELS.status, (_event: IpcRendererEvent, status: PanelStatus) => {
    latest = status
    stopGeneration = status.stopGeneration ?? 0
    for (const listener of subscribers) listener(status)
  })
  return {
    async getStatus() {
      const before = latest
      const status = await ipcRenderer.invoke(PANEL_CHANNELS.getStatus) as PanelStatus
      if (!latest || latest === before) {
        latest = status
        stopGeneration = status.stopGeneration ?? 0
      } else if (status.pendingStop && latest.stopGeneration === status.stopGeneration &&
          latest.session === status.session && latest.consoleId === status.consoleId) {
        latest = { ...latest, pendingStop: status.pendingStop }
      }
      return latest
    },
    onStatus(listener) {
      subscribers.add(listener)
      return () => { subscribers.delete(listener) }
    },
    onInput(listener) {
      const dispatch = (_event: IpcRendererEvent, input: PanelInput) => listener(input)
      ipcRenderer.on(PANEL_CHANNELS.input, dispatch)
      return () => { ipcRenderer.removeListener(PANEL_CHANNELS.input, dispatch) }
    },
    onMotion(listener) {
      const dispatch = (_event: IpcRendererEvent, frame: PanelMotionFrame) => listener(frame)
      ipcRenderer.on(PANEL_CHANNELS.motion, dispatch)
      return () => { ipcRenderer.removeListener(PANEL_CHANNELS.motion, dispatch) }
    },
    jog: (request: PanelJogRequest) => ipcRenderer.invoke(PANEL_CHANNELS.jog, request),
    onJogFault(listener) {
      const dispatch = (_event: IpcRendererEvent, message: string) => listener(message)
      ipcRenderer.on(PANEL_CHANNELS.jogFault, dispatch)
      return () => { ipcRenderer.removeListener(PANEL_CHANNELS.jogFault, dispatch) }
    },
    setLights(lamps) {
      if (latest?.state === 'online') ipcRenderer.send(PANEL_CHANNELS.lights, latest.session, lamps)
    },
    setStopTargets(project, plcIds) {
      pending = undefined
      if (!project || latest?.state === 'disabled') return
      if (scope?.project === project) {
        ipcRenderer.send(PANEL_CHANNELS.stopTargets, scope, plcIds)
        return
      }
      // 当前工程可能已在本窗口创建之前打开。取得代次后只发送最后一次更新。
      const requested = { project, plcIds }
      pending = requested
      void ipcRenderer.invoke(PANEL_CHANNELS.getStopScope).then((current: PanelStopScope) => {
        if (pending === requested) applyScope(current)
      }).catch(() => { /* 窗口正在退出时由主进程保留最后一份清单。 */ })
    },
    getStopResult: id => ipcRenderer.invoke(PANEL_CHANNELS.stopResult, id),
    // 进入诊断的按钮呈现之前，确认主进程已停止该窗口的业务分派。
    setDiagnostic: active => { ipcRenderer.sendSync(PANEL_CHANNELS.diagnostic, active) },
    getSensitivity: () => ipcRenderer.invoke(PANEL_CHANNELS.getSensitivity),
    setSensitivity: value => ipcRenderer.invoke(PANEL_CHANNELS.setSensitivity, value),
    getDiagnostics: () => ipcRenderer.invoke(PANEL_CHANNELS.getDiagnostics),
    startFirmwareUpgrade: session => ipcRenderer.invoke(PANEL_CHANNELS.firmwareUpgrade, session),
  }
}
