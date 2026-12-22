import { panelWorkerEnv } from './app-env'
import { app, BrowserWindow, dialog, Menu, screen } from 'electron'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'
import { configureGraphics } from './graphics'
import { startSystemKeyboard } from './system-keyboard'
import { getCsocketApiService, registerCppSocketHandlers, shutdownCppSocket } from './cSocket'
import { isCppRuntimeRunning } from './cSocket/process'
import { registerAuthHandlers } from './auth'
import { registerAssetHandlers } from './asset'
import { registerKinematicsHandlers, shutdownKinematics } from './kinematics'
import { isKinematicsRunning } from './kinematics/process'
import { registerRecordingHandlers } from './recording'
import { attachCloseGuard, registerToolHandlers } from './tool'
import { registerConfigHandlers } from './getConfig'
import { checkProjectsRootWritableOnStartup, registerProjectHandlers, restoreKeptProjectsOnStartup } from './project'
import { attachAiBridgeWindow, registerAiBridgeHandlers, shutdownAiBridge } from './ai-bridge'
import { shutdownAiAgent, startAiAgent } from './ai-agent'
import { startRendererServer, stopRendererServer } from './renderer-server'
import { registerUpdateHandlers, reportLastInstallOnStartup } from './update/index'
import { checkPortableStartup, confirmPortableStartup } from './update/portable-startup'
import { registerHaHandlers, shutdownHa } from './ha'
import {
  beginSoftwareUpdate, cancelSoftwareUpdate, interruptPanelJog, observePanelStop, panelMotionFence,
  panelStopGeneration, resetPanelRenderer, registerPanelHandlers, shutdownPanel,
} from './panel'
import { isThreeScreenBuild, releaseTarget } from './display-build'
import { initialMainWindowLayout } from './display-layout'
import { attachDisplayWindows } from './display-windows'

const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))

process.env.APP_ROOT = path.join(__dirname, '../..')

export const MAIN_DIST = path.join(process.env.APP_ROOT, 'dist-electron')
export const RENDERER_DIST = path.join(process.env.APP_ROOT, 'dist')
export const VITE_DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL?.replace('://localhost', '://127.0.0.1')


process.env.VITE_PUBLIC = VITE_DEV_SERVER_URL
  ? path.join(process.env.APP_ROOT, 'public')
  : RENDERER_DIST
// process.env.YZ_CPP_WS_URL = process.env.YZ_CPP_WS_URL || 'ws://127.0.0.1:9000'

configureGraphics(app)

// Set application name for Windows 10+ notifications
if (process.platform === 'win32') app.setAppUserModelId(app.getName())

