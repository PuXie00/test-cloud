import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import { DISPLAY_CHANNELS, DISPLAY_VIEW_NAMES, type DisplayRect } from '../shared/console-displays'

vi.mock('../electron/main/display-build', () => ({ isThreeScreenBuild: true, ignoreThreeScreenDetection: false }))
vi.mock('electron', () => ({ app, screen, ipcMain }))

const monitor = (id: number, x: number, width: number, height: number) => ({
  id, label: String(id), scaleFactor: 1,
  bounds: { x, y: 0, width, height },
  workArea: { x, y: 32, width, height: height - 32 },
})
const left = monitor(1, -1920, 1920, 1080)
const right = monitor(2, 0, 1280, 720)
const lower = monitor(3, 1280, 480, 1080)
const app = { isPackaged: true, getPath: () => 'unused-display-test-profile' }
const ipcMain = { handle: vi.fn(), removeHandler: vi.fn() }
const screen = Object.assign(new EventEmitter(), {
  getAllDisplays: vi.fn<() => typeof left[]>(),
  getDisplayMatching: (rect: DisplayRect) => {
    const all = screen.getAllDisplays()
    return all.find(display => display.bounds.x === rect.x) ?? all[0]
  },
})
const { attachDisplayWindows } = await import('../electron/main/display-windows')

function createWindow() {
  let bounds = { x: 0, y: 0, width: 1440, height: 900 }
  let fullscreen = false
  return Object.assign(new EventEmitter(), {
    webContents: Object.assign(new EventEmitter(), {
      setWindowOpenHandler: vi.fn(), setZoomMode: vi.fn(), setZoomFactor: vi.fn(),
      isDestroyed: () => false, send: vi.fn(), mainFrame: {},
    }),
    isDestroyed: () => false, isMaximized: () => false, setMenu: vi.fn(), showInactive: vi.fn(),
    setMinimumSize: vi.fn(), getBounds: () => bounds, setBounds: (next: DisplayRect) => { bounds = next },
    isFullScreen: () => fullscreen, setFullScreen: (next: boolean) => { fullscreen = next },
  })
}

function start(displays: typeof left[], packaged = true) {
  vi.stubGlobal('process', { ...process, platform: 'linux' })
  app.isPackaged = packaged
  screen.getAllDisplays.mockReturnValue(displays)
  const main = createWindow()
  attachDisplayWindows(main as unknown as BrowserWindow)
  const invoke = (channel: string) => ipcMain.handle.mock.calls.find(([name]) => name === channel)![1]({
    sender: main.webContents, senderFrame: main.webContents.mainFrame,
  })
  return { main, invoke }
}

