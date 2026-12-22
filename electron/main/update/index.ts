import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, net } from 'electron'
import { movingAxisIds } from '../../../shared/csocket/axis-info'
import { RELEASE_TARGETS } from '../../../shared/release-targets.mjs'
import { UPDATE_SIGNING_PUBLIC_KEY } from '../../../shared/update/signing-key'
import {
  UPDATE_CHANNELS,
  UPDATE_PACKAGE_EXT,
  type UpdatePickedFile,
  type UpdateResult,
} from '../../../shared/update/types'
import { shutdownAiAgent } from '../ai-agent'
import { panelWorkerEnv } from '../app-env'
import { getCsocketApiService, shutdownCppSocket } from '../cSocket'
import { shutdownKinematics } from '../kinematics'
import { releaseTarget } from '../display-build'
import { beginSoftwareUpdate, cancelSoftwareUpdate } from '../panel'
import { releaseCloseGuards } from '../tool'
import { takeInstallOutcome } from './install-record'
import {
  describeLinuxInstallExit,
  launchLinuxInstall,
  linuxInstallUnsupportedReason,
  NSIS_SILENT_ARGS,
  spawnDetached,
} from './installers'
import { normalizeUpdateUrl } from './online'
import { UpdatePackageStore } from './package-store'
import { UpdateService, type InstallLaunch } from './service'

/**
 * 升级包、下载不放安装目录：
 * - Windows：%LOCALAPPDATA%\<软件名>\Updates。装新版本时卸载程序会删安装目录（只留 Project），安装程序就是从这里运行的
 * - 控台：~/.local/share/<软件名>/Updates（XDG_DATA_HOME），独立于现场部署的程序目录。
 */
const resolveUpdatesRoot = (): string => {
  const directory = RELEASE_TARGETS[releaseTarget].threeScreen ? 'Updates-three-screen' : 'Updates'
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA?.trim()
    if (localAppData) return path.join(localAppData, app.getName(), directory)
  }
  if (process.platform === 'linux') {
    const dataHome = process.env.XDG_DATA_HOME?.trim()
    const base = dataHome && path.isAbsolute(dataHome) ? dataHome : path.join(os.homedir(), '.local', 'share')
    return path.join(base, app.getName(), directory)
  }
  return path.join(app.getPath('userData'), directory)
}

/** 待更新记录、控台更新助手写入的结果和日志都在升级缓存目录中。 */
const installFiles = (root: string) => ({
  pending: path.join(root, 'pending-install.json'),
  result: path.join(root, 'install-result.txt'),
  log: path.join(root, 'install.log'),
})

/** 打开更新页面和实际安装时都检查，允许现场修复权限后直接重试。 */
const installUnsupportedReason = (updatesRoot: string): string | null => {
  if (!app.isPackaged) return '开发态不能在软件里安装'
  if (process.platform !== RELEASE_TARGETS[releaseTarget].platform) return '本机环境与发行版本不匹配'
  if (process.platform === 'win32') return null
  if (process.platform === 'linux') {
    return linuxInstallUnsupportedReason({
      execPath: process.execPath,
      resourcesPath: process.resourcesPath,
      updatesRoot,
    })
  }
  return '这个系统还不能在软件里安装'
}

/** 有轴在动就不装：装的时候要停掉 C++，设备会断开主机。没有轴数据时放行（同下载工程） */
const motionBlock = (): string | null => {
  const snapshot = getCsocketApiService().getAxisInfoSnapshot().data
  const count = Array.isArray(snapshot)
    ? movingAxisIds(snapshot as { deviceId: number; axisStatus?: number }[]).length
    : 0
  return count > 0 ? `${count} 个轴运动中，全部停止后再升级` : null
}

const launchInstaller = (root: string, pkg: InstallLaunch): Promise<void> => {
  if (process.platform !== 'linux') return spawnDetached(pkg.installerPath, NSIS_SILENT_ARGS)
  const files = installFiles(root)
  return launchLinuxInstall({
    appPid: process.pid,
    execPath: process.execPath,
    resourcesPath: process.resourcesPath,
    target: releaseTarget,
    version: pkg.version,
    arch: process.arch,
    archiveSize: pkg.archiveSize,
    motionBlock,
    // 仅通过环境传递现场板卡配置，让助手能在更新或恢复后重新启动同一控台。
    environment: { ...process.env, ...panelWorkerEnv() },
    packageDir: pkg.packageDir,
    resultFile: files.result,
    logFile: files.log,
    relaunchArgs: process.argv.slice(1),
  })
}

const broadcast = (channel: string, payload: unknown): void => {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
  }
}

let service: UpdateService | null = null

