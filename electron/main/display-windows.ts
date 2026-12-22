import { app, BrowserWindow, ipcMain, screen, shell, type IpcMainInvokeEvent } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import {
  DISPLAY_CHANNELS, DISPLAY_VIEW_NAMES,
  type DisplayAssignment, type DisplayRect, type DisplayState,
} from '../../shared/console-displays'
import { ignoreThreeScreenDetection, isThreeScreenBuild } from './display-build'
import {
  boundsForAssignment, isDisplayAssignment, resolveDisplayAssignment, shouldFullscreenSingleScreen,
  simulateDisplayBounds, singleDisplayId, type DisplayBounds,
} from './display-layout'

type ChildRole = keyof typeof DISPLAY_VIEW_NAMES

function roleForName(name: string): ChildRole | undefined {
  if (name === DISPLAY_VIEW_NAMES.right) return 'right'
  if (name === DISPLAY_VIEW_NAMES.lower) return 'lower'
}

function readAssignment(file: string): DisplayAssignment | null {
  try {
    const value: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
    return isDisplayAssignment(value) ? value : null
  } catch {
    return null
  }
}

function placeWindow(window: BrowserWindow, bounds: DisplayRect, fullscreen: boolean) {
  const current = window.getBounds()
  if (current.x === bounds.x && current.y === bounds.y &&
      current.width === bounds.width && current.height === bounds.height &&
      window.isFullScreen() === fullscreen) return
  if (window.isFullScreen()) window.setFullScreen(false)
  if (window.isMaximized()) window.unmaximize()
  window.setBounds(bounds)
  if (fullscreen) window.setFullScreen(true)
}

function fillMainDisplay(main: BrowserWindow, bounds: DisplayRect) {
  main.setMinimumSize(160, 180)
  placeWindow(main, bounds, true)
}

// 左右屏各自按系统逻辑尺寸计算，放大后仍给工作区留出至少 1600 × 900。
function largeScreenZoom({ width, height }: DisplayRect) {
  return Math.max(1, Math.min(1.1, width / 1600, height / 900))
}

