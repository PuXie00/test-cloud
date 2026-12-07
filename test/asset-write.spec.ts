import { describe, expect, it, vi } from 'vitest'
import { assetWriteRequest, type AssetWriteCommand } from '../shared/asset/commands'
import { isHaSyncedCommand } from '../shared/ha/command-class'
import { CsocketApiService } from '../electron/main/cSocket/api'
import type { CppSocketClient } from '../electron/main/cSocket/client'

vi.mock('electron', () => ({
  app: { isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] },
}))

describe('设备资产写入协议', () => {
  const deviceId = 65535
  const cases: [AssetWriteCommand, object][] = [
    [{ type: 'deviceAdd', deviceId }, { deviceUuid: deviceId }],
    [{ type: 'deviceEdit', deviceId }, { deviceUuid: deviceId, managed: 0 }],
    [{ type: 'remarkAdd', deviceId, alarmId: 12, content: ' 原因\n处理 ' },
      { deviceUuid: deviceId, alarmId: 12, content: '原因\n处理' }],
    [{ type: 'remarkEdit', remarkId: 13, content: '已修复', alarmId: null },
      { remarkId: 13, content: '已修复', alarmId: null }],
    [{ type: 'remarkDelete', remarkId: 13 }, { id: 13 }],
  ]
  it.each(cases)('按操作发送到本机，透传 C++ 应答', async (command, item) => {
    const ack = { success: false, message: '保存失败' }
    const send = vi.fn(async () => ({ ok: true, data: ack }))
    const api = new CsocketApiService({ send } as unknown as CppSocketClient)
    api.configure({ projectId: 'an-open-project', userName: 'operator' })
    expect(await api.assetWrite(command)).toEqual(ack)
    const OptCmd = `Asset|${command.type}`
    expect(send).toHaveBeenCalledWith({ OptCmd, params: [item], userName: 'operator', addr: '' })
    expect(isHaSyncedCommand(OptCmd)).toBe(false)
  })

  it('拒绝仿真和越界设备、空正文、超长正文及无效报警 ID', () => {
    for (const deviceId of [0, 1.5, 65536]) {
      expect(() => assetWriteRequest({ type: 'deviceAdd', deviceId })).toThrow()
    }
    const remark = { type: 'remarkAdd', deviceId: 1, content: ' ' } as const
    expect(() => assetWriteRequest(remark)).toThrow()
    expect(() => assetWriteRequest({ ...remark, content: '字'.repeat(2001) })).toThrow()
    expect(() => assetWriteRequest({ ...remark, content: '处理', alarmId: -1 })).toThrow()
  })
})
