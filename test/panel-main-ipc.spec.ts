import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { PANEL_CHANNELS } from '../shared/panel/types'
import { DEFAULT_PANEL_SENSITIVITY } from '../shared/panel/sensitivity'

const electron = vi.hoisted(() => ({ handle: vi.fn(), on: vi.fn(), fork: vi.fn(), getPath: vi.fn(), quit: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: electron.getPath, quit: electron.quit }, ipcMain: electron, utilityProcess: { fork: electron.fork } }))
const project = vi.hoisted(() => ({ listen: vi.fn(), name: vi.fn(), read: vi.fn() }))
const allStopPlc = vi.hoisted(() => vi.fn())
const jogModel = vi.hoisted(() => vi.fn())
const maintenance = vi.hoisted(() => ({ permitted: vi.fn(), masters: vi.fn(), axes: vi.fn(), firmware: vi.fn() }))
vi.mock('../electron/main/auth', () => ({ mayMaintainPanelFirmware: maintenance.permitted }))
vi.mock('../electron/main/panel/firmware-package', () => ({ inspectPanelFirmwarePackage: maintenance.firmware }))
vi.mock('../electron/main/project/service', () => ({
  onCurrentProjectChange: project.listen, getCurrentProjectName: project.name, readProjectDocument: project.read,
}))
vi.mock('../electron/main/cSocket', () => ({ getCsocketApiService: () => ({
  allStopPlc, jogModel, getStatus: () => ({ state: 'connected' }), getMasterStatusSnapshot: maintenance.masters, getAxisInfoSnapshot: maintenance.axes,
}) }))

const userData = mkdtempSync(path.join(tmpdir(), 'test-panel-'))
electron.getPath.mockReturnValue(userData)
const sensitivityFile = path.join(userData, 'panel-sensitivity.json')
afterAll(() => rmdirSync(userData))

afterEach(() => {
  rmSync(sensitivityFile, { force: true })
  vi.unstubAllEnvs()
  vi.useRealTimers()
  vi.resetModules()
  vi.clearAllMocks()
})

