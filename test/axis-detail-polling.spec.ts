import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { describe, expect, it, vi } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import { AxisDetailBaseSubscriptions } from '../electron/main/cSocket/axis-detail-base-subscriptions'
import type { AxisDetailFrame } from '../shared/csocket/axis-detail'
import { buildEnvelope, parseEnvelope } from '../shared/csocket/codec'
import type { CppSocketClient } from '../electron/main/cSocket/client'

const { handlers } = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => unknown>() }))
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '' },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler) },
  ipcRenderer: { invoke: (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args) },
}))

describe('按详情选择采集', () => {
  it('前端一次查询多轴，按消息 ID 返回独立 ACK；基础订阅不触发请求也不接收诊断推送', async () => {
    const { CsocketApiService } = await import('../electron/main/cSocket/api')
    const { CppSocketClient } = await import('../electron/main/cSocket/client')
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    await once(server, 'listening')
    const peer = once(server, 'connection')
    const client = new CppSocketClient()
    const api = new CsocketApiService(client)
    api.wireClientEvents()
    const frames: AxisDetailFrame[] = []
    try {
      await client.connect('ws://127.0.0.1:' + (server.address() as AddressInfo).port)
      const [socket] = await peer as [WebSocket, ...unknown[]]
      const received: string[] = []
      socket.on('message', raw => received.push(raw.toString()))
      api.configure({ projectId: 'current', userName: 'operator' })
      api.setAxisDetailSelection(1, [7, 8], frame => frames.push(frame))

      const incoming = once(socket, 'message')
      const response = api.readAxisDiagnosticsPolling([7, 8, 7, -1, 0, 65536, 8.5].map(deviceId => ({ deviceId })))
      const [raw] = await incoming
      const query = parseEnvelope(raw.toString())
      expect(query).toMatchObject({
        OptCmd: 'Info|readAxisDiagnosticsPolling', addr: '0x0031', params: [{ deviceId: 7 }, { deviceId: 8 }],
        projectId: 'current', userName: 'operator',
      })
      expect(query.messageId).toBeTruthy()
      const strayResult = { success: true, data: [{ deviceId: 7, motorPhaseCurrent: 100 }] }
      socket.send(JSON.stringify({ ...query, messageId: 'another-message-id', result: strayResult }))
      socket.send(JSON.stringify(buildEnvelope({
        OptCmd: 'Info|axis', addr: '0x0031', params: [], result: strayResult,
      })))
      const base = [
        { deviceId: 7, actualPosition: 12, commandSpeed: 1 }, { deviceId: 8, axisStatus: 2 }, { deviceId: 9, axisStatus: 2 },
      ]
      socket.send(JSON.stringify(buildEnvelope({
        OptCmd: 'Info|axis', addr: '', params: [], result: { success: true, data: base },
      })))
      socket.send(JSON.stringify({ ...query, result: { success: true, data: [
        { deviceId: 8, motorPhaseCurrent: 4.2, ioInputState: 0xffffffff, ioOutputState: 0, axisStatus: 2 },
        { deviceId: 7, motorPhaseCurrent: 0, dcBusVoltage: 510, driveStatusWord: -1, controlBusVoltage: '24' },
        { deviceId: 7, ethercatNetworkLinkState: 65536 }, { deviceId: 9, motorPhaseCurrent: 100 },
      ] } }))
      expect((await response).data).toEqual([
        { deviceId: 8, motorPhaseCurrent: 4.2, ioInputState: 0xffffffff, ioOutputState: 0 },
        { deviceId: 7, motorPhaseCurrent: 0, dcBusVoltage: 510 },
      ])
      expect(frames.map(frame => [frame.source, frame.data])).toEqual([['base', base.slice(0, 2)]])
      expect(api.getAxisInfoSnapshot().data).toEqual(base)
      expect(received).toHaveLength(1)
    } finally {
      api.setAxisDetailSelection(1, [], () => {})
      await client.disconnect()
      for (const socket of server.clients) socket.terminate()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  it('空选择不发包；失败或没有数据的 ACK 保留失败原因且不更新基础流', async () => {
    const { CsocketApiService } = await import('../electron/main/cSocket/api')
    const send = vi.fn()
      .mockResolvedValueOnce({ ok: true, data: { success: false, code: 'NO_AXIS', data: [{ deviceId: 7, motorPhaseCurrent: 4 }] } })
      .mockResolvedValueOnce({ ok: true, data: { success: true } })
    const api = new CsocketApiService({ send } as unknown as CppSocketClient)
    const deliver = vi.fn()
    api.setAxisDetailSelection(1, [7], deliver)
    expect(await api.readAxisDiagnosticsPolling([])).toEqual({ success: true, data: [] })
    expect(await api.readAxisDiagnosticsPolling([0, NaN, 65536].map(deviceId => ({ deviceId })))).toEqual({ success: true, data: [] })
    expect(send).not.toHaveBeenCalled()
    expect(await api.readAxisDiagnosticsPolling([{ deviceId: 7 }])).toMatchObject({ success: false, code: 'NO_AXIS', data: [] })
    expect(await api.readAxisDiagnosticsPolling([{ deviceId: 7 }])).toEqual({ success: true, data: [] })
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ params: [{ deviceId: 7 }] }), { timeoutMs: 800 })
    expect(deliver).not.toHaveBeenCalled()
  })

  it('从 preload 经 IPC 传入发送选项，缺省使用 800 毫秒并允许调用方覆盖', async () => {
    const { CsocketApiService } = await import('../electron/main/cSocket/api')
    const { registerCppSocketIpc } = await import('../electron/main/cSocket/ipc')
    const { createCsocketApi } = await import('../electron/preload/csocket-api')
    const items = [{ deviceId: 8 }, { deviceId: 7 }]
    const reply = { success: true, data: [{ deviceId: 7, motorPhaseCurrent: 0 }] }
    const send = vi.fn().mockResolvedValue({ ok: true, data: reply })
    const service = new CsocketApiService({
      send, getStatus: () => ({ state: 'connected' }), onMessage: vi.fn(), onStatus: vi.fn(),
    } as unknown as CppSocketClient)
    service.configure({ projectId: 'stage', userName: 'operator' })
    registerCppSocketIpc(service)
    const api = createCsocketApi()
    const opts = { waitAck: true, projectId: false, userName: false, paramHeard: [{ deviceId: 8 }] }
    await expect(api.readAxisDiagnosticsPolling(items, opts)).resolves.toEqual(reply)
    const envelope = {
      OptCmd: 'Info|readAxisDiagnosticsPolling', addr: '0x0031', params: items,
      projectId: undefined, userName: undefined, paramHeard: opts.paramHeard,
    }
    expect(send).toHaveBeenLastCalledWith(envelope, { ...opts, timeoutMs: 800 })
    const custom = { ...opts, timeoutMs: 1500 }
    await expect(api.readAxisDiagnosticsPolling(items, custom)).resolves.toEqual(reply)
    expect(send).toHaveBeenLastCalledWith(envelope, custom)
  })

  it('多个窗口按所选设备接收基础样本，静止值仍上报；掉线、换工程和关闭时清理', () => {
    const samples = new AxisDetailBaseSubscriptions()
    const first = vi.fn()
    const second = vi.fn()
    const frame = { success: true, data: [1, 2, 3].map(deviceId => ({ deviceId, actualSpeed: 0 })) }
    samples.setSelection(1, new Set([1, 2]), first)
    samples.setSelection(2, new Set([2, 3]), second)
    samples.ingest(frame)
    expect(first).not.toHaveBeenCalled()
    samples.setConnected(true)
    samples.ingest(frame)
    samples.ingest(frame)
    expect(first.mock.calls.map(([f]) => f.data)).toEqual([frame.data.slice(0, 2), frame.data.slice(0, 2)])
    expect(second.mock.calls.map(([f]) => f.data)).toEqual([frame.data.slice(1), frame.data.slice(1)])
    samples.setSelection(1, new Set(), first)
    samples.setConnected(false)
    expect(second.mock.lastCall?.[0]).toMatchObject({ source: 'base', data: [] })
    samples.ingest(frame)
    samples.setConnected(true)
    samples.ingest(frame)
    samples.resetProject()
    samples.ingest(frame)
    expect(first).toHaveBeenCalledTimes(2)
    expect(second).toHaveBeenCalledTimes(5)
    expect(second.mock.lastCall?.[0]).toMatchObject({ source: 'base', data: [] })
  })
})