export const getUpdateService = (): UpdateService => {
  if (service) return service
  const root = resolveUpdatesRoot()
  const { platform, product } = RELEASE_TARGETS[releaseTarget]
  const target = { platform, arch: process.arch, product, target: releaseTarget }
  service = new UpdateService({
    currentVersion: app.getVersion(),
    target,
    installUnsupportedReason: () => installUnsupportedReason(root),
    store: new UpdatePackageStore(root, UPDATE_SIGNING_PUBLIC_KEY, target),
    onlineUrl: normalizeUpdateUrl(process.env.YZ_UPDATE_URL),
    downloadsDir: path.join(root, 'downloads'),
    // 走 Chromium 网络栈，跟系统代理
    fetch: (url, init) => net.fetch(url, init),
    motionBlock,
    beginSoftwareUpdate,
    cancelSoftwareUpdate,
    launchInstaller: (pkg) => launchInstaller(root, pkg),
    pendingInstallFile: installFiles(root).pending,
    stopRuntimes: () => {
      shutdownCppSocket()
      shutdownKinematics()
      shutdownAiAgent()
    },
    quit: () => {
      releaseCloseGuards()
      setImmediate(() => app.quit())
    },
    onProgress: (progress) => broadcast(UPDATE_CHANNELS.progress, progress),
    onImportProgress: (progress) => broadcast(UPDATE_CHANNELS.importProgress, progress),
  })
  return service
}

/**
 * 上次在软件里升级没装成（还是原来的版本）就告诉人原因；装成了不打扰。
 * 控台在目标程序确认启动或自动恢复后读取结果。
 */
export const reportLastInstallOnStartup = async (): Promise<void> => {
  if (!app.isPackaged) return
  const files = installFiles(resolveUpdatesRoot())
  try {
    const outcome = await takeInstallOutcome({
      pendingFile: files.pending,
      currentVersion: app.getVersion(),
      resultFile: process.platform === 'linux' ? files.result : undefined,
      describeExit: describeLinuxInstallExit,
    })
    if (!outcome) return
    const { fromVersion, toVersion } = outcome.pending
    if (outcome.ok) {
      console.info(`[update] 已从 v${fromVersion} 装到 v${toVersion}`)
      return
    }
    console.warn(`[update] 升级到 v${toVersion} 没有完成：${outcome.reason}`)
    const logHint = process.platform === 'linux' && existsSync(files.log) ? `\n\n安装记录：${files.log}` : ''
    await dialog.showMessageBox({
      type: 'warning',
      title: '升级没有完成',
      message: `更新到 v${toVersion} 没有完成，当前版本为 v${app.getVersion()}。`,
      detail: process.platform === 'linux' ? `${outcome.reason}。${logHint}` :
        `${outcome.reason}。\n\n升级包还在本机，可以在 系统设置 › 软件更新 里再装一次。`,
    })
  } catch (err) {
    console.error(`[update] 读取上次安装结果失败: ${err instanceof Error ? err.message : String(err)}`)
  }
}

const cancelled = (): UpdateResult<never> => ({ ok: false, code: 'CANCELLED', message: '已取消' })

let registered = false

export const registerUpdateHandlers = (): void => {
  if (registered) return
  registered = true

  ipcMain.handle(UPDATE_CHANNELS.status, () => getUpdateService().status())

  // 选文件和导入分开：选完界面马上能显示「正在读取 xxx」，再开始导入
  ipcMain.handle(UPDATE_CHANNELS.pickPackage, async (event): Promise<UpdateResult<UpdatePickedFile>> => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = {
      title: '选择升级包',
      properties: ['openFile' as const],
      filters: [{ name: '升级包', extensions: [UPDATE_PACKAGE_EXT.slice(1)] }],
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return cancelled()
    const filePath = result.filePaths[0]
    try {
      const { size } = await fs.stat(filePath)
      return { ok: true, data: { filePath, fileName: path.basename(filePath), sizeBytes: size } }
    } catch {
      return { ok: false, code: 'READ_FAILED', message: '无法读取升级包，请检查设备连接和读取权限' }
    }
  })

  ipcMain.handle(UPDATE_CHANNELS.scanDirectory, async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = { title: '选择升级包所在文件夹', properties: ['openDirectory' as const] }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    if (result.canceled || !result.filePaths[0]) return cancelled()
    return getUpdateService().scanDirectory(result.filePaths[0])
  })

  ipcMain.handle(UPDATE_CHANNELS.importPackage, (_event, params?: { filePath?: unknown; expectedVersion?: unknown }) => {
    const filePath = typeof params?.filePath === 'string' ? params.filePath.trim() : ''
    if (!filePath) return { ok: false, code: 'BAD_REQUEST', message: '没有指定升级包文件' }
    const expected = params?.expectedVersion
    if (expected !== undefined && typeof expected !== 'string') {
      return { ok: false, code: 'BAD_REQUEST', message: '选择的版本号格式错误' }
    }
    return getUpdateService().importPackage(filePath, expected)
  })

  ipcMain.handle(UPDATE_CHANNELS.check, () => getUpdateService().check())
  ipcMain.handle(UPDATE_CHANNELS.download, () => getUpdateService().downloadLatest())
  ipcMain.handle(UPDATE_CHANNELS.cancelDownload, () => {
    getUpdateService().cancelDownload()
    return { ok: true, data: null }
  })
  ipcMain.handle(UPDATE_CHANNELS.install, (_event, params: { version?: string } | undefined) =>
    getUpdateService().install(String(params?.version ?? '')),
  )
}