it('主进程按当前窗口、权限、工程主控和轴状态决定升级，升级期间拦截运动且不消费总停', async () => {
  vi.useFakeTimers()
  vi.stubEnv('IS_HARDWARE', 'true')
  vi.stubEnv('APP_ROOT', 'test')
  const child = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: vi.fn() })
  electron.fork.mockReturnValue(child)
  const url = 'http://127.0.0.1:58923/'
  const contents = { mainFrame: {}, getURL: () => url, isDestroyed: () => false, isCrashed: () => false, send: vi.fn() }
  const event = { sender: contents, senderFrame: contents.mainFrame }
  const { registerPanelHandlers, panelMotionFence, beginSoftwareUpdate, cancelSoftwareUpdate } = await import('../electron/main/panel')
  const manager = registerPanelHandlers(() => ({ isDestroyed: () => false, webContents: contents }) as never, () => url, () => ({}))
  const channel = (name: keyof typeof PANEL_CHANNELS, sync = false) =>
    (sync ? electron.on : electron.handle).mock.calls.find(([c]) => c === PANEL_CHANNELS[name])![1]
  project.name.mockReturnValue('A')
  project.read.mockResolvedValue({ meta: { id: 'a' }, setup: { plcs: [{ id: 8 }] } })
  project.listen.mock.calls[0][0]({ name: 'A', id: 'a' })
  maintenance.firmware.mockResolvedValue({ state: 'found', modifiedAt: 1 })
  await Promise.resolve()
  const session = manager.status.session
  const run = channel('firmwareUpgrade')
  child.emit('message', { type: 'status', status: { ...manager.status, state: 'online' } })
  expect(await run(event, session)).toBe(false)
  channel('diagnostic', true)(event, true)
  expect(await run({ ...event, senderFrame: {} }, session)).toBe(false)
  maintenance.permitted.mockResolvedValue(false)
  expect(await run(event, session)).toBe(false)
  maintenance.permitted.mockResolvedValue(true)
  maintenance.masters.mockReturnValue({ success: true, data: [{ deviceId: 8, masterStatus: 1 }] })
  expect(await run(event, session)).toBe(false)
  maintenance.masters.mockReturnValue({ success: true, data: [{ deviceId: 8, masterStatus: 2 }] })
  maintenance.axes.mockReturnValue({ success: true, data: [{ deviceId: 4, axisStatus: 3 }] })
  expect(await run(event, session)).toBe(false)
  maintenance.axes.mockReturnValue({ success: true, data: [{ deviceId: 4, axisStatus: 2 }] })
  maintenance.firmware.mockResolvedValue({ state: 'missing' })
  expect(await channel('getDiagnostics')(event)).toMatchObject({ canUpgrade: false, firmwarePackage: { state: 'missing' } })
  expect(await run(event, session)).toBe(false)
  maintenance.firmware.mockResolvedValue({ state: 'found', modifiedAt: 1 })
  expect(await channel('getDiagnostics')(event)).toMatchObject({ canUpgrade: true, upgradeBlock: undefined })
  expect(await channel('getDiagnostics')({ ...event, senderFrame: {} })).toBeNull()
  const beforeUpdate = panelMotionFence()
  expect(beginSoftwareUpdate()).toBe(true)
  expect(await run(event, session)).toBe(false)
  expect(panelMotionFence()).toEqual({ blocked: true, generation: beforeUpdate.generation + 1 })
  cancelSoftwareUpdate()
  expect(panelMotionFence().blocked).toBe(false)
  const before = panelMotionFence()
  expect(await run(event, session)).toBe(true)
  expect(beginSoftwareUpdate()).toBe(false)
  expect(panelMotionFence()).toEqual({ blocked: true, generation: before.generation + 1 })
  expect(channel('getStatus')(event).stopBlocked).toBe(false)
  expect(await run(event, session)).toBe(false)
  expect(child.postMessage.mock.calls.filter(([m]) => m.type === 'firmware-upgrade')).toHaveLength(1)
  expect(allStopPlc).not.toHaveBeenCalled()
  manager.stop()
})

it('仅由主控台页面收发事件，灯光输入须通过本机 IPC 类型/代次检查', async () => {
  vi.useFakeTimers()
  vi.stubEnv('IS_HARDWARE', 'true')
  vi.stubEnv('APP_ROOT', 'test')
  vi.stubEnv('YZ_PANEL_CONSOLE_ID', ' ')
  const child = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: vi.fn() })
  electron.fork.mockReturnValue(child)
  let url = 'http://127.0.0.1:58923/'
  const contents = { getURL: () => url, isDestroyed: () => false, isCrashed: () => false, mainFrame: {}, send: vi.fn() }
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
  const valid = [{ control: 'B1', rgb: [1, 2, 3] }]
  set(event, status.session, valid)
  expect(child.postMessage).toHaveBeenCalledWith({ type: 'lights', lamps: valid })
  child.postMessage.mockClear()
  set(event, status.session, [{ control: 'B1', rgb: [500, 0, 0] }])
  set(event, status.session - 1, valid)
  set({ ...event, senderFrame: {} }, status.session, valid)
  url = 'http://127.0.0.1:12345/'
  set(event, status.session, valid)
  expect(() => read(event)).toThrow()
  expect(child.postMessage).not.toHaveBeenCalled()
  manager.stop()
})

