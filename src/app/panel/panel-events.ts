import type { PanelApi, PanelInput, PanelLamp, PanelStatus } from '@shared/panel/types'
import { PANEL_LAMP_CONTROLS, PANEL_LAMP_INDICES } from '@shared/panel/mapping'
import { panelLampColor } from './panel-lights'

type Details = Record<PanelInput['type'], PanelInput> & {
  connectionchange: PanelStatus
  contextchange: { keyLocked: boolean; diagnostic: boolean }
  diagnosticinput: PanelInput
  selectchange: boolean
}
type Listener<K extends keyof Details> = (event: CustomEvent<Details[K]>) => void
const disabled: PanelStatus = { state: 'disabled', consoleId: '', session: 0 }
const backlights = new Map(PANEL_LAMP_CONTROLS.map(control => [control, { control, rgb: panelLampColor('unavailable') }]))

export class PanelEvents {
  private readonly target = new EventTarget()
  private status = disabled
  private statusConfirmed = false
  private api?: PanelApi
  private readonly held = new Map<string, PanelInput>()
  private readonly lamps = new Map<string, PanelLamp>()
  private diagnostic = false
  private keyLocked = false
  private logoutPending = false
  private selectInputFocused = false
  private readonly testLamps = new Map<number, PanelLamp>()
  private pendingLights = false

  constructor(private readonly getApi: () => PanelApi | undefined) {}

  connect() {
    if (this.api) return
    const api = this.getApi()
    if (!api) return
    this.api = api
    this.status = { state: 'offline', consoleId: '', session: 0, detail: '正在读取面板状态' }
    let pushed = false
    api.onStatus(status => {
      pushed = true
      this.updateStatus(status)
    })
    api.onInput(input => this.receive(input))
    void api.getStatus().then(status => {
      if (!pushed) this.updateStatus(status)
    }).catch(() => { /* 主进程重启后的状态推送会恢复连接。 */ })
  }

  addEventListener<K extends keyof Details>(type: K, listener: Listener<K>) {
    this.target.addEventListener(type, listener as EventListener)
  }

  removeEventListener<K extends keyof Details>(type: K, listener: Listener<K>) {
    this.target.removeEventListener(type, listener as EventListener)
  }

  readonly getStatus = () => this.status
  /** UI 入口等主进程确认 IS_HARDWARE；启动时的临时离线状态仅供业务保护。 */
  readonly hasConfiguredHardware = () => this.statusConfirmed && this.isHardwareEnabled()
  readonly subscribeStatus = (notify: () => void) => {
    this.addEventListener('connectionchange', notify)
    return () => this.removeEventListener('connectionchange', notify)
  }
  readonly isSelectHeld = () => this.held.has('Select')
  readonly subscribeSelectHeld = (notify: () => void) => {
    this.addEventListener('selectchange', notify)
    return () => this.removeEventListener('selectchange', notify)
  }
  setSelectInputFocused(focused: boolean) {
    this.selectInputFocused = focused
    const held = this.held.get('Select')
    if (!focused && held) this.releaseKey({ ...held, type: 'keyup', value: 0 })
  }
  isHardwareEnabled() { return this.status.state !== 'disabled' }
  isKeyLocked() { return this.keyLocked || this.logoutPending }
  isDiagnostic() { return this.diagnostic }

  /** 回扭已解锁，退出登录的 IPC 返回前仍拦住同帧普通按键，保留总停和松键。 */
  async runLockLogout(logout: () => Promise<void>) {
    if (this.logoutPending) return
    this.setLogoutPending(true)
    try {
      await logout()
    } finally {
      this.setLogoutPending(false)
    }
  }

  private setLogoutPending(pending: boolean) {
    this.logoutPending = pending
    this.emitContextChange()
  }

  private emitContextChange() {
    this.emit('contextchange', { keyLocked: this.isKeyLocked(), diagnostic: this.diagnostic })
  }

  private emit<K extends keyof Details>(type: K, detail: Details[K]) {
    this.target.dispatchEvent(new CustomEvent(type, { detail }))
  }

  private releaseHeld() {
    for (const input of this.held.values()) {
      this.releaseKey({ ...input, type: 'keyup', value: 0 })
    }
  }

  private releaseKey(input: PanelInput) {
    const wasHeld = this.held.delete(input.control)
    if (wasHeld && input.control === 'Select') this.emit('selectchange', false)
    if (wasHeld || input.control === 'KeyboardLock') this.emit('keyup', input)
  }

