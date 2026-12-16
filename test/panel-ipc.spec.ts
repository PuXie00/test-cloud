import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { PANEL_CHANNELS, type PanelStatus } from '../shared/panel/types'
import { CSOCKET_CHANNELS } from '../shared/csocket/channels'

const ipc = vi.hoisted(() => ({ invoke: vi.fn(), send: vi.fn(), sendSync: vi.fn() }))
const renderer = new EventEmitter()
vi.mock('electron', () => ({ ipcRenderer: Object.assign(renderer, ipc) }))

it('通过独立 IPC 读取和提交本机灵敏度', async () => {
  const { createPanelApi } = await import('../electron/preload/panel-api')
  const api = createPanelApi()
  const value = { p: 20, r: 45, y: 60 }
  ipc.invoke.mockResolvedValueOnce(value).mockResolvedValueOnce(true)
  expect(await api.getSensitivity!()).toEqual(value)
  expect(ipc.invoke).toHaveBeenLastCalledWith(PANEL_CHANNELS.getSensitivity)
  expect(await api.setSensitivity!(value)).toBe(true)
  expect(ipc.invoke).toHaveBeenLastCalledWith(PANEL_CHANNELS.setSensitivity, value)
})

it('运动帧可独立订阅及解除，点动请求只走专用 IPC 通道', async () => {
  const { createPanelApi } = await import('../electron/preload/panel-api')
  const api = createPanelApi()
  const listener = vi.fn()
  const off = api.onMotion!(listener)
  const frame = { seq: 7, session: 2, consoleId: 'desk', at: Date.now(), values: [15, 0, 0], deltas: [0, 0],
    enabled: [true, false, false], stops: [false, false, false] }
  renderer.emit(PANEL_CHANNELS.motion, {}, frame)
  expect(listener).toHaveBeenCalledWith(frame)
  off()
  renderer.emit(PANEL_CHANNELS.motion, {}, frame)
  expect(listener).toHaveBeenCalledOnce()
  const stop = { type: 'stop', token: 'test' } as const
  ipc.invoke.mockResolvedValueOnce(true)
  expect(await api.jog!(stop)).toBe(true)
  expect(ipc.invoke).toHaveBeenLastCalledWith(PANEL_CHANNELS.jog, stop)
  const fault = vi.fn()
  const unsubscribe = api.onJogFault!(fault)
  renderer.emit(PANEL_CHANNELS.jogFault, {}, '停止未确认')
  unsubscribe()
  renderer.emit(PANEL_CHANNELS.jogFault, {}, '不再接收')
  expect(fault.mock.calls).toEqual([['停止未确认']])
})

it('渲染端只递交当前代次的灯图，延迟返回的状态不能覆盖新状态', async () => {
  const { createPanelApi } = await import('../electron/preload/panel-api')
  const api = createPanelApi()
  let finish!: (s: PanelStatus) => void
  ipc.invoke.mockReturnValueOnce(new Promise<PanelStatus>(resolve => { finish = resolve }))
  const pending = api.getStatus()
  const observe = vi.fn()
  const off = api.onStatus(observe)
  const current: PanelStatus = { state: 'online', consoleId: 'desk1', session: 2 }
  renderer.emit(PANEL_CHANNELS.status, {}, current)
  finish({ ...current, session: 1 })
  expect(await pending).toEqual(current)
  expect(observe).toHaveBeenCalledWith(current)
  api.setLights([{ control: 'A1', rgb: [1, 3, 5] }])
  expect(ipc.send).toHaveBeenCalledWith(PANEL_CHANNELS.lights, 2, [{ control: 'A1', rgb: [1, 3, 5] }])
  off()
  renderer.emit(PANEL_CHANNELS.status, {}, { ...current, state: 'offline' })
  expect(observe).toHaveBeenCalledTimes(1)
})

