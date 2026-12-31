import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { PanelSession } from '../electron/hardware-service/session'
import { PANEL_CHANNELS, type PanelWorkerMessage } from '../shared/panel/types'

const child = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: vi.fn() })
const ipc = { on: vi.fn(), handle: vi.fn() }
const listen = vi.fn()
const dmx = vi.fn()
vi.mock('electron', () => ({
  app: { getPath: () => '' }, ipcMain: ipc, utilityProcess: { fork: () => child },
}))
vi.mock('../electron/main/auth', () => ({ mayMaintainPanelFirmware: vi.fn() }))
vi.mock('../electron/main/project/service', () => ({
  onCurrentProjectChange: listen, getCurrentProjectName: () => 'A',
  readProjectDocument: async () => ({ meta: { id: 'a' }, setup: { plcs: [] } }),
}))
vi.mock('../electron/main/cSocket', () => ({ getCsocketApiService: () => ({ sendPanelDmx: dmx }) }))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

it('按键板认证和首次按键同步后逐帧交付 DMX，重复值也保留，DMX 不能给按键会话续期', () => {
  const messages: PanelWorkerMessage[] = []
  const send = vi.fn()
  const profile = { algorithm: 'sha256', digest: 'binary', challenge: 'digits8', secret: 'test-only' } as const
  const session = new PanelSession('desk', 1, profile, {
    send, publish: message => messages.push(message), disconnect: vi.fn(),
  })
  const packet = Buffer.alloc(513)
  const input = Buffer.alloc(256)
  input[0] = 2
  input[253] = 17
  session.start(0)
  session.receive(packet, 1)
  const digest = createHash('sha256').update(send.mock.calls[0][0].subarray(6)).update(profile.secret).digest()
  session.receive(Buffer.concat([Buffer.from([6]), digest]), 2)
  session.receive(packet, 3)
  session.receive(input, 4)
  session.receive(Buffer.alloc(512), 5)
  session.receive(Buffer.alloc(514), 6)
  for (const [index, value] of [0, 255, 255, 0].entries()) {
    packet[12] = value
    session.receive(packet, 7 + index)
  }
  session.receive(packet, 2504)
  const frames = messages.filter(m => m.type === 'dmx')
  expect(frames.map(m => [m.seq, m.packet[12]])).toEqual([[1, 0], [2, 255], [3, 255], [4, 0]])
  expect(messages.at(-1)).toMatchObject({ type: 'status', status: { state: 'offline' } })
})

it('只直转当前在线会话的合法帧，锁定、诊断、切换会话或离线立即清空基准', async () => {
  vi.useFakeTimers()
  vi.stubEnv('IS_HARDWARE', 'true')
  vi.stubEnv('APP_ROOT', 'test')
  const { registerPanelHandlers } = await import('../electron/main/panel')
  const url = 'http://127.0.0.1:58923/'
  const contents = { mainFrame: {}, getURL: () => url, isDestroyed: () => false, isCrashed: () => false, send: vi.fn() }
  const event = { sender: contents, senderFrame: contents.mainFrame }
  const manager = registerPanelHandlers(() => ({ isDestroyed: () => false, webContents: contents }) as never, () => url, () => ({}))
  const diagnostic = ipc.on.mock.calls.find(([key]) => key === PANEL_CHANNELS.diagnostic)![1]
  const { session, consoleId } = manager.status
  const emit = (message: PanelWorkerMessage) => child.emit('message', message)
  const online = (id: number) => emit({ type: 'status', status: { state: 'online', consoleId, session: id } })
  const lock = (value: number) => emit({ type: 'input', input: {
    type: value ? 'keydown' : 'keyup', control: 'KeyboardLock', session: manager.status.session, consoleId, value,
  } })
  const packet = new Uint8Array(513)
  const sample = { type: 'dmx', packet, session, consoleId, seq: 1 } as const
  emit(sample)
  online(session)
  emit(sample)
  lock(0)
  emit({ ...sample, seq: 2 })
  listen.mock.calls[0][0]({ name: 'A', id: 'a' })
  emit({ ...sample, session: session - 1, seq: 3 })
  emit({ ...sample, consoleId: 'other', seq: 3 })
  emit({ ...sample, packet: new Uint8Array(512), seq: 3 })
  expect(dmx).not.toHaveBeenCalled()
  contents.send.mockClear()
  emit({ ...sample, seq: 3 })
  emit({ ...sample, seq: 3 })
  emit({ ...sample, seq: 2 })
  expect(contents.send).not.toHaveBeenCalled()
  lock(1)
  emit({ ...sample, seq: 4 })
  lock(0)
  emit({ ...sample, seq: 5 })
  diagnostic(event, true)
  emit({ ...sample, seq: 6 })
  diagnostic(event, false)
  emit({ ...sample, seq: 7 })
  online(session + 1)
  lock(0)
  emit({ ...sample, seq: 8 })
  emit({ ...sample, session: session + 1 })
  emit({ type: 'status', status: { state: 'offline', consoleId, session: session + 1 } })
  expect(dmx.mock.calls).toEqual([[packet], [null], [packet], [null], [packet], [null], [packet], [null]])
  manager.stop()
  child.emit('exit', 0)
})
