import type { PanelMotionFrame } from '../../../shared/panel/motion'
import { DEFAULT_PANEL_SENSITIVITY, type PanelSensitivity } from '../../../shared/panel/sensitivity'
import type { PanelDiagnosticsSnapshot, PanelInput, PanelLamp, PanelMainMessage, PanelStatus, PanelWireSnapshot, PanelWorkerMessage } from '../../../shared/panel/types'

interface PanelChild {
  on(event: 'message', listener: (message: PanelWorkerMessage) => void): unknown
  on(event: 'exit', listener: (code: number) => void): unknown
  postMessage(message: PanelMainMessage): void
  kill(): unknown
}

const HEARTBEAT_TIMEOUT_MS = 3_500
const UPGRADE_TIMEOUT_MS = 300_000

/** 每次获取板卡的新快照前，释放上一会话的按键，避免连续操作卡在按下态。 */
export class PanelSupervisor {
  private current: PanelStatus
  private child: PanelChild | null = null
  private retry?: ReturnType<typeof setTimeout>
  private watchdog?: ReturnType<typeof setTimeout>
  private lastHeartbeat = 0
  private lastMotionSeq = 0
  private lastDmxSeq = 0
  private stopped = false
  private delay = 500
  private startedAt = 0
  private pressed = new Map<string, PanelInput>()
  private diagnostic = false
  private savedSensitivity?: PanelSensitivity
  private wire: PanelWireSnapshot = {}
  private version?: PanelDiagnosticsSnapshot['version']
  private versionSession?: number
  private upgrade: PanelDiagnosticsSnapshot['upgrade'] = { state: 'idle' }
  private upgradeTimer?: ReturnType<typeof setTimeout>
  private retryUpgradeAfter = 0
  private maintaining = false
  firmwareGeneration = 0
  diagnosticGeneration = 0

  constructor(
    enabled: boolean,
    consoleId: string,
    private readonly fork: (session: number) => PanelChild,
    private readonly onStatus: (status: PanelStatus) => void,
    private readonly onInput: (input: PanelInput) => void,
    private readonly onMotion?: (frame: PanelMotionFrame) => void,
    private readonly onDmx?: (packet: Uint8Array) => void,
  ) {
    this.current = { state: enabled ? 'offline' : 'disabled', consoleId, session: 0 }
  }

  get status(): PanelStatus {
    this.expireFirmware()
    this.checkHeartbeat()
    return this.current
  }

  get firmwareMotionBlocked(): boolean { return this.maintaining }

