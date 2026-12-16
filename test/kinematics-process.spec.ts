import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }))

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
})

describe('kinematics process startup', () => {
  it('handles a delayed EACCES from a failed spawn without losing the successful retry', async () => {
    const { startKinematicsRuntime, isKinematicsRunning } = await import('../electron/main/kinematics/process')
    const failed = childProcess()
    const retry = childProcess(42)
    spawn.mockReturnValueOnce(failed).mockReturnValueOnce(retry)

    expect(startKinematicsRuntime()).toMatchObject({ ok: false, code: 'SPAWN_FAILED' })
    expect(isKinematicsRunning()).toBe(false)
    expect(startKinematicsRuntime()).toMatchObject({ ok: true, pid: retry.pid })

    await Promise.resolve()
    const denied = Object.assign(new Error('spawn YXZ EACCES'), { code: 'EACCES' })
    expect(() => failed.emit('error', denied)).not.toThrow()
    expect(isKinematicsRunning()).toBe(true)
    expect(startKinematicsRuntime()).toMatchObject({ ok: true, pid: retry.pid })
    expect(spawn).toHaveBeenCalledTimes(2)
  })

  it('keeps the replacement process when the previous child exits late', async () => {
    const { startKinematicsRuntime, isKinematicsRunning } = await import('../electron/main/kinematics/process')
    const previous = childProcess(41)
    const replacement = childProcess(42)
    spawn.mockReturnValueOnce(previous).mockReturnValueOnce(replacement)

    expect(startKinematicsRuntime()).toMatchObject({ ok: true, pid: previous.pid })
    previous.killed = true
    expect(startKinematicsRuntime()).toMatchObject({ ok: true, pid: replacement.pid })
    previous.emit('exit', null, 'SIGTERM')
    expect(isKinematicsRunning()).toBe(true)
    replacement.emit('exit', 0, null)
    expect(isKinematicsRunning()).toBe(false)
  })
})
