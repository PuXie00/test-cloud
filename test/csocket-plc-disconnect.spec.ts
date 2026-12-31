import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CSOCKET_CHANNELS } from '../shared/csocket/channels'
import { isDeviceOwners } from '../shared/csocket/device-owners'
import type { BuildEnvelopeInput, CppAckResult, CppEnvelope, CsocketResult } from '../shared/csocket/types'

const { windowSend } = vi.hoisted(() => ({ windowSend: vi.fn() }))
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '' },
  BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents: {
    isDestroyed: () => false, isCrashed: () => false, send: windowSend,
  } }] },
  ipcMain: { handle: vi.fn() },
}))

const { CsocketApiService } = await import('../electron/main/cSocket/api')
const { CppSocketClient } = await import('../electron/main/cSocket/client')

const createApi = () => {
  const sent: BuildEnvelopeInput[] = []
  const acks: ((ack: CppAckResult) => void)[] = []
  const listeners = new Set<(event: CppEnvelope) => void>()
  const client = {
    waitConnected: vi.fn(async () => true),
    send: vi.fn((input: BuildEnvelopeInput): Promise<CsocketResult<CppAckResult>> => {
      sent.push(input)
      return new Promise((resolve) => acks.push((data) => resolve({ ok: true, data })))
    }),
    onMessage: (listener: (event: CppEnvelope) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    onStatus: () => () => true,
    getStatus: () => ({ state: 'connected' as const }),
  }
  const api = new CsocketApiService(client as unknown as InstanceType<typeof CppSocketClient>)
  api.wireClientEvents()
  const push = (OptCmd: string, data: unknown[]) => {
    for (const listener of listeners) {
      listener({ version: 1, timestamp: 0, messageId: 'push', addr: '', params: [], OptCmd, result: { success: true, data } } as CppEnvelope)
    }
  }
  const plc = (deviceId: number, masterStatus = 1) => ({ deviceId, plcModel: 1, masterStatus, simulationStatus: 0, busStatus: 0 })
  // 主控 1 带模型 11、电机 101，主控 2 带模型 22、电机 202
  api.setDeviceOwners([[11, 1], [101, 1], [22, 2], [202, 2]])
  push('INfO|tcpConn', [{ deviceId: 1, connected: 0 }, { deviceId: 2, connected: 0 }])
  push('Info|plc', [plc(1), plc(2)])
  const disconnect = (deviceId: number) => push('INfO|tcpConn', [{ deviceId, connected: 1 }])
  const reconnect = (deviceId: number) => {
    push('INfO|tcpConn', [{ deviceId, connected: 0 }])
    push('Info|plc', [plc(deviceId)])
  }
  return { api, sent, acks, push, disconnect, reconnect }
}

const forwarded = (channel: string) => windowSend.mock.calls
  .filter(([name]) => name === channel).map(([, msg]) => (msg as CppAckResult).data)

beforeEach(() => { windowSend.mockClear() })

describe('一台主控断开', () => {
  it('只作废它的读数，别的主控照旧；断开期间带着旧值的帧不转发', () => {
    const { api, push, disconnect } = createApi()
    const models = [{ deviceId: 11, modelStatus: 16 }, { deviceId: 22, modelStatus: 17, virtualAxisHPosition: 850 }]
    push('Info|model', models)
    push('Info|axis', [{ deviceId: 101, axisStatus: 2 }, { deviceId: 202, axisStatus: 3 }])

    disconnect(2)
    expect(api.getModelInfoSnapshot().data).toEqual([models[0]])
    expect(api.getAxisInfoSnapshot().data).toEqual([{ deviceId: 101, axisStatus: 2 }])

    windowSend.mockClear()
    push('Info|model', [{ deviceId: 11, modelStatus: 17 }, models[1]])
    expect(forwarded(CSOCKET_CHANNELS.readModelInfoPolling)).toEqual([[{ deviceId: 11, modelStatus: 17 }]])
    // 整帧都是断开的那台：不能转成空帧，空帧表示全场清空
    push('Info|model', [models[1]])
    push('Info|axis', [{ deviceId: 202, axisStatus: 3 }])
    expect(forwarded(CSOCKET_CHANNELS.readModelInfoPolling)).toHaveLength(1)
    expect(forwarded(CSOCKET_CHANNELS.readAxisInfoPolling)).toHaveLength(0)
    expect(api.getModelInfoSnapshot().data).toEqual([{ deviceId: 11, modelStatus: 17 }])
  })

  it('重连后数值没变也重新转发，界面才知道它回来了', () => {
    const { push, disconnect, reconnect } = createApi()
    const model = { deviceId: 22, modelStatus: 16, virtualAxisHPosition: 850 }
    push('Info|model', [model])
    disconnect(2)
    windowSend.mockClear()
    // TCP 刚连上、还没报主控状态：仍算断开
    push('INfO|tcpConn', [{ deviceId: 2, connected: 0 }])
    push('Info|model', [model])
    expect(forwarded(CSOCKET_CHANNELS.readModelInfoPolling)).toHaveLength(0)
    reconnect(2)
    push('Info|model', [model])
    expect(forwarded(CSOCKET_CHANNELS.readModelInfoPolling)).toEqual([[model]])
  })

  it('不知道归属的设备照常转发', () => {
    const { push, disconnect } = createApi()
    disconnect(2)
    windowSend.mockClear()
    push('Info|model', [{ deviceId: 99, modelStatus: 16 }])
    expect(forwarded(CSOCKET_CHANNELS.readModelInfoPolling)).toEqual([[{ deviceId: 99, modelStatus: 16 }]])
  })

  it('下载只看要下载的主控：别的主控在动、断开的主控断开前在动都不挡', async () => {
    const { api, sent, acks, push, disconnect } = createApi()
    push('Info|axis', [{ deviceId: 101, axisStatus: 3 }, { deviceId: 202, axisStatus: 2 }])
    expect(await api.downloadPlcProject([{ deviceId: 1 }])).toMatchObject({ code: 'AXIS_MOVING', message: '1 个轴运动中，全部停止后再下载' })
    const download = api.downloadPlcProject([{ deviceId: 2 }])
    acks.at(-1)!({ success: true })
    expect((await download).success).toBe(true)
    expect(sent.at(-1)).toMatchObject({ OptCmd: 'CONFIG|Pro|download', params: [{ deviceId: 2 }] })
    // 不在工程里的轴可能是主控里原来那个工程的
    push('Info|axis', [{ deviceId: 101, axisStatus: 2 }, { deviceId: 999, axisStatus: 3 }])
    expect(await api.downloadPlcProject([{ deviceId: 2 }])).toMatchObject({ code: 'AXIS_MOVING' })
    push('Info|axis', [{ deviceId: 999, axisStatus: 2 }, { deviceId: 202, axisStatus: 3 }])
    disconnect(2)
    const other = api.downloadPlcProject([{ deviceId: 1 }])
    acks.at(-1)!({ success: true })
    expect((await other).success).toBe(true)
  })

  it('总停止照样发给全部主控，断开的单独一条，结果只看连着的', async () => {
    const { api, sent, acks, disconnect } = createApi()
    const both = [{ deviceId: 1 }, { deviceId: 2 }]
    const normal = api.allStopPlc(both)
    expect(sent.map((item) => item.params)).toEqual([both])
    acks[0]({ success: true })
    expect((await normal).success).toBe(true)

    disconnect(1)
    sent.length = acks.length = 0
    const stopped = api.allStopPlc(both)
    expect(sent.map((item) => [item.OptCmd, item.params])).toEqual([
      ['Opera|AllStop', [{ deviceId: 2 }]], ['Opera|AllStop', [{ deviceId: 1 }]],
    ])
    // 断开的那台一直没有应答
    acks[0]({ success: true })
    expect((await stopped).success).toBe(true)

    disconnect(2)
    sent.length = 0
    void api.allStopPlc(both)
    expect(sent.map((item) => item.params)).toEqual([both])
  })
})

it('只接受成对的正整数编号', () => {
  expect(isDeviceOwners([[11, 1], [101, 1]])).toBe(true)
  expect(isDeviceOwners([])).toBe(true)
  for (const bad of [null, [[11]], [[11, 0]], [[1.5, 1]], [['11', 1]]]) expect(isDeviceOwners(bad)).toBe(false)
})