export function attachDisplayWindows(main: BrowserWindow) {
  const edition = isThreeScreenBuild ? 'triple' : 'single'
  const file = path.join(app.getPath('userData'), 'console-displays.json')
  let saved = isThreeScreenBuild ? readAssignment(file) : null
  let singleReason: 'view-closed' | 'manual-single' | null = null
  let state: DisplayState | undefined
  let bounds: DisplayBounds | null = null
  let lowerFullscreen = false
  const children = new Map<ChildRole, BrowserWindow>()
  const badges = new Set<BrowserWindow>()

  const applyMainZoom = () => main.webContents.setZoomFactor(bounds ? largeScreenZoom(bounds.left) : 1)
  if (isThreeScreenBuild) {
    main.webContents.setZoomMode('isolated')
    // 主窗口先配置屏幕再导航，首次加载和刷新都会重置先前设定的倍率。
    main.webContents.on('dom-ready', applyMainZoom)
  }

  const placeChild = (role: ChildRole, child: BrowserWindow, area: DisplayRect) => {
    placeWindow(child, area, role === 'right' || lowerFullscreen)
    if (role === 'right') {
      child.webContents.setZoomFactor(largeScreenZoom(area))
      return
    }
    // 按系统逻辑尺寸为竖屏保留 600 × 960 的操作区，避免已缩放的小屏重复放大。
    const { width, height } = area
    const zoom = lowerFullscreen && height > width
      ? Math.max(1, Math.min(2, width / 600, height / 960))
      : 1
    child.webContents.setZoomFactor(zoom)
  }

  const closeChildren = () => {
    const windows = [...children.values()]
    children.clear()
    for (const window of windows) if (!window.isDestroyed()) window.destroy()
  }

  const refresh = (): DisplayState => {
    const all = screen.getAllDisplays()
    const displays = all.map(({ id, label, bounds, scaleFactor }) => ({ id, label, bounds, scaleFactor }))
    const assignment = isThreeScreenBuild ? resolveDisplayAssignment(displays, saved) : null
    const simulated = isThreeScreenBuild && ignoreThreeScreenDetection && !singleReason
    const triple = isThreeScreenBuild && !singleReason && (simulated || !!assignment)
    const previous = state
    state = {
      mode: triple ? 'triple' : 'single', edition, displays, assignment, simulated,
      reason: !isThreeScreenBuild || triple ? null : singleReason ?? 'missing-displays',
    }

    if (triple) {
      if (simulated) {
        const available = displays.length ? displays : [screen.getPrimaryDisplay()]
        bounds = simulateDisplayBounds(available, assignment)
        const lower = bounds.lower
        lowerFullscreen = available.some(({ bounds: area }) =>
          area.x === lower.x && area.y === lower.y && area.width === lower.width && area.height === lower.height)
      } else if (assignment) {
        bounds = boundsForAssignment(displays, assignment)
        lowerFullscreen = true
      }
      if (bounds) {
        fillMainDisplay(main, bounds.left)
        applyMainZoom()
        for (const [role, child] of children) placeChild(role, child, bounds[role])
      }
    } else {
      bounds = null
      closeChildren()
      if (previous?.mode === 'triple') applyMainZoom()
      if (isThreeScreenBuild && displays.length > 0) {
        const current = screen.getDisplayMatching(main.getBounds())
        const assignedLeft = previous?.assignment?.left ?? saved?.left
        const availableLeft = screen.getDisplayMatching(simulateDisplayBounds(displays, null).left).id
        const id = displays.some(display => display.id === assignedLeft)
          ? assignedLeft : singleDisplayId(displays, [availableLeft, current.id])
        const target = all.find(display => display.id === id)!
        if (shouldFullscreenSingleScreen(process.platform, app.isPackaged)) {
          fillMainDisplay(main, target.bounds)
        } else if (!previous || previous.mode === 'triple' || current.id !== id) {
          const area = target.workArea
          const width = Math.min(1440, area.width)
          const height = Math.min(900, area.height)
          main.setMinimumSize(width, height)
          placeWindow(main, {
            x: area.x + Math.floor((area.width - width) / 2),
            y: area.y + Math.floor((area.height - height) / 2),
            width, height,
          }, false)
        }
      }
    }

    if (JSON.stringify(previous) !== JSON.stringify(state) && !main.webContents.isDestroyed()) {
      main.webContents.send(DISPLAY_CHANNELS.changed, state)
    }
    return state
  }

  main.webContents.setWindowOpenHandler(({ url, frameName }) => {
    const role = roleForName(frameName)
    if (role && url === 'about:blank' && bounds && !children.has(role)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          ...bounds[role],
          title: role === 'right' ? '右大屏 · 工作区' : '操作面板',
          minWidth: 80, minHeight: 100, show: false, frame: false, thickFrame: false, roundedCorners: false,
          fullscreen: role === 'right' || lowerFullscreen, autoHideMenuBar: true, backgroundColor: '#171c1f',
        },
      }
    }
    if (url.startsWith('https:')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  main.webContents.on('did-create-window', (child, { frameName }) => {
    const role = roleForName(frameName)
    if (!role || !bounds) { child.destroy(); return }
    children.set(role, child)
    child.setMenu(null)
    // 两个辅助窗口同为 about:blank，按窗口分别设置缩放。
    child.webContents.setZoomMode('isolated')
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    child.webContents.on('will-navigate', event => event.preventDefault())
    child.on('closed', () => {
      if (children.get(role) !== child || main.isDestroyed()) return
      children.delete(role)
      singleReason = 'view-closed'
      refresh()
    })
    child.webContents.on('render-process-gone', () => {
      if (children.get(role) !== child || main.isDestroyed()) return
      singleReason = 'view-closed'
      refresh()
    })
    child.showInactive()
    // Windows 首次显示窄窗时可能按任务栏工作区裁切，在原生窗口可见后再定位。
    placeChild(role, child, bounds[role])
  })

  // 主窗口刷新时 portal 整体重建，旧窗口不应触发「手动关窗」回退。
  main.webContents.on('did-start-navigation', (_event, _url, inPlace, isMainFrame) => {
    if (!inPlace && isMainFrame) closeChildren()
  })

  const identify = () => {
    for (const badge of badges) if (!badge.isDestroyed()) badge.destroy()
    screen.getAllDisplays().forEach((display, index) => {
      const area = display.workArea
      const width = Math.min(236, area.width)
      const height = Math.min(96, area.height)
      const badge = new BrowserWindow({
        width, height, x: area.x + Math.floor((area.width - width) / 2), y: area.y + Math.floor((area.height - height) / 2),
        frame: false, show: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, backgroundColor: '#171c1f',
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
      })
      badges.add(badge)
      badge.setIgnoreMouseEvents(true)
      const timer = setTimeout(() => { if (!badge.isDestroyed()) badge.destroy() }, 2500)
      badge.once('closed', () => { clearTimeout(timer); badges.delete(badge) })
      badge.once('ready-to-show', () => badge.showInactive())
      const html = '<meta charset="utf-8"><style>body{margin:0;height:100vh;display:grid;place-items:center;color:#dee3e6;background:#171c1f;font:600 32px sans-serif}</style>屏幕 ' + (index + 1)
      void badge.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
    })
  }

  const handle = (channel: string, callback: (arg: unknown) => unknown) => {
    ipcMain.handle(channel, (event: IpcMainInvokeEvent, arg: unknown) => {
      if (event.sender !== main.webContents || event.senderFrame !== main.webContents.mainFrame) throw new Error('仅主窗口可配置显示器')
      return callback(arg)
    })
  }
  handle(DISPLAY_CHANNELS.state, () => state)
  handle(DISPLAY_CHANNELS.identify, identify)
  handle(DISPLAY_CHANNELS.restore, () => { singleReason = null; return refresh() })
  handle(DISPLAY_CHANNELS.single, () => { singleReason = 'manual-single'; return refresh() })
  handle(DISPLAY_CHANNELS.assignment, value => {
    if (!isThreeScreenBuild) throw new Error('当前是单屏版')
    const connected = new Set(screen.getAllDisplays().map(display => display.id))
    if (value !== null && (!isDisplayAssignment(value) || !Object.values(value).every(id => connected.has(id)))) {
      throw new Error('请选择三个不同且已连接的显示器')
    }
    const fileTemp = file + '.tmp'
    fs.writeFileSync(fileTemp, JSON.stringify(value), 'utf8')
    fs.renameSync(fileTemp, file)
    saved = value
    singleReason = null
    return refresh()
  })
  refresh()
  const topologyChanged = () => refresh()
  if (isThreeScreenBuild) {
    screen.on('display-added', topologyChanged)
    screen.on('display-removed', topologyChanged)
    screen.on('display-metrics-changed', topologyChanged)
  }
  main.once('closed', () => {
    screen.off('display-added', topologyChanged)
    screen.off('display-removed', topologyChanged)
    screen.off('display-metrics-changed', topologyChanged)
    closeChildren()
    for (const badge of badges) if (!badge.isDestroyed()) badge.destroy()
    for (const channel of [DISPLAY_CHANNELS.state, DISPLAY_CHANNELS.restore, DISPLAY_CHANNELS.single, DISPLAY_CHANNELS.identify, DISPLAY_CHANNELS.assignment]) {
      ipcMain.removeHandler(channel)
    }
  })
}