async function setupStopPanel(enabled = true) {
  vi.useFakeTimers()
  vi.stubEnv('APP_ROOT', 'test')
  vi.stubEnv('IS_HARDWARE', String(enabled))
  const child = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: vi.fn() })
  electron.fork.mockReturnValue(child)
  allStopPlc.mockResolvedValue({ success: true })
  const url = 'http://127.0.0.1:58923/'
  const contents = { mainFrame: {}, getURL: () => url, send: vi.fn(), isDestroyed: () => false, isCrashed: () => false }
  const win = { webContents: contents, isDestroyed: () => false }
  const event = { sender: contents, senderFrame: contents.mainFrame }
  let mounted = true
  const { registerPanelHandlers, resetPanelRenderer, panelMotionFence, observePanelStop } = await import('../electron/main/panel')
  const manager = registerPanelHandlers(() => mounted ? win as never : null, () => url, () => ({}))
  const { session, consoleId } = manager.status
  const channel = (key: keyof typeof PANEL_CHANNELS, sync = false) =>
    (sync ? electron.on : electron.handle).mock.calls.find(([c]) => c === PANEL_CHANNELS[key])![1]
  const setStatus = (state: string) => child.emit('message', { type: 'status', status: { session, consoleId, state } })
  setStatus('online')
  const key = (down: boolean) => child.emit('message', { type: 'input', input: {
    control: 'StopAll', type: down ? 'keydown' : 'keyup', value: down ? 1 : 0, session, consoleId,
  } })
  const open = (name: string, id: string, plcIds: number[]) => {
    project.name.mockReturnValue(name)
    project.read.mockResolvedValue({ meta: { id }, setup: { plcs: plcIds.map(plcId => ({ id: plcId })) } })
    project.listen.mock.calls[0][0]({ name, id })
  }
  return {
    child, session, consoleId, contents, event, channel, open, key, setStatus, panelMotionFence, resetPanelRenderer,
    setMounted: (value: boolean) => { mounted = value },
    snapshot: () => channel('getStatus')(event),
    consume: (id: string): Promise<boolean> => channel('stopResult')(event, id),
    sendFromScreen: (send: () => Promise<{ success: boolean }>, trusted = true) =>
      observePanelStop((trusted ? event : { ...event, senderFrame: {} }) as never, [{ deviceId: 9 }], send),
  }
}

const drainReplies = () => vi.advanceTimersByTimeAsync(0)

it('界面进程被杀后不再投递按键和运动帧，实体总停仍生效，界面恢复后接收新帧', async () => {
  const panel = await setupStopPanel()
  const { child, session, consoleId, contents } = panel
  panel.open('A', 'a', [7])
  await drainReplies()
  const motion = (seq: number) => child.emit('message', { type: 'motion', frame: { session, consoleId, seq } })
  contents.send.mockClear()
  contents.isCrashed = () => true
  panel.resetPanelRenderer()
  motion(1)
  motion(2)
  panel.key(true)
  await drainReplies()
  expect(allStopPlc).toHaveBeenCalledWith([{ deviceId: 7 }])
  expect(contents.send).not.toHaveBeenCalled()
  contents.isCrashed = () => false
  motion(3)
  expect(contents.send).toHaveBeenCalledOnce()
  expect(contents.send).toHaveBeenCalledWith(PANEL_CHANNELS.motion, expect.objectContaining({ seq: 3 }))
})

it('退出时先清灯，硬件服务退出前拦截重复退出和迟到的点灯请求，只恢复一次退出', async () => {
  const { child, session, event, channel, resetPanelRenderer } = await setupStopPanel()
  const { shutdownPanel } = await import('../electron/main/panel')
  const quit = { preventDefault: vi.fn() }
  resetPanelRenderer()
  shutdownPanel(quit)
  shutdownPanel(quit)
  channel('lights', true)(event, session, [{ control: 'A1', rgb: [1, 2, 3] }])
  expect(child.postMessage.mock.calls).toEqual([
    [{ type: 'lights', lamps: [] }],
    [{ type: 'shutdown' }],
  ])
  expect(quit.preventDefault).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(100)
  expect(electron.quit).not.toHaveBeenCalled()
  child.emit('exit', 0)
  await drainReplies()
  expect(electron.quit).toHaveBeenCalledOnce()
  shutdownPanel(quit)
  expect(quit.preventDefault).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(child.kill).not.toHaveBeenCalled()
  expect(electron.fork).toHaveBeenCalledOnce()
  expect(electron.quit).toHaveBeenCalledOnce()
})

