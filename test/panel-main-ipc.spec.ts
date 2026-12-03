import { EventEmitter } from 'node:events'
import { hostname } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { PANEL_CHANNELS } from '../shared/panel/types'

const electron = vi.hoisted(() => ({ handle: vi.fn(), on: vi.fn(), fork: vi.fn() }))
vi.mock('electron', () => ({ ipcMain: electron, utilityProcess: { fork: electron.fork } }))
const project = vi.hoisted(() => ({ listen: vi.fn(), name: vi.fn(), read: vi.fn() }))
const allStopPlc = vi.hoisted(() => vi.fn())
vi.mock('../electron/main/project/service', () => ({
  onCurrentProjectChange: project.listen, getCurrentProjectName: project.name, readProjectDocument: project.read,
}))
vi.mock('../electron/main/cSocket', () => ({ getCsocketApiService: () => ({ allStopPlc }) }))

afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); vi.resetModules(); vi.clearAllMocks() })

it('仅由主控台页面收发事件，灯光输入须通过本机 IPC 类型/代次检查', async () => {
  vi.useFakeTimers()
  vi.stubEnv('IS_HARDWARE', 'true')
  vi.stubEnv('APP_ROOT', 'test')
  vi.stubEnv('YZ_PANEL_CONSOLE_ID', ' ')
  const child = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: vi.fn() })
  electron.fork.mockReturnValue(child)
  let url = 'http://127.0.0.1:58923/'
  const contents = { getURL: () => url, isDestroyed: () => false, mainFrame: {}, send: vi.fn() }
  const window = { webContents: contents, isDestroyed: () => false }
  const { registerPanelHandlers } = await import('../electron/main/panel')
  const manager = registerPanelHandlers(() => window as never, () => 'http://127.0.0.1:58923/', () => ({ ...process.env }))
  const [, read] = electron.handle.mock.calls.find(([channel]) => channel === PANEL_CHANNELS.getStatus)!
  const [, set] = electron.on.mock.calls.find(([channel]) => channel === PANEL_CHANNELS.lights)!
  const event = { sender: contents, senderFrame: contents.mainFrame }
  const status = read(event)
  expect(status.consoleId).toBe(hostname())
  expect(electron.fork.mock.calls[0][2].env.YZ_PANEL_SESSION).toBe(String(status.session))
  child.emit('message', { type: 'status', status: { ...status, state: 'online' } })
  const valid = [{ control: 'Fader.1', rgb: [1, 2, 3] }]
  set(event, status.session, valid)
  expect(child.postMessage).toHaveBeenCalledWith({ type: 'lights', lamps: valid })
  child.postMessage.mockClear()
  set(event, status.session, [{ control: 'Fader.1', rgb: [500, 0, 0] }])
  set(event, status.session - 1, valid)
  set({ ...event, senderFrame: {} }, status.session, valid)
  url = 'http://127.0.0.1:12345/'
  set(event, status.session, valid)
  expect(() => read(event)).toThrow()
  expect(child.postMessage).not.toHaveBeenCalled()
  manager.stop()
})