const appDir = path.dirname(process.execPath)
let trialNonce: string | undefined
if (app.isPackaged && process.platform === 'linux') {
  trialNonce = process.env.YZAPP_UPDATE_TRIAL
  delete process.env.YZAPP_UPDATE_TRIAL
  try {
    const state = checkPortableStartup(appDir, trialNonce)
    if (state === 'busy') process.exit(0)
    if (state === 'restored') {
      Object.assign(process.env, panelWorkerEnv())
      app.relaunch({ execPath: process.execPath })
      process.exit(0)
    }
  } catch (error) {
    console.error('[update] 启动恢复失败', error)
    if (!trialNonce) dialog.showErrorBox('更新恢复未完成', '请保留程序目录和 .yz-update 内的备份，联系维护人员。')
    process.exit(1)
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}


const attachSystemKeyboard = startSystemKeyboard()
let win: BrowserWindow | null = null
let rendererUrl = VITE_DEV_SERVER_URL || ''
const preload = path.join(__dirname, '../preload/index.mjs')
const indexHtml = path.join(RENDERER_DIST, 'index.html')


function logWindow(event: string) {
  if (app.isPackaged && process.platform === 'linux') {
    process.stderr.write(`[window pid=${process.pid} +${Math.round(process.uptime() * 1000)}ms] ${event}\n`)
  }
}

function showMainWindow() {
  if (win) {
    win.show()
    win.focus()
  }
}

async function createWindow() {
  Menu.setApplicationMenu(null)

  win = new BrowserWindow({
    title: '租赁舞台控制系统',
    ...initialMainWindowLayout(screen.getPrimaryDisplay().bounds, {
      platform: process.platform, isPackaged: app.isPackaged, isThreeScreenBuild,
    }),
    show: false,
    backgroundColor: '#0e1416',
    autoHideMenuBar: true,
    icon: path.join(process.env.VITE_PUBLIC, 'favicon.ico'),
    webPreferences: {
      preload,
    },
  })
  logWindow('created')
  win.once('show', () => logWindow('shown'))
  win.webContents.once('dom-ready', () => logWindow('dom-ready'))
  win.webContents.on('did-fail-load', (_event, code, _description, _url, mainFrame) => {
    if (mainFrame) logWindow(`load failed code=${code}`)
  })
  win.setMenuBarVisibility(false)
  attachAiBridgeWindow(win)
  attachCloseGuard(win)
  attachSystemKeyboard?.(win, () => rendererUrl)
  win.webContents.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) resetPanelRenderer()
  })
  win.webContents.on('render-process-gone', (_event, details) => {
    logWindow(`renderer stopped reason=${details.reason} code=${details.exitCode}`)
    resetPanelRenderer()
  })
  win.on('closed', resetPanelRenderer)
  attachDisplayWindows(win)

  // 正常启动在首帧就绪时显示。升级试启动仍须等健康检查通过。
  let presented = false
  const presentOnce = () => {
    if (presented || trialNonce || VITE_DEV_SERVER_URL) return
    presented = true
    showMainWindow()
  }
  win.once('ready-to-show', () => {
    logWindow('first frame')
    presentOnce()
  })

  if (VITE_DEV_SERVER_URL) { // #298
    win.loadURL(VITE_DEV_SERVER_URL)
    // Open devTool if the app is not packaged
    win.webContents.openDevTools()
    // 开发环境延迟较短
    setTimeout(() => {
      showMainWindow()
    }, 3500)
  } else {
    try {
      rendererUrl = await startRendererServer(RENDERER_DIST)
      win.loadURL(rendererUrl)
    } catch (err) {
      console.error(`[renderer] ${err instanceof Error ? err.message : String(err)}`)
      rendererUrl = pathToFileURL(indexHtml).href
      win.loadFile(indexHtml)
    }
  }

  // 试启动期间只允许一次确认，不因页面重载重复写入。
  let checkingStartup = false
  win.webContents.on('did-finish-load', () => {
    logWindow('loaded')
    win?.webContents.send('main-process-message', new Date().toLocaleString())
    if (trialNonce) {
      if (checkingStartup) return
      checkingStartup = true
      void confirmPortableStartup({
        appDir, nonce: trialNonce, version: app.getVersion(), target: releaseTarget,
        healthy: async () => Boolean(win && !win.isDestroyed() && isCppRuntimeRunning() &&
          isKinematicsRunning() && await win.webContents.executeJavaScript('Boolean(document.querySelector("#root > *"))')),
      }).then(() => {
        trialNonce = undefined
        cancelSoftwareUpdate()
        showMainWindow()
        void reportLastInstallOnStartup()
      }).catch(error => {
        console.error('[update] 试启动失败', error)
        app.exit(1)
      })
      return
    }

    // 部分窗口管理器没有上报首帧时，在载入完成后显示。
    presentOnce()
  })

}

app.whenReady().then(async () => {
  // 卸载程序没来得及挪回来的工程先放回 Project，再列工程、启动 C++
  await restoreKeptProjectsOnStartup()
  await checkProjectsRootWritableOnStartup()
  // 当前登录用户名（不是显示名）写进发给 C++ 的报文的 userName（操作日志的操作人）
  registerAuthHandlers({
    onSessionChange: (session) => {
      getCsocketApiService().configure({ userName: session?.user.username })
    },
  })
  registerProjectHandlers()
  registerAssetHandlers()
  if (trialNonce) beginSoftwareUpdate()
  const panel = registerPanelHandlers(() => win, () => rendererUrl, panelWorkerEnv)
  getCsocketApiService().setPanelStatusSource(() => panel.status.state, panelMotionFence, panelStopGeneration, interruptPanelJog)
  registerCppSocketHandlers(observePanelStop)
  // 主备热备：接进本机 C++ 的指令收发；每次启动都是关的，在主备页手动开启
  registerHaHandlers(getCsocketApiService())
  registerKinematicsHandlers()
  registerConfigHandlers()
  registerToolHandlers()
  registerRecordingHandlers()
  registerAiBridgeHandlers()
  startAiAgent()
  registerUpdateHandlers()
  // 然后创建主窗口（在后台加载）
  createWindow()
  // 上次在软件里升级没装成（还是旧版本）时说明原因
  if (!trialNonce) void reportLastInstallOnStartup()
})

// 关窗可能因未保存的修改而取消。等所有窗口确认关闭后再停服务，避免重复清理。
app.on('will-quit', event => {
  shutdownPanel(event)
  if (event.defaultPrevented) return
  shutdownHa()
  shutdownCppSocket()
  shutdownKinematics()
  shutdownAiBridge()
  shutdownAiAgent()
  stopRendererServer()
})

app.on('window-all-closed', () => {
  win = null
  if (process.platform !== 'darwin') app.quit()
})

app.on('second-instance', () => {
  if (win) {
    // Focus on the main window if the user tried to open another
    if (win.isMinimized()) win.restore()
    win.focus()
  }
})

app.on('activate', () => {
  const allWindows = BrowserWindow.getAllWindows()
  if (allWindows.length) {
    allWindows[0].focus()
  } else {
    createWindow()
  }
})