it('硬件服务无响应时，最多等 500ms，迟到的退出通知不重复退场', async () => {
  const { child } = await setupStopPanel()
  const { shutdownPanel } = await import('../electron/main/panel')
  shutdownPanel({ preventDefault: vi.fn() })
  await vi.advanceTimersByTimeAsync(499)
  expect(child.kill).not.toHaveBeenCalled()
  expect(electron.quit).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(child.kill).toHaveBeenCalledOnce()
  child.emit('exit', 0)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(electron.quit).toHaveBeenCalledOnce()
  expect(electron.fork).toHaveBeenCalledOnce()
})

it('硬件 IPC 已断开也可退出，避免在当前退出事件中同步重入', async () => {
  const { child } = await setupStopPanel()
  child.postMessage.mockImplementation(() => { throw new Error('IPC closed') })
  const { shutdownPanel } = await import('../electron/main/panel')
  shutdownPanel({ preventDefault: vi.fn() })
  expect(child.kill).toHaveBeenCalledOnce()
  await Promise.resolve()
  expect(electron.quit).not.toHaveBeenCalled()
  await drainReplies()
  expect(electron.quit).toHaveBeenCalledOnce()
})

it('未启用按键板时直接退出', async () => {
  await setupStopPanel(false)
  const { shutdownPanel } = await import('../electron/main/panel')
  const quit = { preventDefault: vi.fn() }
  shutdownPanel(quit)
  expect(quit.preventDefault).not.toHaveBeenCalled()
  expect(electron.quit).not.toHaveBeenCalled()
})

it('本机离线也可校准灵敏度，仅接受当前主窗口在校准中提交的合法值', async () => {
  writeFileSync(sensitivityFile, 'invalid')
  const { event, child, channel, setStatus, resetPanelRenderer } = await setupStopPanel()
  const read = channel('getSensitivity')
  const write = channel('setSensitivity')
  const other = { ...event, senderFrame: {} }
  const value = { p: 10, r: 75, y: 100 }
  expect(electron.getPath).toHaveBeenCalledWith('userData')
  expect(read(event)).toEqual(DEFAULT_PANEL_SENSITIVITY)
  expect(() => read(other)).toThrow()
  expect(write(event, value)).toBe(false)
  setStatus('offline')
  channel('diagnostic', true)(event, true)
  expect(write(other, value)).toBe(false)
  for (const bad of [null, {}, { ...value, p: 0 }, { ...value, r: 56 }, { ...value, y: 105 }]) {
    expect(write(event, bad)).toBe(false)
  }
  expect(readFileSync(sensitivityFile, 'utf8')).toBe('invalid')
  expect(write(event, value)).toBe(true)
  expect(read(event)).toEqual(value)
  expect(JSON.parse(readFileSync(sensitivityFile, 'utf8'))).toEqual({ version: 2, ...value })
  expect(child.postMessage).toHaveBeenCalledWith({ type: 'sensitivity', value })
  resetPanelRenderer()
  expect(write(event, DEFAULT_PANEL_SENSITIVITY)).toBe(false)
})

it('启动时恢复本机灵敏度并转交首个硬件子进程', async () => {
  const value = { p: 15, r: 45, y: 70 }
  writeFileSync(sensitivityFile, JSON.stringify(value))
  const { event, channel, child } = await setupStopPanel()
  expect(channel('getSensitivity')(event)).toEqual(value)
  expect(child.postMessage).toHaveBeenCalledWith({ type: 'sensitivity', value })
})