it('主窗口卡死或尚未创建也按活动工程总停，重按边沿/一次性结果/诊断和换工程均有隔离', async () => {
  vi.useFakeTimers()
  vi.stubEnv('APP_ROOT', 'test')
  vi.stubEnv('IS_HARDWARE', 'true')
  const child = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: vi.fn() })
  electron.fork.mockReturnValue(child)
  allStopPlc.mockResolvedValue({ success: true })
  const url = 'http://127.0.0.1:58923/'
  const contents = { mainFrame: {}, getURL: () => url, send: vi.fn(), isDestroyed: () => false }
  let mounted = true
  const win = { webContents: contents, isDestroyed: () => false }
  const event = { sender: contents, senderFrame: contents.mainFrame }
  const { registerPanelHandlers, resetPanelRenderer, panelMotionFence, observePanelFallbackStop } = await import('../electron/main/panel')
  const manager = registerPanelHandlers(() => mounted ? win as never : null, () => url, () => ({}))
  const current = manager.status
  const open = project.listen.mock.calls[0][0]
  const channel = (key: keyof typeof PANEL_CHANNELS, handle = false) =>
    (handle ? electron.handle : electron.on).mock.calls.find(([c]) => c === PANEL_CHANNELS[key])![1]
  let read!: (doc: unknown) => void
  project.read.mockReturnValueOnce(new Promise(resolve => { read = resolve }))
  project.name.mockReturnValue('A')
  open({ id: 'a', name: 'A' })
  const scope = channel('getStopScope', true)(event)
  channel('stopTargets')(event, scope, [8, 7, 8])
  read({ meta: { id: 'a' }, setup: { plcs: [{ id: 1 }] } })
  await Promise.resolve()
  const status = (state: string) => child.emit('message', { type: 'status', status: { ...current, state } })
  const stop = (down: boolean) => child.emit('message', { type: 'input', input: {
    control: 'StopAll', type: down ? 'keydown' : 'keyup', value: down ? 1 : 0,
    session: current.session, consoleId: current.consoleId,
  } })
  status('unverified')
  stop(true)
  expect(contents.send.mock.calls.at(-1)?.[1]).toMatchObject({ control: 'StopAll', diagnosticOnly: true })
  stop(false)
  expect(allStopPlc).not.toHaveBeenCalled()
  status('online')
  channel('diagnostic')(event, true)
  stop(true)
  expect(contents.send.mock.calls.at(-1)?.[1]).toMatchObject({ control: 'StopAll', diagnosticOnly: true })
  stop(false)
  expect(allStopPlc).not.toHaveBeenCalled()
  resetPanelRenderer()
  stop(true)
  stop(true)
  expect(allStopPlc).toHaveBeenCalledTimes(1)
  expect(allStopPlc).toHaveBeenLastCalledWith([{ deviceId: 8 }, { deviceId: 7 }])
  const [, input] = contents.send.mock.calls.at(-1)!
  expect(input.stopRequest.project).toBe('A')
  // 此时渲染进程可能正在处理早于 StopAll 排队的 B/GO。直至当前窗口消费成功前，写运动必须拦住。
  expect(panelMotionFence().blocked).toBe(true)
  expect(channel('getStatus', true)(event).pendingStop).toEqual(input.stopRequest)
  expect(await channel('stopResult', true)(event, input.stopRequest.id)).toBe(true)
  expect(panelMotionFence().blocked).toBe(false)
  expect(await channel('stopResult', true)(event, input.stopRequest.id)).toBe(false)
  mounted = false
  stop(false)
  stop(true)
  expect(allStopPlc).toHaveBeenCalledTimes(2)
  stop(false)
  project.read.mockResolvedValueOnce({ meta: { id: 'b' }, setup: { plcs: [{ id: 9 }] } })
  project.name.mockReturnValue('B')
  open({ id: 'b', name: 'B' })
  await Promise.resolve()
  mounted = true
  channel('stopTargets')(event, scope, [7])
  mounted = false
  stop(true)
  expect(allStopPlc).toHaveBeenCalledTimes(3)
  expect(allStopPlc).toHaveBeenLastCalledWith([{ deviceId: 9 }])
  const oldB = channel('getStopScope', true)
  mounted = true
  const oldScope = oldB(event)
  stop(false)
  project.read.mockResolvedValueOnce({ meta: { id: 'b2' }, setup: { plcs: [{ id: 65535 }] } })
  open({ id: 'b2', name: 'B' })
  await Promise.resolve()
  channel('stopTargets')(event, oldScope, [9])
  stop(true)
  expect(allStopPlc).toHaveBeenLastCalledWith([{ deviceId: 65535 }])
  const latest = channel('getStatus', true)(event).pendingStop
  expect(panelMotionFence().blocked).toBe(true)
  const staleConsumer = channel('stopResult', true)(event, latest.id)
  resetPanelRenderer()
  expect(await staleConsumer).toBe(false)
  expect(panelMotionFence().blocked).toBe(true)
  expect(await channel('stopResult', true)(event, latest.id)).toBe(true)
  expect(panelMotionFence().blocked).toBe(false)
  stop(false)
  allStopPlc.mockResolvedValueOnce({ success: false })
  stop(true)
  const failed = channel('getStatus', true)(event).pendingStop
  expect(await channel('stopResult', true)(event, failed.id)).toBe(false)
  expect(panelMotionFence().blocked).toBe(true)
  stop(false)
  stop(true)
  const retried = channel('getStatus', true)(event).pendingStop
  expect(retried.id).not.toBe(failed.id)
  expect(await channel('stopResult', true)(event, retried.id)).toBe(true)
  expect(panelMotionFence().blocked).toBe(false)
  stop(false)
  channel('stopTargets')(event, channel('getStopScope', true)(event), [])
  const beforeFallback = allStopPlc.mock.calls.length
  stop(true)
  expect(allStopPlc).toHaveBeenCalledTimes(beforeFallback)
  expect(contents.send.mock.calls.at(-1)?.[1].stopRequest).toBeUndefined()
  expect(channel('getStatus', true)(event).pendingStop).toBeUndefined()
  expect(panelMotionFence().blocked).toBe(true)
  const send = vi.fn().mockResolvedValue({ success: true })
  await observePanelFallbackStop({ ...event, senderFrame: {} } as never, [{ deviceId: 9 }], send)
  expect(panelMotionFence().blocked).toBe(true)
  await observePanelFallbackStop(event as never, [{ deviceId: 9 }], send)
  expect(panelMotionFence().blocked).toBe(false)
  manager.stop()
})
