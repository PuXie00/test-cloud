import type { PanelInput, PanelLamp, PanelMainMessage, PanelStatus, PanelWorkerMessage } from '../../../shared/panel/types'

interface PanelChild {
  on(event: 'message', listener: (message: PanelWorkerMessage) => void): unknown
  on(event: 'exit', listener: (code: number) => void): unknown
  postMessage(message: PanelMainMessage): void
  kill(): unknown
}

const HEARTBEAT_TIMEOUT_MS = 3_500

/** 每次获取板卡的新快照前，释放上一会话的按键，避免连续操作卡在按下态。 */
export class PanelSupervisor {
  private current: PanelStatus
  private child: PanelChild | null = null
  private retry?: ReturnType<typeof setTimeout>
  private watchdog?: ReturnType<typeof setTimeout>
  private lastHeartbeat = 0
  private stopped = false
  private delay = 500
  private startedAt = 0
  private pressed = new Map<string, PanelInput>()

  constructor(
    enabled: boolean,
    consoleId: string,
    private readonly fork: (session: number) => PanelChild,
    private readonly onStatus: (status: PanelStatus) => void,
    private readonly onInput: (input: PanelInput) => void,
  ) {
    this.current = { state: enabled ? 'offline' : 'disabled', consoleId, session: 0 }
  }

  get status(): PanelStatus {
    this.checkHeartbeat()
    return this.current
  }

  start(): void {
    if (this.current.state === 'disabled' || this.stopped || this.child || this.retry) return
    this.startedAt = Date.now()
    const session = Math.max(this.current.session + 1, this.startedAt)
    this.update({ state: 'offline', consoleId: this.current.consoleId, session })
    try {
      const child = this.fork(session)
      this.child = child
      child.on('message', message => {
        if (child !== this.child || this.stopped) return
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
      this.child = null
      this.retryLater()
    }
  }

  private update(status: PanelStatus): void {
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

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    clearTimeout(this.retry)
    this.retry = undefined
    const child = this.child
    this.child = null
    if (child) {
      try {
        child.postMessage({ type: 'shutdown' })
        const fallback = setTimeout(() => child.kill(), 500)
        fallback.unref()
        child.on('exit', () => clearTimeout(fallback))
      } catch {
        child.kill()
      }
    }
    const { consoleId, session } = this.current
    if (this.current.state !== 'disabled') this.update({ consoleId, session, state: 'offline' })
  }
}