afterEach(() => {
  screen.removeAllListeners()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('三屏分别缩放，竖向下屏保留原生窗口范围并在显示尺寸改变时重新计算', () => {
  const portrait = monitor(3, 1280, 1200, 1920)
  const { main } = start([left, right, portrait])
  const panel = createWindow()
  const workspace = createWindow()
  main.webContents.emit('did-create-window', workspace, { frameName: DISPLAY_VIEW_NAMES.right })
  main.webContents.emit('did-create-window', panel, { frameName: DISPLAY_VIEW_NAMES.lower })
  expect(panel.getBounds()).toEqual(portrait.bounds)
  expect(panel.isFullScreen()).toBe(true)
  expect(panel.webContents.setZoomMode).toHaveBeenCalledWith('isolated')
  expect(panel.webContents.setZoomFactor).toHaveBeenCalledWith(2)

  for (const [width, height, zoom] of [
    [900, 1440, 1.5], [600, 960, 1], [480, 1080, 1], [1920, 1200, 1], [1600, 2560, 2],
  ]) {
    const next = monitor(portrait.id, portrait.bounds.x, width, height)
    screen.getAllDisplays.mockReturnValue([left, right, next])
    screen.emit('display-metrics-changed')
    expect(panel.getBounds()).toEqual(next.bounds)
    expect(panel.webContents.setZoomFactor).toHaveBeenLastCalledWith(zoom)
  }
  expect(main.webContents.setZoomFactor).toHaveBeenLastCalledWith(1.1)
  expect(workspace.webContents.setZoomFactor).toHaveBeenLastCalledWith(1)
})

it('两块全高清大屏放大至 110%，各自适配更小的工作区，下屏始终保持 200%', () => {
  const wide = monitor(2, 0, 1920, 1080)
  const portrait = monitor(3, 1920, 1200, 1920)
  const { main } = start([left, wide, portrait])
  const workspace = createWindow()
  const panel = createWindow()
  main.webContents.emit('did-create-window', workspace, { frameName: DISPLAY_VIEW_NAMES.right })
  main.webContents.emit('did-create-window', panel, { frameName: DISPLAY_VIEW_NAMES.lower })
  for (const win of [main, workspace, panel]) {
    expect(win.webContents.setZoomMode).toHaveBeenCalledWith('isolated')
  }
  expect(main.getBounds()).toEqual(left.bounds)
  expect(workspace.getBounds()).toEqual(wide.bounds)
  main.webContents.setZoomFactor.mockClear()
  main.webContents.emit('dom-ready')
  expect(main.webContents.setZoomFactor).toHaveBeenLastCalledWith(1.1)
  expect(workspace.webContents.setZoomFactor).toHaveBeenLastCalledWith(1.1)
  expect(panel.webContents.setZoomFactor).toHaveBeenLastCalledWith(2)

  screen.getAllDisplays.mockReturnValue([monitor(1, -1600, 1600, 900), monitor(2, 0, 1680, 1050), portrait])
  screen.emit('display-metrics-changed')
  expect(main.webContents.setZoomFactor).toHaveBeenLastCalledWith(1)
  expect(workspace.webContents.setZoomFactor).toHaveBeenLastCalledWith(1.05)
  expect(panel.webContents.setZoomFactor).toHaveBeenLastCalledWith(2)
})

it('Linux 三屏安装版缺屏启动和拔掉左屏时铺满剩余大屏，接回后恢复三屏', () => {
  const { main, invoke } = start([lower, right])
  expect(main.getBounds()).toEqual(right.bounds)
  expect(main.isFullScreen()).toBe(true)
  expect(main.setMinimumSize).toHaveBeenCalledWith(160, 180)
  screen.getAllDisplays.mockReturnValue([lower, right, left])
  screen.emit('display-added')
  expect(invoke(DISPLAY_CHANNELS.state).mode).toBe('triple')
  expect(main.getBounds()).toEqual(left.bounds)
  screen.getAllDisplays.mockReturnValue([lower, right])
  screen.emit('display-removed')
  expect(invoke(DISPLAY_CHANNELS.state).reason).toBe('missing-displays')
  expect(main.getBounds()).toEqual(right.bounds)
  expect(main.isFullScreen()).toBe(true)
  const resized = monitor(right.id, 0, 1600, 900)
  screen.getAllDisplays.mockReturnValue([lower, resized])
  screen.emit('display-metrics-changed')
  expect(main.getBounds()).toEqual(resized.bounds)
})

it('Linux 三屏安装版手动回退或关闭辅助窗口后仍铺满原左屏', () => {
  const { main, invoke } = start([lower, right, left])
  expect(invoke(DISPLAY_CHANNELS.single).reason).toBe('manual-single')
  expect(main.webContents.setZoomFactor).toHaveBeenLastCalledWith(1)
  main.webContents.emit('dom-ready')
  expect(main.webContents.setZoomFactor).toHaveBeenLastCalledWith(1)
  expect(main.getBounds()).toEqual(left.bounds)
  expect(main.isFullScreen()).toBe(true)
  expect(invoke(DISPLAY_CHANNELS.restore).mode).toBe('triple')
  expect(main.webContents.setZoomFactor).toHaveBeenLastCalledWith(1.1)
  const child = createWindow()
  main.webContents.emit('did-create-window', child, { frameName: DISPLAY_VIEW_NAMES.right })
  child.emit('closed')
  expect(invoke(DISPLAY_CHANNELS.state).reason).toBe('view-closed')
  expect(main.webContents.setZoomFactor).toHaveBeenLastCalledWith(1)
  expect(main.getBounds()).toEqual(left.bounds)
  expect(main.isFullScreen()).toBe(true)
})

it('Linux 开发态回退后仍在工作区居中显示', () => {
  const { main } = start([left], false)
  expect(main.isFullScreen()).toBe(false)
  expect(main.getBounds()).toEqual({ x: -1680, y: 106, width: 1440, height: 900 })
})
