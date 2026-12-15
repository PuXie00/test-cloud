import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CppSocketClient } from '../electron/main/cSocket/client'
import { classifyHaCommand, isHaSyncedCommand } from '../shared/ha/command-class'

const { handlers } = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => unknown>() }))
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '' },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler) },
  ipcRenderer: { invoke: (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args) },
}))

const { CsocketApiService } = await import('../electron/main/cSocket/api')
const { registerCppSocketIpc } = await import('../electron/main/cSocket/ipc')
const { createCsocketApi } = await import('../electron/preload/csocket-api')
const send = vi.fn().mockResolvedValue({ ok: true, data: { success: true } })
const service = new CsocketApiService({
  send, getStatus: () => ({ state: 'connected' }), onMessage: vi.fn(), onStatus: vi.fn(),
} as unknown as CppSocketClient)
service.configure({ projectId: 'stage', userName: 'operator' })
registerCppSocketIpc(service)
const api = createCsocketApi()
beforeEach(() => {
  send.mockClear()
  service.setHaHooks(null)
})

describe('安全组写入', () => {
  it('通过 preload 和 IPC 发送共享模型的安全组，区分停用和删除', async () => {
    const opts = { timeoutMs: 1300 }
    await expect(api.writeSafetyGroupPlc([
      { groupId: 1, enable: 1, modelList: [11, 12] },
      { groupId: 2, enable: 0, modelList: [12] },
      { groupId: 3, enable: 0, modelList: [] },
    ], opts)).resolves.toEqual({ success: true })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith({
      OptCmd: 'Config|writeSafetyGroup', addr: '0x1041', projectId: 'stage', userName: 'operator',
      params: [
        { groupId: 1, enable: 1, modelCount: 2, modelList: [{ modelId: 11 }, { modelId: 12 }] },
        { groupId: 2, enable: 0, modelCount: 1, modelList: [{ modelId: 12 }] },
        { groupId: 3, enable: 0, modelCount: 0, modelList: [] },
      ],
    }, opts)
  })

  it('透传单组写入失败原因', async () => {
    const ack = { success: false, code: 'GROUP_ERROR', message: '写入失败' }
    send.mockResolvedValueOnce({ ok: true, data: ack })
    await expect(api.writeSafetyGroupPlc([{ groupId: 5, enable: 1, modelList: [7] }])).resolves.toEqual(ack)
  })

  it('拒绝空请求、无效组或成员，整批校验完成后才允许下发', async () => {
    const valid = { groupId: 1, enable: 0, modelList: [2] }
    for (const items of [
      undefined, [], [null], [valid, valid], [{ groupId: 2, enable: 0 }],
      [{ ...valid, groupId: 0 }], [{ ...valid, enable: 2 }], [{ ...valid, enable: 1, modelList: [] }],
      [{ ...valid, modelList: [1, 1] }], [valid, { groupId: 2, enable: 0, modelList: [0] }],
    ]) {
      await expect(api.writeSafetyGroupPlc(items as never)).resolves.toMatchObject({
        success: false, code: 'INVALID_SAFETY_GROUP',
      })
    }
    expect(send).not.toHaveBeenCalled()
  })

  it('备机通过工程同步更新本地配置，避免重复写 PLC 或重复转发指令', async () => {
    const sent = vi.fn()
    service.setHaHooks({
      gate: command => ({ noPlc: classifyHaCommand(command) === 'config' }),
      sent, push: vi.fn(), connection: vi.fn(),
    })
    await api.writeSafetyGroupPlc([{ groupId: 5, enable: 1, modelList: [7] }])
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ noPlc: true }), undefined)
    expect(isHaSyncedCommand('Config|writeSafetyGroup')).toBe(false)
    expect(sent).not.toHaveBeenCalled()
  })
})
