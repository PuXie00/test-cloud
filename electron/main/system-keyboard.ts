import { fork } from 'node:child_process'
import { existsSync, mkdtempSync, rm } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BrowserWindow, type Rectangle } from 'electron'
import { SYSTEM_KEYBOARD_SIZE, type KeyboardAnchor, type SystemKeyboardMode } from '../../shared/system-keyboard'

function warn(message: string) {
  process.stderr.write(`[keyboard] ${message}\n`)
}

function isAnchor(value: unknown): value is KeyboardAnchor {
  if (!value || typeof value !== 'object') return false
  const { top, bottom, stopTop, stopBottom } = value as KeyboardAnchor
  const valid = (a: number, b: number) => Number.isFinite(a) && Number.isFinite(b) && 0 <= a && a <= b && b <= 1
  return valid(top, bottom) && ((stopTop === undefined && stopBottom === undefined) ||
    (stopTop !== undefined && stopBottom !== undefined && valid(stopTop, stopBottom)))
}

/** 方式一的浮窗默认居中靠下；底部有编辑框或总停止时改用上方空隙。 */
export function keyboardBounds(view: Rectangle, field: KeyboardAnchor): Rectangle {
  const width = Math.min(SYSTEM_KEYBOARD_SIZE.width, view.width - 16)
  const target = Math.min(SYSTEM_KEYBOARD_SIZE.height, Math.round(width / 3), Math.round(view.height / 3))
  const avoid = [[field.top, field.bottom]]
  if (field.stopTop !== undefined && field.stopBottom !== undefined) avoid.push([field.stopTop, field.stopBottom])
  let end = view.height - 8
  let height = 0
  let y = 0
  for (const [top, bottom] of [...avoid.sort((a, b) => b[0] - a[0]), [0, 0]]) {
    const room = end - Math.ceil(bottom * view.height) - 8
    if (room > height) {
      height = Math.min(target, room)
      y = end - height
    }
    if (height === target) break
    end = Math.min(end, Math.floor(top * view.height) - 8)
  }
  return { x: view.x + Math.round((view.width - width) / 2), y: view.y + y, width, height }
}

/** 必须在创建窗口前指定 IBus 地址，避免切换 Ubuntu 普通桌面的输入法。 */
export function startSystemKeyboard() {
  if (process.platform !== 'linux' || process.env.IS_HARDWARE !== 'true' || !process.env.DISPLAY) return
  const missing = ['onboard', 'ibus-daemon', 'ibus', 'gdbus'].find(name => !existsSync('/usr/bin/' + name))
  if (missing) {
    warn(`系统键盘未启动，缺少 ${missing}`)
    return
  }
  try {
    const dir = mkdtempSync(path.join(tmpdir(), 'yzapp-keyboard-'))
    const address = path.join(dir, 'ibus.addr')
    // 在 app ready 前启动，和 Chromium 共用桌面总线。控台无需另装 Node。
    const entry = path.join(path.dirname(fileURLToPath(import.meta.url)), 'keyboard-service.js')
    const worker = fork(entry, [], {
      execArgv: [],
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      env: {
        ELECTRON_RUN_AS_NODE: '1', TMPDIR: tmpdir(),
        PATH: '/usr/bin:/bin', DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY, HOME: dir,
        IBUS_ADDRESS_FILE: address, LC_ALL: 'C.UTF-8', NO_AT_BRIDGE: '1',
        DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
        XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, GSETTINGS_BACKEND: 'keyfile',
      },
    })
    process.env.GTK_IM_MODULE = 'ibus'
    process.env.IBUS_ADDRESS_FILE = address
    delete process.env.IBUS_ADDRESS
    const cleanup = () => rm(dir, { recursive: true, force: true }, () => {})
    worker.on('error', error => {
      warn(`键盘子进程出错 ${error.message}`)
      if (!worker.pid) cleanup()
    })
    worker.once('exit', (code, signal) => {
      if (code !== 0) warn(`系统键盘异常退出 ${signal ?? code}`)
      cleanup()
    })
    const send = (mode: SystemKeyboardMode, bounds?: Rectangle) => {
      if (worker.connected) worker.send({ mode, ...bounds })
    }
    return (main: BrowserWindow, getUrl: () => string) => {
      const hide = () => send('hidden')
      const contents = main.webContents
      // 三屏 portal 都经主窗口的 preload 发送；只接受本地应用主框架的消息。
      contents.ipc.on('tool:system-keyboard', (event, mode: unknown, anchor: unknown) => {
        if (event.senderFrame !== contents.mainFrame || !getUrl() ||
          contents.getURL().split('#')[0] !== new URL(getUrl()).href.split('#')[0]) return
        if (mode === 'hidden') return hide()
        if ((mode !== 'text' && mode !== 'password') || !isAnchor(anchor)) return
        const focused = BrowserWindow.getFocusedWindow()
        if (!focused) return hide()
        const bounds = keyboardBounds(focused.getContentBounds(), anchor)
        if (bounds.width < 1 || bounds.height < 1) return hide()
        send(mode, bounds)
      })
      contents.on('render-process-gone', hide)
      contents.on('did-start-navigation', navigation => {
        if (navigation.isMainFrame && !navigation.isSameDocument) hide()
      })
      main.once('closed', () => { if (worker.connected) worker.disconnect() })
    }
  } catch (error) {
    warn(`无法初始化系统键盘 ${error}`)
  }
}
