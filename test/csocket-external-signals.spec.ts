import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildEnvelope, parseEnvelope } from '../shared/csocket/codec'
import type { CppEnvelope } from '../shared/csocket/types'
import type { SignalRuleSet } from '../shared/external-signals'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
const renderer = new EventEmitter()
const otherWindows: unknown[] = []
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '' },
  BrowserWindow: { getAllWindows: () => [...otherWindows, { isDestroyed: () => false, webContents: {
    isDestroyed: () => false, isCrashed: () => false,
    send: (channel: string, value: unknown) => renderer.emit(channel, {}, value),
  } }] },
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler) },
  ipcRenderer: Object.assign(renderer, {
    invoke: async (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args),
  }),
}))

let socket: Socket
class Socket extends EventEmitter {
  readyState = 1
  sent: CppEnvelope[] = []
  constructor() {
    super()
    socket = this
    queueMicrotask(() => this.emit('open'))
  }
  send(text: string) { this.sent.push(parseEnvelope(text)) }
  close() { this.readyState = 3 }
  push(OptCmd: string, data: unknown[], header: Partial<CppEnvelope> = {}) {
    this.emit('message', JSON.stringify(buildEnvelope({ OptCmd, addr: '', params: [], result: { success: true, data }, ...header })))
  }
}
vi.mock('ws', () => ({ default: Socket }))

const { CppSocketClient } = await import('../electron/main/cSocket/client')
const { CsocketApiService } = await import('../electron/main/cSocket/api')
const { registerCppSocketIpc } = await import('../electron/main/cSocket/ipc')
const { createCsocketApi } = await import('../electron/preload/csocket-api')
const client = new CppSocketClient()
const service = new CsocketApiService(client)
registerCppSocketIpc(service)
service.configure({ projectId: 'show-1' })
const api = createCsocketApi()
const frame = { timecode: '01:57:00:03', fps: 24 }
const set: SignalRuleSet = {
  ruleSetId: 'set-42', rules: [{ ruleId: 1, type: 'timecode', enabled: true, condition: frame }],
}

beforeEach(async () => { await client.connect('ws://test') })
afterEach(async () => {
  otherWindows.length = 0
  renderer.removeAllListeners()
  await client.disconnect()
  vi.restoreAllMocks()
})

