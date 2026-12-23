// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { PanelEvents } from '../src/app/panel/panel-events'
import { bindPanelLockLogout } from '../src/app/panel/panel-lock-logout'
import { trackPanelSelectFocus } from '../src/app/panel/panel-focus'
import { encodeLights, KeySnapshots } from '../shared/panel/mapping'
import { panelLampColor } from '../src/app/panel/panel-lights'
import type { PanelApi, PanelInput, PanelStatus } from '../shared/panel/types'

const online: PanelStatus = { state: 'online', consoleId: 'desk', session: 1, keyLocked: false }
function setup() {
  let input!: (event: PanelInput) => void
  let status!: (event: PanelStatus) => void
  let resolve!: (status: PanelStatus) => void
  const api: PanelApi = {
    getStatus: () => new Promise(done => { resolve = done }),
    onInput: fn => { input = fn; return () => {} },
    onStatus: fn => { status = fn; return () => {} },
    setLights: vi.fn(),
    setDiagnostic: vi.fn(), setStopTargets: vi.fn(), getStopResult: vi.fn(), getDiagnostics: vi.fn(), startFirmwareUpgrade: vi.fn(),
  }
  const bus = new PanelEvents(() => api)
  bus.connect()
  const key = (control: string, session = 1, diagnosticOnly = false) => input({ type:'keydown', control, value:1, consoleId:'desk', session, diagnosticOnly })
  return { api, bus, status, key, resolve, input }
}

describe('键盘锁快速回扭', () => {
  function lockSetup() {
    const { bus, status, input, key } = setup()
    const logout = vi.fn(async () => {})
    status(online)
    const off = bindPanelLockLogout(bus, [window], logout)
    const turn = (locked: boolean, lockChangedAtMs?: number, diagnosticOnly = false) => {
      // 主进程先推送锁状态，随后才派发同一报文的输入。
      status({ ...online, keyLocked: locked })
      input({ type: locked ? 'keydown' : 'keyup', control: 'KeyboardLock', value: locked ? 1 : 0,
        session: online.session, consoleId: online.consoleId, lockChangedAtMs, diagnosticOnly })
    }
    return { bus, status, key, turn, logout, off }
  }

  it.each([[99, false], [100, true], [450, true], [800, true], [801, false], [5000, false]] as const)(
    '锁定立即生效，经过 %i ms 回扭时按硬件收包时间判断退出', async (duration, expected) => {
      const { bus, turn, logout } = lockSetup()
      turn(true, 0)
      expect(bus.isKeyLocked()).toBe(true)
      expect(logout).not.toHaveBeenCalled()
      turn(false, duration)
      await Promise.resolve()
      expect(logout).toHaveBeenCalledTimes(expected ? 1 : 0)
      expect(bus.isKeyLocked()).toBe(false)
    },
  )

  it('初始锁位、掉线、诊断测试及监听解绑均不触发退出', () => {
    const { bus, status, turn, logout, off } = lockSetup()
    turn(true)
    turn(false, 200)
    turn(true, 500)
    status({ ...online, state: 'offline' })
    turn(false, 700)
    turn(true, 900)
    bus.setDiagnostic(true)
    bus.setDiagnostic(false)
    turn(false, 1100)
    turn(true, 1200, true)
    turn(false, 1400, true)
    turn(true, 1500)
    off()
    turn(false, 1700)
    expect(logout).not.toHaveBeenCalled()
  })

  it('弹窗关闭后不补发退出，下次回扭可以正常退出', () => {
    const { turn, logout } = lockSetup()
    const dialog = document.body.appendChild(document.createElement('div'))
    dialog.setAttribute('role', 'dialog')
    try {
      turn(true, 100)
      turn(false, 350)
    } finally {
      dialog.remove()
    }
    expect(logout).not.toHaveBeenCalled()
    turn(true, 500)
    turn(false, 800)
    expect(logout).toHaveBeenCalledOnce()
  })

  it('退出期间不重复退出，拦住普通操作，仍能总停', async () => {
    const { bus, turn, key, logout } = lockSetup()
    let finish!: () => void
    logout.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
    const seen: string[] = []
    bus.addEventListener('keydown', ({ detail }) => seen.push(detail.control))
    turn(true, 100)
    key('Go')
    turn(false, 400)
    key('Go')
    key('StopAll')
    turn(true, 500)
    turn(false, 800)
    expect(seen).toEqual(['KeyboardLock', 'StopAll', 'KeyboardLock'])
    expect(logout).toHaveBeenCalledOnce()
    finish()
    await Promise.resolve()
    expect(bus.isKeyLocked()).toBe(false)
  })

  it('退出失败后解除临时按键限制，允许下次回扭重试', async () => {
    const { bus, turn, logout } = lockSetup()
    logout.mockRejectedValueOnce(new Error('IPC failed'))
    turn(true, 100)
    turn(false, 300)
    await Promise.resolve()
    expect(bus.isKeyLocked()).toBe(false)
    turn(true, 500)
    turn(false, 900)
    expect(logout).toHaveBeenCalledTimes(2)
  })
})

