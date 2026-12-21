import { spawn } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ReleaseTarget } from '../../../shared/release-targets.mjs'

/** NSIS 静默安装，装完自动打开（参数同 electron-updater 的 NsisUpdater） */
export const NSIS_SILENT_ARGS = ['--updated', '/S', '--force-run'] as const

export const spawnDetached = (file: string, args: readonly string[]): Promise<void> =>
  new Promise((resolve, reject) => {
    const child = spawn(file, [...args], { detached: true, stdio: 'ignore' })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })

// 控台直接运行当前目录内的程序。更新程序使用同一用户身份，先在旧版本运行时解包、校验。
export const LINUX_INSTALL_HELPER = 'linux/portable-update.cjs'
const PREPARE_TIMEOUT_MS = 15 * 60 * 1000

// 助手和重启后的程序使用不同工作目录，保留现场指定的相对路径原本指向的位置。
export function portableEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...environment }
  for (const key of ['YZ_PROJECT_ROOT', 'YZ_CONFIGS_ROOT', 'YZ_USERS_FILE', 'YZ_HA_SETTINGS_FILE']) {
    const value = env[key]?.trim()
    if (value) env[key] = path.resolve(value)
  }
  return env
}

/** 与 portable-update.cjs 写入 install-result.txt 的数值对应。 */
export const LINUX_INSTALL_EXIT = {
  ok: 0,
  prepare: 10,
  replaceFailed: 20,
  startupFailed: 21,
  recoveryFailed: 22,
  appStillRunning: 30,
} as const

export const describeLinuxInstallExit = (code: number): string => {
  switch (code) {
    case LINUX_INSTALL_EXIT.ok:
      return '更新程序报告已完成，但软件版本没有变化'
    case LINUX_INSTALL_EXIT.prepare:
      return '更新准备失败，未替换程序'
    case LINUX_INSTALL_EXIT.replaceFailed:
      return '程序替换失败，已自动恢复原版本'
    case LINUX_INSTALL_EXIT.startupFailed:
      return '目标版本未能正常启动，已自动恢复原版本'
    case LINUX_INSTALL_EXIT.recoveryFailed:
      return '自动恢复未完成，请保留原目录和备份，联系维护人员'
    case LINUX_INSTALL_EXIT.appStillRunning:
      return '原程序没有按时退出，未替换程序'
    default:
      return `更新过程出错（退出码 ${code}）`
  }
}

const accessible = (file: string, mode: number, directory = false) => {
  try {
    accessSync(file, mode)
    const stat = statSync(file)
    return directory ? stat.isDirectory() : stat.isFile()
  } catch {
    return false
  }
}

export const linuxInstallUnsupportedReason = (input: {
  execPath: string
  resourcesPath: string
  updatesRoot: string
  canAccess?: typeof accessible
}): string | null => {
  const canAccess = input.canAccess ?? accessible
  const appDir = path.dirname(input.execPath)
  if (!canAccess(appDir, constants.W_OK | constants.X_OK, true)) return '程序目录不可写，请检查当前用户的权限'
  if (!canAccess(path.join(input.resourcesPath, LINUX_INSTALL_HELPER), constants.R_OK)) {
    return '程序目录缺少更新助手，请检查部署文件是否完整'
  }
  if (!['/usr/bin/tar', '/bin/tar'].some(file => canAccess(file, constants.X_OK))) {
    return '缺少可执行的 tar 归档工具'
  }
  const relative = path.relative(appDir, input.updatesRoot)
  if (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)) {
    return '升级包缓存位于程序目录内，请将缓存移到程序目录外'
  }
  return null
}

export class InstallPreparationError extends Error {
  constructor(message: string, readonly code = 'LAUNCH_FAILED') {
    super(message)
  }
}

export type LinuxInstallRequest = {
  appPid: number
  execPath: string
  resourcesPath: string
  packageDir: string
  archiveSize: number
  version: string
  target: ReleaseTarget
  arch: string
  resultFile: string
  logFile: string
  relaunchArgs: string[]
  environment: NodeJS.ProcessEnv
  motionBlock: () => string | null
  prepareTimeoutMs?: number
}

/**
 * 更新助手是已装软件中的独立脚本。它先验证、解包并回复 READY，
 * 收到 GO 后才会等待旧程序退出并替换文件。准备失败时保留应用和运行服务。
 */
export const launchLinuxInstall = async (request: LinuxInstallRequest): Promise<void> => {
  const { appPid, packageDir, version, target, arch, relaunchArgs, resultFile, logFile } = request
  const appDir = path.dirname(request.execPath)
  const updatesRoot = path.dirname(resultFile)
  const space = await fs.statfs(appDir, { bigint: true })
  if (space.bavail * space.bsize < BigInt(request.archiveSize)) {
    throw new InstallPreparationError('程序所在磁盘空间不足，请清理空间后重试')
  }
  await fs.mkdir(updatesRoot, { recursive: true })
  await fs.rm(resultFile, { force: true })
  const helper = path.join(request.resourcesPath, LINUX_INSTALL_HELPER)
  const args = { appDir, appPid, packageDir, version, target, arch, relaunchArgs, resultFile, logFile }

  await new Promise<void>((resolve, reject) => {
    const child = spawn(request.execPath, [helper, JSON.stringify(args)], {
      cwd: updatesRoot,
      env: { ...portableEnvironment(request.environment), ELECTRON_RUN_AS_NODE: '1' },
      detached: true,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    let finished = false
    let line = ''
    const timeout = setTimeout(() => {
      finish(new InstallPreparationError('更新准备超时，请检查磁盘状态后重试'))
    }, request.prepareTimeoutMs ?? PREPARE_TIMEOUT_MS)
    const finish = (error?: Error) => {
      if (finished) return
      finished = true
      clearTimeout(timeout)
      // 关闭输入且未发送 GO 时，助手会放弃准备并自行清理。
      child.stdin.destroy()
      child.stdout.destroy()
      child.unref()
      if (error) reject(error)
      else resolve()
    }
    child.once('error', finish)
    child.stdin.once('error', finish)
    child.stdout.once('error', finish)
    child.once('close', () => finish(new InstallPreparationError('更新助手意外退出，请查看更新记录')))
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      line += chunk
      if (line.length > 4096) return finish(new InstallPreparationError('更新助手响应过长'))
      if (!line.includes('\n')) return
      child.stdout.pause()
      const reply = line.split('\n', 1)[0].trim()
      if (reply !== 'READY') {
        const reason = reply.startsWith('ERROR ') ? reply.slice(6).trim() : '更新助手响应异常'
        return finish(new InstallPreparationError(reason))
      }
      const blocked = request.motionBlock()
      if (blocked) return finish(new InstallPreparationError(blocked, 'AXIS_MOVING'))
      child.stdin.end('GO\n', finish)
    })
  })
}