describe('外部信号 WebSocket 与渲染端 IPC', () => {
  it('跳过已关闭、销毁和崩溃的窗口，其他窗口持续接收，恢复后只收到新消息', () => {
    const send = vi.fn()
    let crashed = true
    const read = vi.fn()
    api.onTimecode(read)
    otherWindows.push(
      { isDestroyed: () => true },
      { isDestroyed: () => false, webContents: { isDestroyed: () => true, send } },
      { isDestroyed: () => false, webContents: { isDestroyed: () => false, isCrashed: () => crashed, send } },
    )
    socket.push('Info|timecode', [frame])
    expect(send).not.toHaveBeenCalled()
    expect(read).toHaveBeenCalledWith(frame)
    crashed = false
    socket.push('Info|timecode', [frame])
    expect(send).toHaveBeenCalledOnce()
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('全量设置和清空都等待同批次 ACK，保留传输失败原因', async () => {
    for (const rules of [set, { ruleSetId: 'empty', rules: [] }]) {
      const pending = api.setSignalRules(rules)
      const request = socket.sent.at(-1)!
      expect(request).toMatchObject({ OptCmd: 'Signal|setRules', projectId: 'show-1', addr: '', params: [rules] })
      socket.push(request.OptCmd, [{ ruleSetId: rules.ruleSetId }], { messageId: request.messageId })
      await expect(pending).resolves.toEqual({ success: true, data: [{ ruleSetId: rules.ruleSetId }] })
    }
    for (const data of [[], [{ ruleSetId: 'old' }], [{ ruleSetId: set.ruleSetId }, { ruleSetId: 'old' }]]) {
      const pending = api.setSignalRules(set)
      socket.push('Signal|setRules', data, { messageId: socket.sent.at(-1)!.messageId })
      await expect(pending).resolves.toMatchObject({ success: false, code: 'INVALID_RULE_ACK' })
    }
    await client.disconnect()
    await expect(api.setSignalRules(set)).resolves.toMatchObject({ success: false, code: 'NOT_CONNECTED' })
  })

  it('过滤错误规则和通知，保留合法命中的工程、批次、时间与消息编号', async () => {
    const trigger = vi.fn()
    const off = api.onSignalTrigger(trigger)
    const header = { messageId: 'evt-501', timestamp: 1797600001200, projectId: 'show-1' }
    for (const ruleId of [0, 65536, 1.5, '1']) {
      const bad = { ...set, rules: [{ ...set.rules[0], ruleId }] }
      await expect(api.setSignalRules(bad as SignalRuleSet)).resolves.toMatchObject({ success: false })
      socket.push('Info|signalTrigger', [{ ruleSetId: set.ruleSetId, ruleId }], header)
    }
    expect(socket.sent).toEqual([])
    const hit = { ruleSetId: set.ruleSetId, ruleId: 65535 }
    socket.push('Info|signalTrigger', [hit], header)
    off()
    socket.push('Info|signalTrigger', [hit])
    expect(trigger.mock.calls).toEqual([[{ ...header, ...hit }]])
  })

  it('接收 C++ 带 userData 的独立时码，只向界面传递时码和帧率', () => {
    const read = vi.fn()
    const off = api.onTimecode(read)
    const sample = { fps: 24, timecode: '23:01:50:15', userData: 0 }
    socket.emit('message', JSON.stringify({
      OptAddr: '0x0000', OptCmd: 'Info|timecode', messageId: '{50502a77-0589-468e-8d74-ff2037d830d6}',
      result: { code: 0, data: [sample], message: '', success: true },
      timestamp: 1797992599466, version: 1,
    }))
    socket.push('Info|timecode', [{ ...sample, timecode: '23:01:50:16', userData: 42 }])
    socket.push('Info|timecode', [{ ...sample, timecode: '23:01:50:24' }])
    off()
    expect(read.mock.calls).toEqual([
      [{ timecode: '23:01:50:15', fps: 24 }],
      [{ timecode: '23:01:50:16', fps: 24 }],
      [null],
    ])
  })

  it('下发时码规则时仍拒绝附带的 userData', async () => {
    const condition = { ...frame, userData: 0 }
    const rules: SignalRuleSet = {
      ruleSetId: 'set-43', rules: [{ ruleId: 1, type: 'timecode', enabled: true, condition }],
    }
    await expect(api.setSignalRules(rules)).resolves.toMatchObject({ success: false })
    expect(socket.sent).toEqual([])
  })

  it('时码独立于校时和规则，保留重复、倒放和丢帧格式，越界或失锁清空', () => {
    const read = vi.fn()
    const clock = vi.fn()
    const off = api.onTimecode(read)
    api.onClockSync(clock)
    const before = { ...frame, timecode: '01:57:00:02' }
    const drop = { timecode: '01:57:00;03', fps: 29.97 }
    socket.push('Info|clockSync', [{ timestamp: 12 }])
    for (const sample of [frame, frame, before, drop, { ...frame, timecode: '01:57:00:24' }]) {
      socket.push('Info|timecode', [sample])
    }
    socket.push('Info|timecode', [])
    off()
    socket.push('Info|timecode', [frame])
    expect(read.mock.calls).toEqual([[frame], [frame], [before], [drop], [null], [null]])
    expect(clock).toHaveBeenCalledOnce()
  })

  it('只在连接状态变化时通知，重连前清空时码', async () => {
    const connection = vi.fn()
    const read = vi.fn()
    const off = api.onSignalConnection(connection)
    api.onTimecode(read)
    expect(await api.getSignalConnected()).toBe(true)
    socket.emit('error', new Error('仍处于连接状态'))
    socket.emit('close')
    expect(await api.getSignalConnected()).toBe(false)
    await client.connect('ws://test')
    expect(connection.mock.calls).toEqual([[false], [true]])
    off()
    await client.disconnect()
    expect(connection).toHaveBeenCalledTimes(2)
    expect(read.mock.calls).toEqual([[null], [null]])
  })

  it('逐帧发送 512 个完整通道，不等应答、不打印、不经过渲染进程', () => {
    const log = vi.spyOn(console, 'log')
    const send = vi.spyOn(client, 'send')
    const packet = new Uint8Array(513)
    packet[0] = 0xcc
    packet[512] = 13
    service.sendPanelDmx(packet.subarray(1))
    for (const value of [0, 255, 0]) {
      packet[12] = value
      service.sendPanelDmx(packet)
    }
    service.sendPanelDmx(null)
    expect(send.mock.calls.map(([, opts]) => opts?.waitAck)).toEqual([false, false, false, false])
    expect(new Set(socket.sent.map(s => s.messageId)).size).toBe(4)
    expect(socket.sent.map(s => s.params)).toEqual([...[0, 255, 0].map(value => {
      const channels = Array(512).fill(0)
      channels[11] = value
      channels[511] = 13
      return [{ startCode: 0xcc, channels }]
    }), []])
    expect(socket.sent.every(s => s.OptCmd === 'Signal|dmx512' && s.addr === '')).toBe(true)
    expect(log).not.toHaveBeenCalled()
    expect(api).not.toHaveProperty('sendPanelDmx')
  })
})
