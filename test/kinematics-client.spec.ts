import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { spawn, connect } = vi.hoisted(() => ({ spawn: vi.fn(), connect: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => '/opt/yzapp/yzapp' } }))
vi.mock('node:child_process', () => ({ spawn, execFileSync: () => '' }))
vi.mock('node:net', () => ({
  default: {
    connect,
    createServer: () => Object.assign(new EventEmitter(), {
      listen: (_opts: unknown, ready: () => void) => ready(),
      close: (done: () => void) => done(),
    }),
  },
}))
vi.mock('node:fs', () => ({
  default: { existsSync: () => true, mkdirSync: vi.fn(), accessSync: vi.fn(), constants: { X_OK: 1 } },
}))
vi.mock('node:fs/promises', () => ({
  default: {
    open: async () => ({ writeFile: vi.fn(), sync: vi.fn(), close: vi.fn() }),
    readFile: async () => JSON.stringify([{ index: 1, HPY: [1, 2, 3], Motor_H: [4] }]),
  },
}))

class Socket extends EventEmitter {
  destroyed = false
  setNoDelay = vi.fn()
  destroy() {
    if (this.destroyed) return
    this.destroyed = true
    this.emit('close')
  }
  write = vi.fn((data: Buffer) => this.emit('data', data))
}
const child = (pid: number) => Object.assign(new EventEmitter(), { pid, stderr: new EventEmitter(), killed: false })
const solve = async () => (await import('../electron/main/kinematics/client')).solveKinematics([{ index: 1 }])

beforeEach(async () => {
  vi.resetModules()
  spawn.mockReset()
  connect.mockReset()
  await import('../electron/main/kinematics/client')
  vi.useFakeTimers()
  vi.stubEnv('YZ_KINEMATICS_START_TIMEOUT_MS', '60000')
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('连接 YXZ', () => {
  it('进程在连接前退出立即结束等待，报告缺失的 GLIBC，下一次请求重新启动', async () => {
    const log = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    const first = child(41)
    const pending = new Socket()
    const retry = new Socket()
    spawn.mockReturnValueOnce(first).mockReturnValueOnce(child(42))
    connect.mockReturnValueOnce(pending).mockReturnValueOnce(retry)
    const result = solve()
    await vi.advanceTimersByTimeAsync(0)
    expect(connect).toHaveBeenCalledTimes(1)
    first.stderr.emit('data', Buffer.from('/tmp/_MEI/libc.so: version GLIBC_2.'))
    first.stderr.emit('data', Buffer.from('38 not found (required by python)'))
    first.emit('exit', 255, null)
    await expect(result).resolves.toMatchObject({ ok: false, code: 'SPAWN_FAILED', message: expect.stringMatching(/GLIBC_2\.38.*255/) })
    expect(log).toHaveBeenCalledWith(expect.stringContaining('GLIBC_2.38'))
    expect(log.mock.calls[0][0]).not.toContain('/tmp/_MEI')
    expect(pending.destroyed).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    const second = solve()
    await vi.advanceTimersByTimeAsync(0)
    retry.emit('connect')
    await vi.advanceTimersByTimeAsync(400)
    await expect(second).resolves.toMatchObject({ ok: true })
    expect(spawn).toHaveBeenCalledTimes(2)
  })

  it('连接稳定前 spawn 报错时返回失败，不等待 60 秒', async () => {
    const proc = child(41)
    const pending = new Socket()
    spawn.mockReturnValue(proc)
    connect.mockReturnValue(pending)
    const result = solve()
    await vi.advanceTimersByTimeAsync(0)
    pending.emit('connect')
    proc.emit('error', Object.assign(new Error('spawn EACCES'), { code: 'EACCES' }))
    await expect(result).resolves.toMatchObject({ ok: false, code: 'SPAWN_FAILED', message: expect.stringContaining('执行权限') })
    expect(pending.destroyed).toBe(true)
  })

  it('进程仍在但连接无响应时遵守启动超时', async () => {
    vi.stubEnv('YZ_KINEMATICS_START_TIMEOUT_MS', '500')
    const pending = new Socket()
    spawn.mockReturnValue(child(41))
    connect.mockReturnValue(pending)
    const result = solve()
    await vi.advanceTimersByTimeAsync(501)
    await expect(result).resolves.toMatchObject({ ok: false, code: 'START_TIMEOUT' })
    expect(pending.destroyed).toBe(true)
  })

  it('稳定期和空闲期的 socket 错误均可恢复，无需重启进程', async () => {
    const unstable = new Socket()
    const idle = new Socket()
    const retry = new Socket()
    spawn.mockReturnValue(child(41))
    connect.mockReturnValueOnce(unstable).mockReturnValueOnce(idle).mockReturnValueOnce(retry)
    const result = solve()
    await vi.advanceTimersByTimeAsync(0)
    unstable.emit('connect')
    unstable.emit('error', new Error('reset'))
    await vi.advanceTimersByTimeAsync(200)
    idle.emit('connect')
    await vi.advanceTimersByTimeAsync(400)
    await expect(result).resolves.toMatchObject({ ok: true })
    idle.emit('error', new Error('reset'))
    idle.destroy()
    const second = solve()
    await vi.advanceTimersByTimeAsync(0)
    retry.emit('connect')
    await vi.advanceTimersByTimeAsync(400)
    await expect(second).resolves.toMatchObject({ ok: true })
    expect(spawn).toHaveBeenCalledTimes(1)
  })
})