it('同步 PLC 名册携带工程代次，先前页面的异步查询不能回写', async () => {
  const { createPanelApi } = await import('../electron/preload/panel-api')
  const api = createPanelApi()
  let resolveScope!: (value: unknown) => void
  ipc.invoke.mockReturnValueOnce(new Promise(resolve => { resolveScope = resolve }))
  api.setStopTargets('A', [7])
  const next = { project: 'B', generation: 2 }
  renderer.emit(PANEL_CHANNELS.stopScope, {}, next)
  api.setStopTargets('B', [8])
  resolveScope({ project: 'A', generation: 1 })
  await Promise.resolve()
  const writes = ipc.send.mock.calls.filter(c => c[0] === PANEL_CHANNELS.stopTargets)
  expect(writes).toEqual([[PANEL_CHANNELS.stopTargets, next, [8]]])
  api.setDiagnostic(true)
  expect(ipc.sendSync).toHaveBeenLastCalledWith(PANEL_CHANNELS.diagnostic, true)
  ipc.invoke.mockResolvedValueOnce(false)
  expect(await api.getStopResult('old')).toBe(false)
  expect(ipc.invoke).toHaveBeenLastCalledWith(PANEL_CHANNELS.stopResult, 'old')
})

it('工程切换通知赶在首次工程查询之前到达，保留当前活跃 PLC 清单', async () => {
  const { createPanelApi } = await import('../electron/preload/panel-api')
  const api = createPanelApi()
  let resolve!: (value: unknown) => void
  ipc.invoke.mockReturnValueOnce(new Promise(done => { resolve = done }))
  ipc.send.mockClear()
  api.setStopTargets('C', [5, 6])
  const scope = { project: 'C', generation: 3 }
  renderer.emit(PANEL_CHANNELS.stopScope, {}, scope)
  resolve(scope)
  await Promise.resolve()
  expect(ipc.send.mock.calls).toEqual([[PANEL_CHANNELS.stopTargets, scope, [5, 6]]])
})

it.each([true, false])('恢复过程中先收到同一停令的更新，主控发令中=%s 时仍能领取结果', async stopBlocked => {
  const { createPanelApi } = await import('../electron/preload/panel-api')
  const api = createPanelApi()
  let finish!: (s: PanelStatus) => void
  const queued = { id: 'stop-2', project: 'A' }
  const state: PanelStatus = { state: 'online', consoleId: 'desk', session: 2, stopBlocked: true, stopGeneration: 2 }
  ipc.invoke.mockReturnValueOnce(new Promise<PanelStatus>(done => { finish = done }))
  const query = api.getStatus()
  renderer.emit(PANEL_CHANNELS.status, {}, { ...state, keyLocked: true, stopBlocked })
  finish({ ...state, keyLocked: false, pendingStop: queued })
  expect(await query).toMatchObject({ keyLocked: true, stopBlocked, pendingStop: queued })
})

it('屏幕按钮发出新停令后，延迟返回的快照不会把上一次实体停令交给窗口', async () => {
  const { createPanelApi } = await import('../electron/preload/panel-api')
  const api = createPanelApi()
  let finish!: (s: PanelStatus) => void
  const state: PanelStatus = { state: 'online', consoleId: 'desk', session: 2, stopGeneration: 3, stopBlocked: false }
  ipc.invoke.mockReturnValueOnce(new Promise<PanelStatus>(done => { finish = done }))
  const query = api.getStatus()
  renderer.emit(PANEL_CHANNELS.status, {}, state)
  finish({ ...state, stopGeneration: 2, pendingStop: { id: 'old', project: 'A' } })
  expect(await query).toEqual(state)
})

it('业务 IPC 使用当前窗口已收到的停令代次，延迟的状态查询不会倒退', async () => {
  const { createPanelApi } = await import('../electron/preload/panel-api')
  const { createCsocketApi } = await import('../electron/preload/csocket-api')
  const panel = createPanelApi()
  const motion = createCsocketApi()
  const state: PanelStatus = { state: 'online', consoleId: 'desk', session: 3, stopGeneration: 4 }
  const items = [{ deviceId: 7, direction: 1 }]
  ipc.invoke.mockResolvedValueOnce(state)
  await panel.getStatus()
  await motion.jogMotor(items)
  expect(ipc.invoke).toHaveBeenLastCalledWith(CSOCKET_CHANNELS.jogMotor, items, undefined, 4)
  let finish!: (s: PanelStatus) => void
  ipc.invoke.mockReturnValueOnce(new Promise<PanelStatus>(done => { finish = done }))
  const query = panel.getStatus()
  renderer.emit(PANEL_CHANNELS.status, {}, { ...state, stopGeneration: 5 })
  finish(state)
  await query
  await motion.jogMotor(items)
  expect(ipc.invoke).toHaveBeenLastCalledWith(CSOCKET_CHANNELS.jogMotor, items, undefined, 5)
})
