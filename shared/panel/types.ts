import type { PanelSensitivity } from './sensitivity'
import type { PanelJogRequest } from './jog'
import type { PanelMotionFrame } from './motion'

export interface PanelStatus {
  state: 'disabled' | 'offline' | 'authenticating' | 'unverified' | 'online'
  consoleId: string
  session: number
  detail?: string
  /** 在线会话的物理键盘锁电平。首次同步前视为锁定。 */
  keyLocked?: boolean
  /** 当前工程的总停指令正在下发，调用结束后自动恢复。 */
  stopBlocked?: boolean
  /** 总停或工程切换后，较早的运动请求作废。 */
  stopGeneration?: number
  /** 窗口重新装载时恢复消费最近一次实体总停。 */
  pendingStop?: { id: string; project: string }
}

export interface PanelInput {
  type: 'keydown' | 'keyup' | 'faderchange' | 'encoderturn' | 'joystickchange'
  control: string
  value: number
  consoleId: string
  session: number
  /** 在线后键盘锁实际变化的收包时间（会话内单调毫秒）。首帧同步不携带。 */
  lockChangedAtMs?: number
  stopRequest?: { id: string; project: string }
  /** 输入到达主进程当时处于诊断或未认证状态，仅用于观察。 */
  diagnosticOnly?: boolean
}

export interface PanelLamp {
  control: string
  rgb: [number, number, number]
}

export interface PanelWireSnapshot {
  input?: {
    hardware: number; major: number; minor: number; cached: boolean; pressed: string[]
    faders: number[]; fader27: number; fader28: number; encoders: number[]; joystick: number[]
    /** 已验证报文的 P/R/Y 原始幅度，按输入到达时间计算，独立于诊断刷新周期。 */
    motionValues?: PanelMotionFrame['values']
  }
  dmx?: { sequence: number; receivedAt: number; startCode: number; channels: number[] }
}

/** 中间层只接受这一路径的升级包，主进程与中间层在同一台工控机上。 */
export const PANEL_FIRMWARE_FILE = '/opt/keyupdate.bin'

/** 升级包就位情况。无法读取时不拦截升级，由中间层应答为准。 */
export type PanelFirmwarePackage = { state: 'found'; modifiedAt: number } | { state: 'missing' | 'unknown' }

export interface PanelDiagnosticsSnapshot extends PanelWireSnapshot {
  consoleId: string
  session: number
  version?: { major: number; minor: number }
  upgrade: { state: 'idle' | 'pending' | 'success' | 'error' | 'timeout' | 'interrupted'; code?: number }
  canUpgrade: boolean
  upgradeBlock?: string
  firmwarePackage?: PanelFirmwarePackage
}

export interface PanelApi {
  getStatus(): Promise<PanelStatus>
  onStatus(listener: (status: PanelStatus) => void): () => void
  onInput(listener: (input: PanelInput) => void): () => void
  onMotion?(listener: (frame: PanelMotionFrame) => void): () => void
  jog?(request: PanelJogRequest): Promise<boolean>
  onJogFault?(listener: (message: string) => void): () => void
  /** 完整灯光快照，省略的灯应熄灭。 */
  setLights(lamps: PanelLamp[]): void
  setStopTargets(project: string, plcIds: number[]): void
  getStopResult(id: string): Promise<boolean>
  setDiagnostic(active: boolean): void
  getSensitivity?(): Promise<PanelSensitivity>
  setSensitivity?(value: PanelSensitivity): Promise<boolean>
  getDiagnostics(): Promise<PanelDiagnosticsSnapshot | null>
  startFirmwareUpgrade(session: number): Promise<boolean>
}

export interface PanelStopScope { project: string; generation: number }

export type PanelMainMessage = { type: 'lights'; lamps: PanelLamp[] } | { type: 'shutdown' }
  | { type: 'sensitivity'; value: PanelSensitivity }
  | { type: 'diagnostic'; active: boolean } | { type: 'firmware-upgrade' }
export type PanelWorkerMessage =
  | { type: 'status'; status: PanelStatus }
  | { type: 'input'; input: PanelInput }
  | { type: 'motion'; frame: PanelMotionFrame }
  | { type: 'dmx'; session: number; consoleId: string; seq: number; packet: Uint8Array }
  | { type: 'heartbeat'; session: number; consoleId: string }
  | { type: 'diagnostics'; snapshot: PanelWireSnapshot }
  | { type: 'firmware-result'; code: number }
  | { type: 'firmware-version'; major: number; minor: number }

export const PANEL_CHANNELS = {
  getStatus: 'panel:get-status',
  status: 'panel:status',
  input: 'panel:input',
  motion: 'panel:motion',
  jog: 'panel:jog',
  jogFault: 'panel:jog-fault',
  lights: 'panel:lights',
  stopScope: 'panel:stop-scope',
  getStopScope: 'panel:get-stop-scope',
  stopTargets: 'panel:stop-targets',
  stopResult: 'panel:stop-result',
  diagnostic: 'panel:diagnostic',
  getSensitivity: 'panel:get-sensitivity',
  setSensitivity: 'panel:set-sensitivity',
  getDiagnostics: 'panel:get-diagnostics',
  firmwareUpgrade: 'panel:firmware-upgrade',
} as const
