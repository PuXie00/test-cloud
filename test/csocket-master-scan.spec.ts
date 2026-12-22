import { describe, expect, it, vi } from 'vitest'
import { CsocketApiService } from '../electron/main/cSocket/api'
import type { CppSocketClient } from '../electron/main/cSocket/client'
import type { CppAckResult, CsocketResult } from '../shared/csocket/types'

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '' },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: vi.fn() },
}))

const scan = (reply: CsocketResult<CppAckResult>) => {
  const client = { send: async () => reply } as unknown as CppSocketClient
  return new CsocketApiService(client).scanAllMaster()
}

describe('扫描主控回执', () => {
  it('未收到 ACK 时沿用原有扫描失败处理', async () => {
    const result = await scan({ ok: false, code: 'ACK_TIMEOUT', message: 'No ACK' })
    expect(result).toMatchObject({ success: false, code: 'SCAN_FAILED' })
  })

  it.each([
    { success: false, code: 103, data: [] },
    { success: true, code: '103', data: [] },
    { success: false, code: 103 },
  ])('ACK 回码 103 优先于 success 和扫描列表判断', async ack => {
    const result = await scan({ ok: true, data: ack })
    expect(result).toMatchObject({ success: false, code: ack.code })
  })

  it('正常应答允许空列表，保留 C、D 口实轴的顺序和编号', async () => {
    expect(await scan({ ok: true, data: { success: true, data: [] } })).toMatchObject({ success: true, data: [] })
    const master = { ip: '10.0.0.1', plcModel: 1, axisC: [{ gourdNo: 2 }], axisD: [{ gourdNo: 3 }] }
    const result = await scan({ ok: true, data: { success: false, code: 0, data: [master] } })
    expect(result.success).toBe(true)
    expect(result.data).toEqual([{
      ip: master.ip, plcModel: 1,
      axis: [{ busNo: 0, slaveNo: 0, gourdNo: 2 }, { busNo: 1, slaveNo: 1, gourdNo: 3 }],
    }])
  })
})