it.each([
  ['旧版本文件里仍是旧默认 50% 的 P 按新默认 65% 恢复', { p: 50, r: 30, y: 50 }, { p: 65, r: 30, y: 50 }],
  ['带版本号的文件按保存值恢复', { version: 2, p: 50, r: 30, y: 50 }, { p: 50, r: 30, y: 50 }],
])('%s', async (_, saved, value) => {
  writeFileSync(sensitivityFile, JSON.stringify(saved))
  const { event, channel, child } = await setupStopPanel()
  expect(channel('getSensitivity')(event)).toEqual(value)
  expect(child.postMessage).toHaveBeenCalledWith({ type: 'sensitivity', value })
  channel('diagnostic', true)(event, true)
  expect(channel('setSensitivity')(event, value)).toBe(true)
  expect(JSON.parse(readFileSync(sensitivityFile, 'utf8'))).toEqual({ version: 2, ...value })
})

it('本机配置目录不可写时保留原采样倍率', async () => {
  writeFileSync(sensitivityFile, 'not a directory')
  electron.getPath.mockReturnValueOnce(sensitivityFile)
  const { event, channel, child } = await setupStopPanel()
  channel('diagnostic', true)(event, true)
  expect(channel('setSensitivity')(event, { p: 25, r: 40, y: 55 })).toBe(false)
  expect(channel('getSensitivity')(event)).toEqual(DEFAULT_PANEL_SENSITIVITY)
  expect(child.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'sensitivity' }))
})

it('非硬件模式不读取本机配置也不能提交灵敏度', async () => {
  const { event, channel } = await setupStopPanel(false)
  channel('diagnostic', true)(event, true)
  expect(() => channel('getSensitivity')(event)).toThrow()
  expect(channel('setSensitivity')(event, DEFAULT_PANEL_SENSITIVITY)).toBe(false)
  expect(electron.getPath).not.toHaveBeenCalled()
})

it.each(['锁定', '总停', '校准', '面板离线', '页面重载', '工程切换'])('%s 即中断当前实体点动并拒绝旧令牌', async reason => {
  const panel = await setupStopPanel()
  const { event, child, channel, session, consoleId } = panel
  panel.open('A', 'a', [8])
  jogModel.mockResolvedValue({ success: true })
  const lock = (value: number) => child.emit('message', { type: 'input', input: {
    type: value ? 'keydown' : 'keyup', control: 'KeyboardLock', value, session, consoleId,
  } })
  lock(0)
  const sample = (seq: number, enabled: boolean, p: number) => child.emit('message', { type: 'motion', frame: {
    seq, at: Date.now(), session, consoleId, values: [p, 0, 0], deltas: [0, 0],
    enabled: [enabled, false, false], stops: [false, false, false],
  } })
  sample(1, false, 0)
  sample(2, true, 0)
  sample(3, true, 100)
  const send = channel('jog')
  const start = { type: 'start', axis: 0, seq: 3, token: 'active', session, generation: panel.snapshot().stopGeneration,
    kind: 'model', ids: [42], modelRunDirections: { 42: 2 }, maxSpeed: 30, accelSeconds: 2, rangeProtect: false }
  expect(await send({ ...event, senderFrame: {} }, start)).toBe(false)
  expect(await send(event, { ...start, session: 0 })).toBe(false)
  expect(await send(event, start)).toBe(true)
  expect(jogModel).toHaveBeenCalledWith([expect.objectContaining({ deviceId: 42, direction: 1, velocity: 30 })], { timeoutMs: 1000 })
  if (reason === '锁定') lock(1)
  if (reason === '校准') channel('diagnostic', true)(event, true)
  if (reason === '面板离线') panel.setStatus('offline')
  if (reason === '总停') panel.key(true)
  if (reason === '页面重载') panel.resetPanelRenderer()
  if (reason === '工程切换') panel.open('B', 'b', [9])
  expect(jogModel).toHaveBeenLastCalledWith([expect.objectContaining({ deviceId: 42, direction: 0 })])
  sample(4, true, 100)
  expect(await send(event, { type: 'update', seq: 4, token: 'active' })).toBe(false)
  expect(jogModel).toHaveBeenCalledTimes(2)
})

