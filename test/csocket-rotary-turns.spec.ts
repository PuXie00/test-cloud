import { expect, it, vi } from 'vitest'
import type { CppSocketClient } from '../electron/main/cSocket/client'

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '' },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: vi.fn() },
}))

const { CsocketApiService } = await import('../electron/main/cSocket/api')
const send = vi.fn().mockResolvedValue({ ok: true, data: { success: true } })
const service = new CsocketApiService({
  send, getStatus: () => ({ state: 'connected' }), onMessage: vi.fn(), onStatus: vi.fn(),
} as unknown as CppSocketClient)
service.configure({ projectId: 'stage', userName: 'operator' })
const params = () => send.mock.calls.at(-1)![0].params as Record<string, unknown>[]

it('单电机的方向跟在 deviceId 后面', async () => {
  await service.moveAbsMotor([{ deviceId: 3, rangeProtectEnable: 1, positionSign: 0, position: 1200 }])
  expect(Object.keys(params()[0]!).slice(0, 2)).toEqual(['deviceId', 'moveDirection'])
  expect(params()[0]).toMatchObject({ moveDirection: 0, position: 1200 })
})
