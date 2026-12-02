import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { PANEL_CHANNELS, type PanelStatus } from '../shared/panel/types'

const ipc = vi.hoisted(() => ({ invoke: vi.fn(), send: vi.fn(), sendSync: vi.fn() }))
const renderer = new EventEmitter()
vi.mock('electron', () => ({ ipcRenderer: Object.assign(renderer, ipc) }))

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

it('恢复过程中先收到同一停令的状态更新，仍能领取主进程快照上的停令', async () => {
  const { createPanelApi } = await import('../electron/preload/panel-api')
  const api = createPanelApi()
  let finish!: (s: PanelStatus) => void
  const queued = { id: 'stop-2', project: 'A' }
  const state: PanelStatus = { state: 'online', consoleId: 'desk', session: 2, stopBlocked: true, stopGeneration: 2 }
  ipc.invoke.mockReturnValueOnce(new Promise<PanelStatus>(done => { finish = done }))
  const query = api.getStatus()
  renderer.emit(PANEL_CHANNELS.status, {}, { ...state, keyLocked: true })
  finish({ ...state, keyLocked: false, pendingStop: queued })
  expect(await query).toMatchObject({ keyLocked: true, pendingStop: queued })
})