function deferredAck() {
  let resolve!: (ack: { success: boolean }) => void
  const promise = new Promise<{ success: boolean }>(done => { resolve = done })
  return { resolve, promise }
}

it('实体总停只接收已校验的按下边沿，校准模式只报告键位', async () => {
  const panel = await setupStopPanel()
  panel.open('A', 'a', [7])
  await drainReplies()
  panel.setStatus('unverified')
  panel.key(true)
  expect(panel.contents.send.mock.calls.at(-1)?.[1]).toMatchObject({ control: 'StopAll', diagnosticOnly: true })
  panel.key(false)
  panel.setStatus('online')
  panel.channel('diagnostic', true)(panel.event, true)
  panel.key(true)
  expect(panel.contents.send.mock.calls.at(-1)?.[1]).toMatchObject({ control: 'StopAll', diagnosticOnly: true })
  panel.key(false)
  expect(allStopPlc).not.toHaveBeenCalled()
  panel.resetPanelRenderer()
  panel.key(true)
  panel.key(true)
  expect(allStopPlc).toHaveBeenCalledTimes(1)
  expect(allStopPlc).toHaveBeenCalledWith([{ deviceId: 7 }])
})

it.each([true, false])('实体总停立即发送，主控结果为 %s 时自动结束在途状态并保留一次性结果', async success => {
  const panel = await setupStopPanel()
  panel.open('A', 'a', [1])
  const scope = panel.channel('getStopScope')(panel.event)
  panel.channel('stopTargets', true)(panel.event, scope, [8, 7, 8])
  await drainReplies()
  const ack = deferredAck()
  allStopPlc.mockReturnValueOnce(ack.promise)
  const before = panel.panelMotionFence().generation
  panel.setMounted(false)
  panel.key(true)
  expect(allStopPlc).toHaveBeenCalledOnce()
  expect(allStopPlc).toHaveBeenCalledWith([{ deviceId: 8 }, { deviceId: 7 }])
  expect(panel.panelMotionFence()).toEqual({ blocked: true, generation: before + 1 })
  ack.resolve({ success })
  await drainReplies()
  expect(panel.panelMotionFence()).toEqual({ blocked: false, generation: before + 1 })

  panel.setMounted(true)
  const snapshot = panel.snapshot()
  expect(snapshot.stopBlocked).toBe(false)
  expect(snapshot.pendingStop).toMatchObject({ project: 'A' })
  expect(await panel.consume(snapshot.pendingStop.id)).toBe(success)
  expect(panel.snapshot().pendingStop).toBeUndefined()
  expect(await panel.consume(snapshot.pendingStop.id)).toBe(false)
  expect(allStopPlc).toHaveBeenCalledTimes(1)
})

it.each([true, false])('界面总停立即发送，主控结果为 %s 时自动结束在途状态', async success => {
  const panel = await setupStopPanel()
  panel.open('A', 'a', [9])
  await drainReplies()
  const ack = deferredAck()
  const send = vi.fn(() => ack.promise)
  const before = panel.panelMotionFence().generation
  const result = panel.sendFromScreen(send)
  expect(send).toHaveBeenCalledOnce()
  expect(panel.panelMotionFence()).toEqual({ blocked: true, generation: before + 1 })
  ack.resolve({ success })
  expect(await result).toEqual({ success })
  expect(panel.panelMotionFence()).toEqual({ blocked: false, generation: before + 1 })
  expect(panel.snapshot().pendingStop).toBeUndefined()
  expect(allStopPlc).not.toHaveBeenCalled()
})

it('窗口在状态推送时销毁也能立即总停，新窗口可以领取结果', async () => {
  const panel = await setupStopPanel()
  panel.open('A', 'a', [9])
  await drainReplies()
  panel.contents.send.mockImplementation(() => { throw new Error('Object has been destroyed') })
  panel.key(true)
  expect(allStopPlc.mock.calls).toEqual([[[{ deviceId: 9 }]]])
  await drainReplies()
  panel.resetPanelRenderer()
  expect(panel.snapshot().stopBlocked).toBe(false)
  expect(await panel.consume(panel.snapshot().pendingStop.id)).toBe(true)
})

