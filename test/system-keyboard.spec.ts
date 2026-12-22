import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { keyboardBounds, startSystemKeyboard } from '../electron/main/system-keyboard'

const view = { x: 1920, y: 40, width: 1920, height: 1080 }
const { fork, getFocusedWindow } = vi.hoisted(() => ({ fork: vi.fn(), getFocusedWindow: vi.fn() }))
vi.mock('electron', () => ({ BrowserWindow: { getFocusedWindow } }))
vi.mock('node:child_process', () => ({ fork }))
vi.mock('node:fs', () => ({ existsSync: () => true, mkdtempSync: () => '/tmp/keyboard-test', rm: vi.fn() }))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

it('uses the editing screen and keeps the floating keyboard clear of the input and stop button', () => {
  const lower = keyboardBounds(view, { top: 0.3, bottom: 0.35 })
  expect(lower).toEqual({ x: 2400, y: 802, width: 960, height: 310 })
  for (const field of [
    { top: 0.9, bottom: 0.95, stopTop: 0, stopBottom: 0.06 },
    { top: 0.45, bottom: 0.51, stopTop: 0.75, stopBottom: 0.8 },
  ]) {
    const pad = keyboardBounds(view, field)
    expect(pad.height).toBe(310)
    expect(pad.y + pad.height).toBeLessThan(view.y + field.top * view.height)
    if (field.stopTop === 0) expect(pad.y).toBeGreaterThan(view.y + field.stopBottom * view.height)
  }
})

it('centers the same compact keyboard on the portrait panel and shrinks it in tight spaces', () => {
  const portrait = { x: 3840, y: 0, width: 1200, height: 1920 }
  const field = { top: 0.3, bottom: 0.35 }
  expect(keyboardBounds(portrait, field)).toEqual({ x: 3960, y: 1602, width: 960, height: 310 })
  const small = { x: -600, y: 40, width: 600, height: 540 }
  const pad = keyboardBounds(small, field)
  expect(pad.width).toBe(584)
  expect(pad.x).toBe(small.x + 8)
  expect(pad.height).toBeGreaterThan(0)
  expect(pad.height).toBeLessThanOrEqual(180)
  expect(pad.y + pad.height).toBe(small.y + small.height - 8)
})

it('only forwards allowed requests from the local main frame and releases the keyboard on close', () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
  vi.stubEnv('DISPLAY', ':0')
  vi.stubEnv('IS_HARDWARE', 'false')
  expect(startSystemKeyboard()).toBeUndefined()
  vi.stubEnv('IS_HARDWARE', 'true')
  vi.stubEnv('IBUS_ADDRESS', undefined)
  vi.stubEnv('IBUS_ADDRESS_FILE', undefined)
  vi.stubEnv('GTK_IM_MODULE', undefined)
  vi.stubEnv('DBUS_SESSION_BUS_ADDRESS', 'unix:path=/run/user/0/bus')
  const worker = Object.assign(new EventEmitter(), { connected: true, send: vi.fn(), disconnect: vi.fn() })
  fork.mockReturnValue(worker)
  const attach = startSystemKeyboard()!
  expect(fork).toHaveBeenCalledTimes(1)
  expect(fork.mock.calls[0][0]).toMatch(/[\\/]keyboard-service\.js$/)
  const options = fork.mock.calls[0][2]
  expect(options.env.ELECTRON_RUN_AS_NODE).toBe('1')
  expect(options.stdio[3]).toBe('ipc')
  expect(options.env.IBUS_ADDRESS_FILE).toBe(process.env.IBUS_ADDRESS_FILE)
  expect(options.env.DBUS_SESSION_BUS_ADDRESS).toBe(process.env.DBUS_SESSION_BUS_ADDRESS)
  expect(process.env.GTK_IM_MODULE).toBe('ibus')
  const url = 'http://127.0.0.1:7777/'
  const ipc = new EventEmitter()
  const mainFrame = {}
  let location = url + '#/console'
  const webContents = Object.assign(new EventEmitter(), { mainFrame, ipc, getURL: () => location })
  const win = Object.assign(new EventEmitter(), { webContents })
  getFocusedWindow.mockReturnValue({ getContentBounds: () => view })
  attach(win as unknown as BrowserWindow, () => url)
  const send = (mode: string, anchor?: unknown, senderFrame = mainFrame) =>
    ipc.emit('tool:system-keyboard', { senderFrame }, mode, anchor)
  const anchor = { top: 0.3, bottom: 0.35, value: 'never forwarded' }
  send('text', anchor, {})
  send('invalid', anchor)
  send('text', { top: NaN, bottom: 1 })
  location = 'https://example.org/'
  send('text', anchor)
  expect(worker.send).not.toHaveBeenCalled()
  location = url
  send('text', anchor)
  send('password', anchor)
  send('hidden')
  webContents.emit('render-process-gone')
  expect(worker.send.mock.calls.map(([message]) => message)).toEqual([
    { mode: 'text', x: 2400, y: 802, width: 960, height: 310 },
    { mode: 'password', x: 2400, y: 802, width: 960, height: 310 },
    { mode: 'hidden' }, { mode: 'hidden' },
  ])
  worker.connected = false
  send('text', anchor)
  expect(worker.send).toHaveBeenCalledTimes(4)
  worker.connected = true
  win.emit('closed')
  expect(worker.disconnect).toHaveBeenCalledOnce()
})
