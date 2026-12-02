import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { WebSocketServer } from 'ws'
import { AxisDetailPolling } from '../electron/main/cSocket/axis-detail-polling'
import { AXIS_DETAIL_POLL_INTERVAL_MS, type AxisDetailFrame } from '../shared/csocket/axis-detail'
import type { CppAckResult } from '../shared/csocket/types'
import type { CppSocketClient } from '../electron/main/cSocket/client'
import { buildEnvelope } from '../shared/csocket/codec'

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '' },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: vi.fn() },
}))

const tick = () => vi.advanceTimersByTimeAsync(AXIS_DETAIL_POLL_INTERVAL_MS)
const diagnostic = (id: number) => ({ success: true, data: [{ deviceId: id, motorPhaseCurrent: 4.2 }] })
const pushFor = (id: number) => buildEnvelope({
  OptCmd: 'Info|axis', addr: '0x0031', params: [], result: diagnostic(id),
})

describe('按详情选择采集', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('每次只通过 0x0031 读取当前一台；全场基础帧仍走原有地址和协议', async () => {
    const { CsocketApiService } = await import('../electron/main/cSocket/api')
    let receive!: (msg: unknown) => void
    const send = vi.fn(async () => ({ ok: true, data: diagnostic(7) }))
    const api = new CsocketApiService({
      getStatus: () => ({ state: 'connected' }),
      onMessage: (fn: typeof receive) => { receive = fn },
      onStatus: () => {},
      send,
    } as unknown as CppSocketClient)
    const deliver = vi.fn()
    api.wireClientEvents()
    api.configure({ projectId: 'current', userName: 'operator' })
    api.setAxisDetailSelection(1, [7], [7], deliver)
    const frame = { OptCmd: 'Info|axis', result: { success: true, data: [
      { deviceId: 7, actualSpeed: 0 }, { deviceId: 200, actualSpeed: 1 },
    ] } }
    receive(frame)
    receive(frame)
    await tick()
    expect(send).toHaveBeenCalledOnce()
    expect(send).toHaveBeenCalledWith({
      OptCmd: 'Information|readAxisDiagnosticsPolling', addr: '0x0031',
      params: [{ deviceId: 7 }], projectId: 'current', userName: 'operator',
    }, { timeoutMs: 800 })
    await tick()
    expect(deliver.mock.calls.map(([event]) => [event.source, event.data])).toEqual([
      ['base', [{ deviceId: 7, actualSpeed: 0 }]], ['base', [{ deviceId: 7, actualSpeed: 0 }]],
      ['diagnostic', diagnostic(7).data],
    ])
  })

  it('同一轴跨窗口只请求一次，基础包覆盖所有选中轴，静止数据照常发送', async () => {
    const read = vi.fn(async (id: number) => diagnostic(id))
    const polling = new AxisDetailPolling(read)
    const first = vi.fn()
    const second = vi.fn()
    polling.setConnected(true)
    polling.setSelection(1, [1, 2], [1], first)
    polling.setSelection(2, [1, 3], [1, 3, 999], second)

    const base = { success: true, data: [1, 2, 3].map(deviceId => ({ deviceId, actualSpeed: 0 })) }
    polling.ingestBase(base)
    await tick()
    polling.ingestBase(base)
    await tick()
    expect(read.mock.calls).toEqual([[1], [3]])
    const frames = first.mock.calls.map(([f]) => f as AxisDetailFrame)
    expect(frames.map(f => [f.source, f.data.map(d => d.deviceId)])).toEqual([
      ['base', [1, 2]], ['base', [1, 2]], ['diagnostic', [1]],
    ])
    expect(frames[1].receivedAt).toBeGreaterThan(frames[0].receivedAt)
    await tick()
    expect(second.mock.calls.at(-1)?.[0].data).toEqual(diagnostic(3).data)
    polling.setSelection(1, [], [], first)
    polling.setSelection(2, [], [], second)
    await tick()
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('仅有异步上报也每个周期轮转；迟到的 ACK 不占用或释放下一台轴的请求', async () => {
    const pending: Array<(ack: CppAckResult) => void> = []
    const read = vi.fn((_: number) => new Promise<CppAckResult>(resolve => { pending.push(resolve) }))
    const polling = new AxisDetailPolling(read)
    const deliver = vi.fn()
    polling.setConnected(true)
    polling.setSelection(1, [1, 2, 3, 4], [1, 2, 3, 4], deliver)
    await tick()
    polling.ingestDiagnosticPush(pushFor(1))
    await tick()
    expect(read.mock.calls).toEqual([[1], [2]])
    pending[0](diagnostic(1))
    await tick()
    expect(read.mock.calls).toEqual([[1], [2]])
    for (const id of [2, 3, 4]) {
      polling.ingestDiagnosticPush(pushFor(id))
      await tick()
    }
    expect(read.mock.calls).toEqual([[1], [2], [3], [4], [1]])
    expect(deliver.mock.calls.map(([f]) => f.data[0].deviceId)).toEqual([1, 2, 3, 4])
    polling.setSelection(1, [], [], deliver)
    await tick()
    expect(read).toHaveBeenCalledTimes(5)
  })

  it('兼容 ACK 先到的实现，同轮独立上报优先，连续相同读数各保留一次', async () => {
    const polling = new AxisDetailPolling(async id => diagnostic(id))
    const deliver = vi.fn()
    polling.setConnected(true)
    polling.setSelection(1, [1], [1], deliver)
    await tick()
    polling.ingestDiagnosticPush(pushFor(1))
    polling.ingestDiagnosticPush(pushFor(1))
    await tick()
    expect(deliver).toHaveBeenCalledTimes(2)
    const ackAt = Date.now()
    await tick()
    expect(deliver).toHaveBeenCalledTimes(3)
    expect(deliver.mock.lastCall?.[0]).toEqual({ source: 'diagnostic', receivedAt: ackAt, data: diagnostic(1).data })
  })

  it('模拟 C++ 经 WebSocket 独立上报，与请求不同的消息 ID 仍按轴分流；随后的 ACK 不重复采样', async () => {
    vi.useRealTimers()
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
      const [socket] = await peer
      api.configure({ projectId: 'new' })
      api.setAxisDetailSelection(1, [7, 8], [7], f => frames.push(f))
      const [raw] = await once(socket, 'message')
      const query = JSON.parse(raw.toString())
      const send = (OptCmd: string, addr: string, data: unknown[], overrides = {}) =>
        socket.send(JSON.stringify(buildEnvelope({ OptCmd, addr, params: [], projectId: 'new', result: { success: true, data }, ...overrides })))
      const sample = { deviceId: 7, motorPhaseCurrent: 4.2 }
      send('Info|axis', '0x0031', [sample], { projectId: 'old' })
      send('Info|axis', '0x0031', [sample, { ...sample, deviceId: 8 }, { ...sample, deviceId: 9 }])
      send('Info|axisExtended', '', [sample])
      send('Info|log', '', [sample])
      send('Info|unknown', '', [{ ...sample, modelStatus: 2 }])
      send('Info|axisExtended', '', [])
      send(query.OptCmd, query.addr, [sample], { messageId: query.messageId })
      send('Info|axis', '0x0031', [])
      const extendedBase = [
        { deviceId: 7, actualPosition: 12, commandSpeed: 1 },
        { deviceId: 8, axisStatus: 2 },
      ]
      send('Info|axis', '', extendedBase)
      send('Info|axis', '0x0030', [{ deviceId: 8, actualPosition: 20 }])
      await vi.waitFor(() => expect(frames.at(-1)?.data[0]?.actualPosition).toBe(20))
      expect(frames.map(f => [f.source, f.data])).toEqual([
        ['diagnostic', [sample]], ['diagnostic', [sample]], ['diagnostic', []],
        ['base', extendedBase],
        ['base', [{ deviceId: 8, actualPosition: 20 }]],
      ])
      expect(api.getAxisInfoSnapshot().data).toEqual([extendedBase[0], { deviceId: 8, axisStatus: 2, actualPosition: 20 }])
      api.setAxisDetailSelection(1, [], [], () => {})
    } finally {
      await client.disconnect()
      for (const socket of server.clients) socket.terminate()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  it('重选相同轴号和重连时，迟到推送与迟到空包均不能清除或写入新一轮读数', async () => {
    const polling = new AxisDetailPolling(async () => ({ success: true }))
    const deliver = vi.fn()
    polling.setConnected(true)
    polling.setSelection(1, [7], [7], deliver)
    const prior = Date.now()
    const push = (timestamp: number, data = diagnostic(7).data) => polling.ingestDiagnosticPush(
      buildEnvelope({ OptCmd: 'Info|axis', addr: '0x0031', params: [], timestamp, result: { success: true, data } }),
    )
    polling.setSelection(1, [], [], deliver)
    await tick()
    polling.setSelection(1, [7], [7], deliver)
    push(prior)
    push(prior, [])
    expect(deliver).not.toHaveBeenCalled()
    push(Date.now())
    expect(deliver).toHaveBeenCalledOnce()
    const beforeReconnect = Date.now()
    polling.setConnected(false)
    await tick()
    polling.setConnected(true)
    deliver.mockClear()
    push(beforeReconnect)
    expect(deliver).not.toHaveBeenCalled()
    push(Date.now())
    expect(deliver).toHaveBeenCalledOnce()
  })

  it('只有一个在途请求，换轴后重选同一编号也丢弃旧回包', async () => {
    const pending: Array<(ack: CppAckResult) => void> = []
    const read = vi.fn((_: number) => new Promise<CppAckResult>(resolve => { pending.push(resolve) }))
    const polling = new AxisDetailPolling(read)
    const deliver = vi.fn()
    polling.setConnected(true)
    polling.setSelection(1, [4, 5], [4, 5], deliver)
    await tick()
    polling.setSelection(1, [5], [5], deliver)
    polling.setSelection(1, [4, 5], [4, 5], deliver)
    await tick()
    expect(read.mock.calls).toEqual([[4], [5]])
    pending[0](diagnostic(4))
    await tick()
    expect(deliver).not.toHaveBeenCalled()
    expect(read.mock.calls).toEqual([[4], [5]])
    pending[1](diagnostic(4))
    await tick()
    expect(deliver).not.toHaveBeenCalled()
    expect(read.mock.calls).toEqual([[4], [5], [4]])
  })

  it('单轴超时继续下一台；掉线清空两路，重连恢复，切换工程释放全部选择', async () => {
    const read = vi.fn(async (id: number) => diagnostic(id)).mockRejectedValueOnce(new Error('timeout'))
    const polling = new AxisDetailPolling(read)
    const deliver = vi.fn()
    polling.setSelection(1, [1, 2], [1, 2], deliver)
    await tick()
    expect(read).not.toHaveBeenCalled()
    polling.setConnected(true)
    await tick()
    await tick()
    await tick()
    expect(deliver.mock.calls.map(([f]) => f.data)).toEqual([diagnostic(2).data])
    polling.setConnected(false)
    expect(deliver.mock.calls.slice(-2).map(([f]) => [f.source, f.data])).toEqual([
      ['base', []], ['diagnostic', []],
    ])
    await tick()
    expect(read).toHaveBeenCalledTimes(3)
    polling.setConnected(true)
    await tick()
    polling.resetProject()
    await tick()
    expect(read.mock.calls).toEqual([[1], [2], [1], [2]])
  })
})