it.each(['实体先回', '界面先回'])('同工程内实体与界面各发一次，在最后一个请求结束时恢复：%s', async order => {
  const panel = await setupStopPanel()
  panel.open('A', 'a', [9])
  await drainReplies()
  const physical = deferredAck()
  const screen = deferredAck()
  allStopPlc.mockReturnValueOnce(physical.promise)
  const before = panel.panelMotionFence().generation
  panel.key(true)
  const send = vi.fn(() => screen.promise)
  const result = panel.sendFromScreen(send)
  expect(allStopPlc).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledOnce()
  const inFlight = { blocked: true, generation: before + 2 }
  expect(panel.panelMotionFence()).toEqual(inFlight)
  const [first, last] = order === '实体先回' ? [physical, screen] : [screen, physical]
  first.resolve({ success: false })
  await drainReplies()
  expect(panel.panelMotionFence()).toEqual(inFlight)
  last.resolve({ success: true })
  await result
  await drainReplies()
  expect(panel.panelMotionFence()).toEqual({ ...inFlight, blocked: false })
})

it('总停传输报错时保留失败结果并结束在途状态', async () => {
  const panel = await setupStopPanel()
  panel.open('A', 'a', [9])
  await drainReplies()
  allStopPlc.mockRejectedValueOnce(new Error('连接中断'))
  panel.key(true)
  const physical = panel.snapshot().pendingStop
  await drainReplies()
  expect(panel.panelMotionFence().blocked).toBe(false)
  expect(await panel.consume(physical.id)).toBe(false)

  const send = vi.fn().mockRejectedValue(new Error('连接中断'))
  await expect(panel.sendFromScreen(send)).rejects.toThrow('连接中断')
  expect(send).toHaveBeenCalledOnce()
  expect(panel.panelMotionFence().blocked).toBe(false)
})

it('主进程没有工程主控清单时，实体键交给界面总停且不留下等待状态', async () => {
  const panel = await setupStopPanel()
  panel.open('A', 'a', [])
  await drainReplies()
  panel.key(true)
  expect(panel.contents.send.mock.calls.at(-1)?.[1]).toMatchObject({ type: 'keydown', control: 'StopAll' })
  expect(panel.contents.send.mock.calls.at(-1)?.[1].stopRequest).toBeUndefined()
  expect(allStopPlc).not.toHaveBeenCalled()
  expect(panel.panelMotionFence().blocked).toBe(false)
  expect(panel.snapshot().pendingStop).toBeUndefined()

  const ack = deferredAck()
  const send = vi.fn(() => ack.promise)
  const before = panel.panelMotionFence()
  const unrelated = panel.sendFromScreen(send, false)
  expect(panel.panelMotionFence()).toEqual(before)
  ack.resolve({ success: true })
  await unrelated
  expect(await panel.sendFromScreen(vi.fn().mockResolvedValue({ success: true }))).toEqual({ success: true })
  expect(panel.panelMotionFence().blocked).toBe(false)
})

it('渲染窗口等待期间重载，新窗口可接管同一次实体总停结果', async () => {
  const panel = await setupStopPanel()
  panel.open('A', 'a', [7])
  await drainReplies()
  const ack = deferredAck()
  allStopPlc.mockReturnValueOnce(ack.promise)
  panel.key(true)
  const request = panel.snapshot().pendingStop
  const stale = panel.consume(request.id)
  panel.resetPanelRenderer()
  ack.resolve({ success: true })
  expect(await stale).toBe(false)
  expect(panel.panelMotionFence().blocked).toBe(false)
  expect(panel.snapshot().pendingStop).toEqual(request)
  expect(await panel.consume(request.id)).toBe(true)
  expect(await panel.consume(request.id)).toBe(false)
  expect(allStopPlc).toHaveBeenCalledTimes(1)
})