  start(): void {
    if (this.current.state === 'disabled' || this.stopped || this.child || this.retry) return
    this.startedAt = Date.now()
    const session = Math.max(this.current.session + 1, this.startedAt)
    this.update({ state: 'offline', consoleId: this.current.consoleId, session })
    try {
      const child = this.fork(session)
      this.child = child
      this.wire = {}
      if (this.savedSensitivity) child.postMessage({ type: 'sensitivity', value: this.savedSensitivity })
      if (this.diagnostic) child.postMessage({ type: 'diagnostic', active: true })
      child.on('message', message => {
        if (child !== this.child || this.stopped) return
        if (this.expireFirmware()) return
        if (message?.type === 'diagnostics') {
          if (this.diagnostic) {
            this.wire = message.snapshot
            if (this.versionSession !== session && this.wire.input && !this.wire.input.cached) this.version = undefined
          }
          return
        }
        if (message?.type === 'firmware-version') {
          this.version = { major: message.major, minor: message.minor }
          this.versionSession = session
          return
        }
        if (message?.type === 'firmware-result') {
          if (this.maintaining && this.upgrade.state === 'pending') {
            this.upgrade = { state: message.code === 0 ? 'success' : 'error', code: message.code }
            this.retryUpgradeAfter = 0
          }
          return
        }
        if (this.maintaining) return
        if (!this.checkHeartbeat()) return
        if (message?.type === 'heartbeat') {
          if (this.current.state === 'online' && message.session === this.current.session &&
              message.consoleId === this.current.consoleId) this.renewHeartbeat()
        } else if (message?.type === 'status') {
          const next = message.status
          if (next.consoleId !== this.current.consoleId || next.session < this.current.session ||
              !Number.isSafeInteger(next.session) || next.state === 'disabled') return
          if (next.state === 'online') {
            const same = this.current.state === 'online' && next.session === this.current.session
            if (!same) this.renewHeartbeat()
            this.update({ ...next, keyLocked: same ? this.current.keyLocked ?? true : true })
          } else {
            this.update(next)
          }
        } else if (message?.type === 'dmx') {
          if (this.current.state !== 'online' || message.session !== this.current.session ||
              message.consoleId !== this.current.consoleId || !(message.packet instanceof Uint8Array) ||
              message.packet.length !== 513 || !Number.isSafeInteger(message.seq) || message.seq <= this.lastDmxSeq) return
          this.lastDmxSeq = message.seq
          if (!this.diagnostic && this.current.keyLocked === false) this.onDmx?.(message.packet)
        } else if (message?.type === 'motion') {
          const { frame } = message
          if (this.current.state !== 'online' || frame?.session !== this.current.session ||
              frame.consoleId !== this.current.consoleId || !Number.isSafeInteger(frame.seq) || frame.seq <= this.lastMotionSeq) return
          this.lastMotionSeq = frame.seq
          if (!this.diagnostic) this.onMotion?.(frame)
        } else if (message?.type === 'input') {
          const input = message.input
          if (this.current.state !== 'online' && this.current.state !== 'unverified') return
          if (input.session !== this.current.session || input.consoleId !== this.current.consoleId) return
          if (input.control === 'KeyboardLock') {
            const keyLocked = input.value !== 0
            if (this.current.state === 'online' && this.current.keyLocked !== keyLocked) {
              this.update({ ...this.current, keyLocked })
            }
          } else if (input.type === 'keydown') {
            if (this.pressed.has(input.control)) return
            this.pressed.set(input.control, input)
          } else if (input.type === 'keyup') {
            this.pressed.delete(input.control)
          }
          this.onInput(input)
        }
      })
      child.on('exit', () => {
        if (child !== this.child) return
        this.child = null
        this.retryLater()
      })
    } catch {
      if (this.child) this.dropChild()
      else this.retryLater()
    }
  }

  private update(status: PanelStatus): void {
    if (this.current.session !== status.session) {
      this.lastMotionSeq = 0
      this.lastDmxSeq = 0
    }
    if (status.state !== 'online') clearTimeout(this.watchdog)
    if (this.current.session !== status.session || this.current.state !== status.state) {
      for (const input of this.pressed.values()) this.onInput({ ...input, type: 'keyup', value: 0 })
      this.pressed.clear()
    }
    this.current = status
    this.onStatus(status)
  }

  private renewHeartbeat(): void {
    clearTimeout(this.watchdog)
    this.lastHeartbeat = Date.now()
    this.watchdog = setTimeout(() => this.dropChild('按键板服务心跳超时，正在重连'), HEARTBEAT_TIMEOUT_MS)
    this.watchdog.unref()
  }

  /** 主机休眠/主事件循环暂停后，IPC 可能先于到期的定时器执行。 */
  private checkHeartbeat(): boolean {
    if (this.current.state !== 'online' || !this.child) return true
    const age = Date.now() - this.lastHeartbeat
    if (age >= 0 && age < HEARTBEAT_TIMEOUT_MS) return true
    this.dropChild('按键板服务心跳超时，正在重连')
    return false
  }

  private dropChild(detail?: string): void {
    const child = this.child
    if (!child) return
    this.child = null
    child.kill()
    this.retryLater(detail)
  }

  private retryLater(detail = '按键板服务已断开，正在重连'): void {
    clearTimeout(this.upgradeTimer)
    if (!this.maintaining || this.upgrade.state !== 'success') this.version = undefined
    if (this.upgrade.state === 'pending') this.upgrade = { state: 'interrupted' }
    this.maintaining = false
    this.wire = {}
    const { consoleId, session } = this.current
    this.update({ consoleId, session, state: 'offline', detail })
    if (this.stopped) return
    if (Date.now() - this.startedAt >= 30_000) this.delay = 500
    this.retry = setTimeout(() => {
      this.retry = undefined
      this.start()
    }, this.delay)
    this.delay = Math.min(10_000, this.delay * 2)
  }