describe('console panel input and feedback', () => {
  it('uses Select press/release edges from the panel protocol and ignores a key held at connect', () => {
    const { bus, status, input } = setup()
    status(online)
    bus.setSelectInputFocused(true)
    const frames = new KeySnapshots()
    const levels: boolean[] = []
    const unsubscribe = bus.subscribeSelectHeld(() => levels.push(bus.isSelectHeld()))
    for (const level of [1, 1, 0, 1, 1, 0]) {
      const bytes = new Uint8Array(256)
      bytes[0] = 0x02
      bytes[54] = level
      for (const change of frames.accept(bytes)!) {
        input({ ...change, session: online.session, consoleId: online.consoleId })
      }
    }
    expect(levels).toEqual([true, false])
    unsubscribe()
  })

  it('releases Select on lock, diagnostics, disconnect and session replacement', () => {
    const { bus, status, key } = setup()
    status(online)
    bus.setSelectInputFocused(true)
    const levels: boolean[] = []
    bus.subscribeSelectHeld(() => levels.push(bus.isSelectHeld()))
    key('Select', 0)
    key('Select', 1, true)
    key('Select')
    key('KeyboardLock')
    key('Select')
    status(online)
    key('Select')
    bus.setDiagnostic(true)
    key('Select')
    bus.setDiagnostic(false)
    key('Select')
    status({ ...online, state: 'offline' })
    key('Select')
    status(online)
    key('Select')
    status({ ...online, session: 2 })
    key('Select', 1)
    expect(levels).toEqual([true, false, true, false, true, false, true, false])
  })

  it('keeps Select across console displays and clears it when the operator leaves the console', () => {
    const { bus, status, key } = setup()
    status(online)
    const frame = document.body.appendChild(document.createElement('iframe'))
    const other = frame.contentWindow!
    let focused: Window | null = window
    const windows: readonly Window[] = [window, other]
    const focusSpies = windows.map(view => vi.spyOn(view.document, 'hasFocus').mockImplementation(() => focused === view))
    vi.useFakeTimers()
    const unsubscribe = trackPanelSelectFocus(windows, value => bus.setSelectInputFocused(value))
    try {
      key('Select')
      expect(bus.isSelectHeld()).toBe(true)
      focused = null
      window.dispatchEvent(new Event('blur'))
      focused = other
      other.dispatchEvent(new Event('focus'))
      vi.runOnlyPendingTimers()
      expect(bus.isSelectHeld()).toBe(true)
      focused = null
      other.dispatchEvent(new Event('blur'))
      vi.runOnlyPendingTimers()
      expect(bus.isSelectHeld()).toBe(false)
      key('Select')
      focused = window
      window.dispatchEvent(new Event('focus'))
      expect(bus.isSelectHeld()).toBe(false)
      key('Select')
      expect(bus.isSelectHeld()).toBe(true)
    } finally {
      unsubscribe()
      vi.useRealTimers()
      focusSpies.forEach(spy => spy.mockRestore())
      frame.remove()
    }
    expect(bus.isSelectHeld()).toBe(false)
  })

  it('only exposes calibration after the main process confirms hardware is configured', async () => {
    const {bus, resolve, status} = setup()
    expect(bus.hasConfiguredHardware()).toBe(false)
    expect(bus.isHardwareEnabled()).toBe(true)
    resolve({state:'disabled', consoleId:'desk', session:0})
    await Promise.resolve()
    expect(bus.hasConfiguredHardware()).toBe(false)
    expect(bus.isHardwareEnabled()).toBe(false)
    status({...online, state:'offline'})
    expect(bus.hasConfiguredHardware()).toBe(true)
  })
  it('backlights all named keys across reconnects without driving spare or fader slots', async () => {
    const {bus,status,api} = setup()
    status(online)
    const initial = vi.mocked(api.setLights).mock.lastCall![0]
    expect(initial).toHaveLength(102)
    const base = panelLampColor('unavailable')
    expect(base.every(value => value > 0)).toBe(true)
    expect(initial.every(lamp => lamp.rgb.every((value, i) => value === base[i]))).toBe(true)
    for (const control of ['A1', 'C12', 'B3', 'D9', 'Go', 'Talk', 'RTopLeft', 'V2Home', 'V3Stop']) {
      expect(initial).toContainEqual({control, rgb:base})
    }
    const bytes = encodeLights(initial)
    expect(bytes.slice(55 * 3, 57 * 3)).toEqual(new Uint8Array(6))
    expect(bytes.slice(79 * 3, 91 * 3)).toEqual(new Uint8Array(36))
    bus.setLights([{control:'Go',rgb:panelLampColor('active')}])
    await Promise.resolve()
    bus.setLights([{control:'Go',rgb:[0,0,0]}])
    await Promise.resolve()
    expect(api.setLights).toHaveBeenLastCalledWith(initial)
    bus.setLights([{control:'B3',rgb:panelLampColor('running')}])
    await Promise.resolve()
    status({...online,session:2})
    expect(api.setLights).toHaveBeenLastCalledWith(initial)
  })
  it('composes simultaneous lamp changes into one whole-panel write', async () => {
    const {bus,status,api} = setup()
    status(online)
    vi.mocked(api.setLights).mockClear()
    bus.setLights([{control:'A3',rgb:[4,5,6]}])
    bus.setLights([{control:'B3',rgb:[7,8,9]}])
    bus.setLights([{control:'Fader1',rgb:[1,2,3]}, {control:'Light.79',rgb:[1,2,3]}])
    await Promise.resolve()
    expect(api.setLights).toHaveBeenCalledTimes(1)
    const frame = vi.mocked(api.setLights).mock.lastCall![0]
    expect(frame).toHaveLength(102)
    expect(frame).toEqual(expect.arrayContaining([{control:'A3',rgb:[4,5,6]}, {control:'B3',rgb:[7,8,9]}]))
  })
  it('loads the physical lock level on window reload and leaves stop available', async () => {
    const {bus,key,resolve,status} = setup()
    const down = vi.fn()
    bus.addEventListener('keydown',down)
    resolve({...online,keyLocked:true})
    await Promise.resolve()
    key('B1')
    key('StopAll')
    expect(down).toHaveBeenCalledTimes(1)
    expect(down.mock.calls[0][0].detail.control).toBe('StopAll')
    status(online)
    key('B1')
    expect(down).toHaveBeenCalledTimes(2)
  })
  it('prefers pushed session state over an earlier pending snapshot and ignores stale inputs', async () => {
    const {bus,status,key,resolve} = setup()
    const hit = vi.fn()
    bus.addEventListener('keydown',hit)
    status(online)
    resolve({...online,state:'offline',session:0})
    await Promise.resolve()
    key('A1',0)
    key('A1')
    expect(hit).toHaveBeenCalledTimes(1)
    expect(bus.getStatus()).toEqual(online)
    bus.removeEventListener('keydown',hit)
    key('B3')
    expect(hit).toHaveBeenCalledTimes(1)
  })
  it('isolates diagnostic inputs and lights then restores the latest desired lamp state', () => {
    const {api,bus,status,key} = setup()
    const action=vi.fn(), raw=vi.fn()
    bus.addEventListener('keydown',action)
    bus.addEventListener('diagnosticinput',raw)
    status(online)
    bus.setLights([{control:'A1',rgb:[20,40,80]}])
    bus.setDiagnostic(true)
    bus.testLamp(3)
    key('B3')
    expect(action).not.toHaveBeenCalled()
    expect(raw).toHaveBeenCalledTimes(1)
    bus.setLights([{control:'A1',rgb:[4,5,6]}])
    expect(api.setLights).toHaveBeenLastCalledWith([{control:'Light.3',rgb:[80,80,80]}])
    bus.setDiagnostic(false)
    key('StopAll',1,true)
    expect(action).not.toHaveBeenCalled()
    expect(api.setLights).toHaveBeenLastCalledWith(expect.arrayContaining([
      {control:'A1',rgb:[4,5,6]}, {control:'Talk',rgb:panelLampColor('unavailable')},
    ]))
  })
  it('edits individual lamps and skips the unpopulated fader slots in single and whole-panel tests', () => {
    const {api,bus,status} = setup()
    status(online)
    bus.setDiagnostic(true)
    bus.testLamp(57, [255,0,0])
    bus.testLamp(115, [0,255,0])
    expect(api.setLights).toHaveBeenLastCalledWith([
      {control:'Light.57',rgb:[255,0,0]}, {control:'Light.115',rgb:[0,255,0]},
    ])
    bus.testLamp(57, [0,0,0])
    expect(api.setLights).toHaveBeenLastCalledWith([{control:'Light.115',rgb:[0,255,0]}])
    vi.mocked(api.setLights).mockClear()
    for (let index = 79; index <= 90; index++) bus.testLamp(index, [255,0,0])
    expect(api.setLights).not.toHaveBeenCalled()
    bus.testAllLamps([0,0,255])
    const frame = vi.mocked(api.setLights).mock.lastCall![0]
    expect(frame).toHaveLength(104)
    expect(frame[78].control).toBe('Light.78')
    expect(frame[79].control).toBe('Light.91')
    expect(frame.at(-1)).toEqual({control:'Light.115',rgb:[0,0,255]})
    bus.testLamp(null)
    expect(api.setLights).toHaveBeenLastCalledWith([])
    vi.mocked(api.setLights).mockClear()
    bus.showTestLamps([[57, [255,0,0]], [80, [0,255,0]], [91, [0,0,0]], [115, [0,0,255]]])
    expect(api.setLights).toHaveBeenCalledOnce()
    expect(api.setLights).toHaveBeenLastCalledWith([
      {control:'Light.57',rgb:[255,0,0]}, {control:'Light.115',rgb:[0,0,255]},
    ])
    bus.setDiagnostic(false)
    vi.mocked(api.setLights).mockClear()
    bus.showTestLamps([[3, [255,0,0]]])
    expect(api.setLights).not.toHaveBeenCalled()
  })
  it('exposes unverified input only to diagnostics, and never plays a held action after disconnect', () => {
    const {bus,status,key} = setup()
    const down=vi.fn(), up=vi.fn(), raw=vi.fn()
    bus.addEventListener('keydown',down)
    bus.addEventListener('keyup',up)
    bus.addEventListener('diagnosticinput',raw)
    status({...online,state:'unverified'})
    key('B1')
    expect(down).not.toHaveBeenCalled()
    expect(raw).toHaveBeenCalledTimes(1)
    status(online)
    key('Talk')
    status({...online,state:'offline'})
    expect(up.mock.calls[0][0].detail.control).toBe('Talk')
    expect(down).toHaveBeenCalledTimes(1)
  })
})
