import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }))

const { createServer } = vi.hoisted(() => ({ createServer: vi.fn() }))
vi.mock('node:net', () => ({ default: { createServer } }))
vi.mock('node:child_process', () => ({ spawn, execFileSync: () => '' }))
vi.mock('node:fs', () => ({
  default: {
    existsSync: () => true,
    mkdirSync: vi.fn(),
    accessSync: vi.fn(),
    constants: { X_OK: 1 },
  },
}))
vi.mock('electron', () => ({ app: { getPath: () => '/opt/yzapp/yzapp' } }))

const childProcess = (pid?: number) =>
  Object.assign(new EventEmitter(), { pid, killed: false })

beforeEach(() => {
  vi.resetModules()
  spawn.mockReset()
  createServer.mockReset()
  createServer.mockImplementation(() => Object.assign(new EventEmitter(), {
    listen: (_opts: unknown, ready: () => void) => ready(),
    close: (done: () => void) => done(),
  }))
})

afterEach(() => vi.unstubAllGlobals())

describe('kinematics process startup', () => {
  it('Linux 端口被占用时不启动，释放后并发请求只启动一次', async () => {
    vi.stubGlobal('process', { ...process, platform: 'linux', stderr: process.stderr })
    const { startKinematicsRuntime } = await import('../electron/main/kinematics/process')
    const probe = Object.assign(new EventEmitter(), { listen: vi.fn() })
    createServer.mockReturnValueOnce(probe)
    const blocked = startKinematicsRuntime()
    expect(probe.listen).toHaveBeenCalledWith({ host: '127.0.0.1', port: 5000, exclusive: true }, expect.any(Function))
    probe.emit('error', Object.assign(new Error('already in use'), { code: 'EADDRINUSE' }))
    await expect(blocked).resolves.toMatchObject({ code: 'SPAWN_FAILED', message: expect.stringContaining('127.0.0.1:5000') })
    expect(spawn).not.toHaveBeenCalled()
    spawn.mockReturnValue(childProcess(43))
    const [first, next] = await Promise.all([startKinematicsRuntime(), startKinematicsRuntime()])
    expect(first).toMatchObject({ ok: true, pid: 43 })
    expect(next).toBe(first)
    expect(spawn).toHaveBeenCalledTimes(1)
  })

  it('Linux 预检未完成时退出应用不会再启动 YXZ', async () => {
    vi.stubGlobal('process', { ...process, platform: 'linux', stderr: process.stderr })
    const { startKinematicsRuntime, stopKinematicsRuntime } = await import('../electron/main/kinematics/process')
    const result = startKinematicsRuntime()
    stopKinematicsRuntime()
    await expect(result).resolves.toMatchObject({ ok: false, code: 'SPAWN_FAILED' })
    expect(spawn).not.toHaveBeenCalled()
  })

  it('handles a delayed EACCES from a failed spawn without losing the successful retry', async () => {
    const { startKinematicsRuntime, isKinematicsRunning } = await import('../electron/main/kinematics/process')
    const failed = childProcess()
    const retry = childProcess(42)
    spawn.mockReturnValueOnce(failed).mockReturnValueOnce(retry)

    expect(await startKinematicsRuntime()).toMatchObject({ ok: false, code: 'SPAWN_FAILED' })
    expect(isKinematicsRunning()).toBe(false)
    expect(await startKinematicsRuntime()).toMatchObject({ ok: true, pid: retry.pid })

    await Promise.resolve()
    const denied = Object.assign(new Error('spawn YXZ EACCES'), { code: 'EACCES' })
    expect(() => failed.emit('error', denied)).not.toThrow()
    expect(isKinematicsRunning()).toBe(true)
    expect(await startKinematicsRuntime()).toMatchObject({ ok: true, pid: retry.pid })
    expect(spawn).toHaveBeenCalledTimes(2)
  })

  it('keeps the replacement process when the previous child exits late', async () => {
    const { startKinematicsRuntime, isKinematicsRunning } = await import('../electron/main/kinematics/process')
    const previous = childProcess(41)
    const replacement = childProcess(42)
    spawn.mockReturnValueOnce(previous).mockReturnValueOnce(replacement)

    expect(await startKinematicsRuntime()).toMatchObject({ ok: true, pid: previous.pid })
    previous.killed = true
    expect(await startKinematicsRuntime()).toMatchObject({ ok: true, pid: replacement.pid })
    previous.emit('exit', null, 'SIGTERM')
    expect(isKinematicsRunning()).toBe(true)
    replacement.emit('exit', 0, null)
    expect(isKinematicsRunning()).toBe(false)
  })
})