  setLights(session: number, lamps: PanelLamp[]): void {
    if (session !== this.current.session || this.status.state !== 'online' || !this.child) return
    const child = this.child
    try {
      child.postMessage({ type: 'lights', lamps })
    } catch {
      this.dropChild()
    }
  }

  get sensitivity(): PanelSensitivity { return this.savedSensitivity ?? DEFAULT_PANEL_SENSITIVITY }

  setSensitivity(value: PanelSensitivity): void {
    this.savedSensitivity = value
    try { this.child?.postMessage({ type: 'sensitivity', value }) }
    catch { this.dropChild() }
  }

  setDiagnostic(active: boolean): void {
    if (this.diagnostic === active) return
    this.diagnosticGeneration++
    this.diagnostic = active
    if (!active) this.wire = {}
    try { this.child?.postMessage({ type: 'diagnostic', active }) }
    catch { this.dropChild() }
  }

  private firmwareBlock(): string | undefined {
    this.expireFirmware()
    if (this.maintaining || this.upgrade.state === 'pending') return '正在维护按键板'
    if (this.retryUpgradeAfter > Date.now()) return '上次升级应答未确认，等待板卡恢复'
    if (this.status.state !== 'online') return '按键板尚未在线'
    if (!this.diagnostic) return '请先打开面板诊断'
  }

  private expireFirmware(): boolean {
    if (this.upgrade.state !== 'pending' || Date.now() < this.retryUpgradeAfter) return false
    this.upgrade = { state: 'timeout' }
    this.dropChild('升级应答超时，重新校验按键板')
    return true
  }

  diagnostics(siteBlock?: string): PanelDiagnosticsSnapshot {
    const upgradeBlock = this.firmwareBlock() || siteBlock
    return { ...this.wire, session: this.current.session, consoleId: this.current.consoleId,
      version: this.version, upgrade: this.upgrade, canUpgrade: !upgradeBlock, upgradeBlock }
  }

  startFirmwareUpgrade(session: number): boolean {
    if (session !== this.current.session || this.firmwareBlock() || !this.child) return false
    this.maintaining = true
    this.firmwareGeneration++
    this.version = undefined
    this.upgrade = { state: 'pending' }
    this.retryUpgradeAfter = Date.now() + UPGRADE_TIMEOUT_MS
    // MCU 在重写和重枚举时会停止上报，业务准入随离线状态立即收紧。
    this.update({ state: 'offline', consoleId: this.current.consoleId, session, detail: '按键板固件维护中' })
    this.upgradeTimer = setTimeout(() => {
      if (!this.expireFirmware()) this.dropChild('固件维护结束，重新校验按键板')
    }, UPGRADE_TIMEOUT_MS)
    this.upgradeTimer.unref()
    try {
      this.child.postMessage({ type: 'firmware-upgrade' })
      return true
    } catch {
      this.dropChild()
      return false
    }
  }

  /** 退出时由硬件进程发最后一帧全黑，等它关闭 UDP 后再让主进程退出。 */
  stop(): Promise<void> | undefined {
    if (this.stopped) return
    this.stopped = true
    clearTimeout(this.upgradeTimer)
    clearTimeout(this.retry)
    this.retry = undefined
    const child = this.child
    this.child = null
    const { consoleId, session } = this.current
    if (this.current.state !== 'disabled') this.update({ consoleId, session, state: 'offline' })
    if (!child) return
    return new Promise<void>(resolve => {
      const finish = () => {
        clearTimeout(fallback)
        resolve()
      }
      const forceStop = () => {
        try { child.kill() } catch { /* 子进程可能已退出 */ }
        finish()
      }
      const fallback = setTimeout(forceStop, 500)
      child.on('exit', finish)
      try { child.postMessage({ type: 'shutdown' }) }
      catch { forceStop() }
    })
  }
}
