import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { app } from 'electron'
import { KINEMATICS_HOST, KINEMATICS_PORT } from '../../../shared/kinematics/protocol'
import {
  kinematicsExeName,
  resolveKinematicsExePathFrom,
  resolveKinematicsWorkDirFrom,
} from '../../../shared/kinematics/resolve-exe'
import { parseListeningPids } from './parse-port'

let child: { proc: ChildProcess; exited: AbortController } | null = null
type StartResult =
  | { ok: true; path: string; pid: number; cwd: string; exited: AbortSignal }
  | { ok: false; code: 'EXE_NOT_FOUND' | 'SPAWN_FAILED'; message: string }

let starting: Promise<StartResult> | null = null
let generation = 0

// Linux 不能在 YXZ 解包时误连同端口上的其他服务。试绑后立即关闭，不向已有服务发请求。
const checkPortAvailable = (): Promise<void> => new Promise((resolve, reject) => {
  const probe = net.createServer((socket) => socket.destroy())
  probe.once('error', reject)
  probe.listen({ host: KINEMATICS_HOST, port: KINEMATICS_PORT, exclusive: true }, () => {
    probe.close(() => resolve())
  })
})

const spawnError = (error: unknown): string => {
  const code = (error as NodeJS.ErrnoException)?.code
  if (code === 'EADDRINUSE') return `YXZ 端口 ${KINEMATICS_HOST}:${KINEMATICS_PORT} 已被占用`
  if (code === 'EACCES') return 'YXZ 没有执行权限'
  return code ? `YXZ 启动失败（${code}）` : 'YXZ 启动失败'
}

// 正式构建移除了 console，写入启动脚本重定向的 yzapp.log。
const logFailure = (message: string) => {
  process.stderr.write(`[${new Date().toISOString()}] [kinematics] ${message}\n`)
}

/** 运动学程序的当前目录，也是 YXZ_call.json / YXZ.json 所在的目录（见 resolveKinematicsWorkDirFrom） */
export const resolveKinematicsCwd = (): string =>
  resolveKinematicsWorkDirFrom({
    platform: process.platform,
    dev: process.env.IS_DEV === 'true',
    exePath: resolveKinematicsExePath(),
    userDataDir: app.getPath('userData'),
  })

/** 同 resolveKinematicsCwd，没有就建（Linux 打包版在用户数据目录里） */
export const ensureKinematicsCwd = (): string => {
  const cwd = resolveKinematicsCwd()
  fs.mkdirSync(cwd, { recursive: true })
  return cwd
}

export const resolveKinematicsExePath = (): string =>
  resolveKinematicsExePathFrom({
    exeName: kinematicsExeName(process.platform),
    installDir: path.dirname(app.getPath('exe')),
    projectDir: process.env.APP_ROOT?.trim(),
    dev: process.env.IS_DEV === 'true',
  })

export const isKinematicsRunning = (): boolean =>
  Boolean(child?.proc.pid && !child.proc.killed)

// 应用预启动与首次耦合可能同时请求启动，复用同一次检查。
export const startKinematicsRuntime = (): Promise<StartResult> => {
  if (starting) return starting
  const current = generation
  starting = startOnce(current).finally(() => {
    if (current === generation) starting = null
  })
  return starting
}

const startOnce = async (current: number): Promise<StartResult> => {
  if (isKinematicsRunning()) {
    return {
      ok: true,
      path: resolveKinematicsExePath(),
      pid: child!.proc.pid!,
      cwd: resolveKinematicsCwd(),
      exited: child!.exited.signal,
    }
  }

  const exePath = resolveKinematicsExePath()
  if (!fs.existsSync(exePath)) {
    return { ok: false, code: 'EXE_NOT_FOUND', message: `Kinematics exe not found: ${exePath}` }
  }

  try {
    if (process.platform !== 'win32') fs.accessSync(exePath, fs.constants.X_OK)
    if (process.platform === 'linux') {
      await checkPortAvailable()
      if (current !== generation) return { ok: false, code: 'SPAWN_FAILED', message: 'YXZ 已停止' }
    }
    freeForeignPortListeners(KINEMATICS_PORT)
    const cwd = ensureKinematicsCwd()
    const proc = spawn(exePath, [], {
      cwd,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
      detached: false,
    })
    // 只提取动态库版本，不把整段 stderr 或临时解包路径传给界面。
    let stderr = ''
    proc.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-4096)
    })
    const exited = new AbortController()
    const finish = (message: string) => {
      if (exited.signal.aborted) return
      if (!child || child.proc === proc) logFailure(message)
      if (child?.proc === proc) child = null
      exited.abort(message)
    }
    // 即使没拿到 PID，spawn 仍可能稍后触发 error。
    proc.on('error', (err) => finish(spawnError(err)))
    const pid = proc.pid
    if (!pid) {
      return { ok: false, code: 'SPAWN_FAILED', message: '未获取到 YXZ 进程号' }
    }
    child = { proc, exited }
    proc.on('exit', (code, signal) => {
      const missing = stderr.match(/\b((?:GLIBCXX|GLIBC|CXXABI)_\d+(?:\.\d+)+)\b.{0,8}not found/i)?.[1]
      const reason = signal ? `信号 ${signal}` : `退出码 ${code}`
      const message = missing ? `系统缺少 ${missing}，YXZ 已退出（${reason}）` : `YXZ 已退出（${reason}）`
      finish(message)
    })
    console.info(`[kinematics] started pid=${pid} path=${exePath} cwd=${cwd}`)
    return { ok: true, path: exePath, pid, cwd, exited: exited.signal }
  } catch (err) {
    const message = spawnError(err)
    logFailure(message)
    return { ok: false, code: 'SPAWN_FAILED', message }
  }
}

const freeForeignPortListeners = (port: number): void => {
  if (process.platform !== 'win32') return
  let output = ''
  try {
    output = execFileSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8' })
  } catch (err) {
    console.error(`[kinematics] netstat failed: ${String(err)}`)
    return
  }
  for (const pid of parseListeningPids(output, port)) {
    if (child?.proc.pid === pid) continue
    console.warn(`[kinematics] freeing port ${port} pid=${pid}`)
    killWindowsTree(pid)
  }
}

const killWindowsTree = (pid: number): void => {
  try {
    execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    })
  } catch {
    /* already gone */
  }
}

const killKinematicsImage = (): void => {
  if (process.platform !== 'win32') return
  const exeName = path.basename(resolveKinematicsExePath())
  if (!exeName) return
  try {
    execFileSync('taskkill', ['/IM', exeName, '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    })
  } catch {
    /* none running */
  }
}

export const stopKinematicsRuntime = (): void => {
  generation++
  starting = null
  const proc = child?.proc
  const pid = proc?.pid
  child?.exited.abort('YXZ 已停止')
  child = null
  try {
    if (process.platform === 'win32') {
      if (pid) killWindowsTree(pid)
      freeForeignPortListeners(KINEMATICS_PORT)
      killKinematicsImage()
    } else if (proc) {
      proc.kill('SIGTERM')
      setTimeout(() => {
        try {
          if (!proc.killed) proc.kill('SIGKILL')
        } catch {
          /* ignore */
        }
      }, 2000).unref?.()
    }
  } catch (err) {
    console.error(`[kinematics] stop failed: ${String(err)}`)
  }
}