it('实体总停连续按两次，各自立即发令，窗口稍后按请求号领取各自的主控结果', async () => {
  const panel = await setupStopPanel()
  panel.open('A', 'a', [7])
  await drainReplies()
  const first = deferredAck()
  const second = deferredAck()
  allStopPlc.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  panel.key(true)
  panel.key(false)
  panel.key(true)
  const presses = panel.contents.send.mock.calls.filter(([channel, input]) =>
    channel === PANEL_CHANNELS.input && input.control === 'StopAll' && input.type === 'keydown')
  const [firstId, secondId] = presses.map(([, input]) => input.stopRequest.id)
  expect(presses).toHaveLength(2)
  expect(firstId).not.toBe(secondId)
  expect(allStopPlc).toHaveBeenCalledTimes(2)
  second.resolve({ success: false })
  await drainReplies()
  expect(panel.panelMotionFence().blocked).toBe(true)
  first.resolve({ success: true })
  await drainReplies()
  expect(panel.panelMotionFence().blocked).toBe(false)
  expect(panel.snapshot().pendingStop.id).toBe(secondId)
  expect(await panel.consume(firstId)).toBe(true)
  expect(await panel.consume(firstId)).toBe(false)
  expect(panel.snapshot().pendingStop.id).toBe(secondId)
  expect(await panel.consume(secondId)).toBe(false)
  expect(panel.snapshot().pendingStop).toBeUndefined()
})

it('重载仅恢复最近一次实体总停；后一次界面总停接替快照', async () => {
  const panel = await setupStopPanel()
  panel.open('A', 'a', [9])
  await drainReplies()
  panel.key(true)
  const old = panel.snapshot().pendingStop
  panel.key(false)
  panel.key(true)
  const latest = panel.snapshot().pendingStop
  await drainReplies()
  panel.resetPanelRenderer()
  expect(await panel.consume(old.id)).toBe(false)
  expect(panel.snapshot().pendingStop).toEqual(latest)
  await panel.sendFromScreen(vi.fn().mockResolvedValue({ success: true }))
  panel.resetPanelRenderer()
  expect(panel.snapshot().pendingStop).toBeUndefined()
  expect(await panel.consume(latest.id)).toBe(false)
  expect(allStopPlc).toHaveBeenCalledTimes(2)
})

it('同名工程重新打开后，旧范围的名册与迟到的总停结果均不会污染新的总停', async () => {
  const panel = await setupStopPanel()
  panel.open('A', 'a1', [8])
  await drainReplies()
  const previousScope = panel.channel('getStopScope')(panel.event)
  const first = deferredAck()
  allStopPlc.mockReturnValueOnce(first.promise)
  panel.key(true)
  const previous = panel.snapshot().pendingStop
  panel.key(false)
  panel.open('A', 'a2', [65535])
  await drainReplies()
  expect(panel.snapshot().pendingStop).toBeUndefined()
  expect(panel.panelMotionFence().blocked).toBe(false)
  panel.channel('stopTargets', true)(panel.event, previousScope, [7])
  const second = deferredAck()
  allStopPlc.mockReturnValueOnce(second.promise)
  panel.key(true)
  const next = panel.snapshot().pendingStop
  expect(next.id).not.toBe(previous.id)
  expect(allStopPlc).toHaveBeenLastCalledWith([{ deviceId: 65535 }])
  first.resolve({ success: true })
  await drainReplies()
  expect(await panel.consume(previous.id)).toBe(false)
  expect(panel.snapshot().pendingStop).toEqual(next)
  expect(panel.panelMotionFence().blocked).toBe(true)
  second.resolve({ success: true })
  await drainReplies()
  expect(panel.panelMotionFence().blocked).toBe(false)
  expect(await panel.consume(next.id)).toBe(true)
})