  private updateStatus(next: PanelStatus) {
    const reset = next.state !== this.status.state || next.session !== this.status.session ||
      next.consoleId !== this.status.consoleId
    this.status = next
    this.statusConfirmed = true
    if (next.state === 'online') this.updateLock(next.keyLocked ?? true)
    if (reset) {
      this.releaseHeld()
      this.lamps.clear()
      this.testLamps.clear()
    }
    this.emit('connectionchange', next)
    if (reset && next.state === 'online') this.flush()
  }

  private updateLock(locked: boolean) {
    if (this.keyLocked === locked) return
    this.keyLocked = locked
    if (locked) this.releaseHeld()
    this.emitContextChange()
  }

  private receive(input: PanelInput) {
    if (this.status.session !== input.session || this.status.consoleId !== input.consoleId) return
    this.emit('diagnosticinput', input)
    if (input.diagnosticOnly) return
    if (this.status.state !== 'online') return
    if (input.control === 'KeyboardLock') {
      this.updateLock(input.value !== 0)
    }
    if (this.diagnostic) return
    if (input.type === 'keyup') {
      this.releaseKey(input)
      return
    }
    if (this.isKeyLocked() && !['StopAll', 'KeyboardLock'].includes(input.control)) return
    if (input.type === 'keydown' && input.control !== 'KeyboardLock') {
      if (this.held.has(input.control)) return
      if (input.control === 'Select' && !this.selectInputFocused) return
      this.held.set(input.control, input)
      if (input.control === 'Select') this.emit('selectchange', true)
    }
    this.emit(input.type, input)
  }

  /** 每个业务只更新自己的命名灯位。清除覆盖时回到底光，校准另走原始灯号。 */
  setLights(lamps: readonly PanelLamp[]) {
    if (this.status.state !== 'online') return
    let changed = false
    for (const lamp of lamps) {
      const base = backlights.get(lamp.control)
      if (!base) continue
      const prev = this.lamps.get(lamp.control)
      if (lamp.rgb.every(value => value === 0) || lamp.rgb.every((value, i) => value === base.rgb[i])) {
        changed = this.lamps.delete(lamp.control) || changed
      } else if (!prev || prev.rgb.some((value, i) => value !== lamp.rgb[i])) {
        this.lamps.set(lamp.control, lamp)
        changed = true
      }
    }
    if (changed && !this.diagnostic && !this.pendingLights) {
      this.pendingLights = true
      queueMicrotask(() => {
        this.pendingLights = false
        if (!this.diagnostic) this.flush()
      })
    }
  }

  setDiagnostic(active: boolean) {
    if (active === this.diagnostic) return
    this.releaseHeld()
    this.diagnostic = active
    this.api?.setDiagnostic(active)
    this.testLamps.clear()
    this.emitContextChange()
    this.flush()
  }

  testLamp(index: number | null, rgb: PanelLamp['rgb'] = [80, 80, 80]) {
    if (!this.diagnostic || (index !== null && !PANEL_LAMP_INDICES.includes(index))) return
    if (index === null) this.testLamps.clear()
    else if (rgb.every(value => value === 0)) this.testLamps.delete(index)
    else this.testLamps.set(index, { control: 'Light.' + index, rgb })
    this.flush()
  }

  testAllLamps(rgb: PanelLamp['rgb']) {
    if (!this.diagnostic) return
    this.testLamps.clear()
    for (const index of PANEL_LAMP_INDICES) {
      this.testLamps.set(index, { control: 'Light.' + index, rgb })
    }
    this.flush()
  }

  /** 自检进度整帧下发一次。未列出的灯位熄灭。 */
  showTestLamps(lamps: Iterable<readonly [number, PanelLamp['rgb']]>) {
    if (!this.diagnostic) return
    this.testLamps.clear()
    for (const [index, rgb] of lamps) {
      if (PANEL_LAMP_INDICES.includes(index) && rgb.some(value => value !== 0)) {
        this.testLamps.set(index, { control: 'Light.' + index, rgb })
      }
    }
    this.flush()
  }

  private flush() {
    if (this.status.state !== 'online') return
    this.api?.setLights(this.diagnostic
      ? [...this.testLamps.values()]
      : PANEL_LAMP_CONTROLS.map(control => this.lamps.get(control) ?? backlights.get(control)!))
  }
}

export const panel = new PanelEvents(() => typeof window === 'undefined' ? undefined : window.panelApi)
panel.connect()
