import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { PanelSupervisor } from '../electron/main/panel/supervisor'
import type { PanelInput, PanelStatus } from '../shared/panel/types'

class Child extends EventEmitter {
  postMessage = vi.fn()
  kill = vi.fn()
}

const setup = (enabled: boolean) => {
  const consoleId = 'desk1'
  const children: Child[] = []
  const events: (PanelStatus | PanelInput)[] = []
  const fork = vi.fn(() => {
    const child = new Child()
    children.push(child)
    return child
  })
  const motion = vi.fn()
  const manager = new PanelSupervisor(enabled, consoleId, fork, s => events.push(s), e => events.push(e), motion)
  manager.start()
  return { manager, children, events, fork, consoleId, motion }
}

afterEach(() => vi.useRealTimers())

it('重连前离线调整的灵敏度优先下发到新进程', () => {
  vi.useFakeTimers()
  const { manager, children } = setup(true)
  manager.setDiagnostic(true)
  const initial = { p: 85, r: 80, y: 50 }
  manager.setSensitivity(initial)
  expect(children[0].postMessage).toHaveBeenCalledWith({ type: 'sensitivity', value: initial })
  children[0].emit('exit', 0)
  const latest = { p: 40, r: 60, y: 30 }
  manager.setSensitivity(latest)
  vi.advanceTimersByTime(500)
  expect(children[1].postMessage.mock.calls).toEqual([
    [{ type: 'sensitivity', value: latest }],
    [{ type: 'diagnostic', active: true }],
  ])
  manager.stop()
})

it('运动帧只分派给当前在线会话，隔离校准与过期序号，重连重置计数', () => {
  vi.useFakeTimers()
  const { manager, children, motion, consoleId } = setup(true)
  const { session } = manager.status
  const child = children[0]
  const sample = { session, consoleId, seq: 1, at: Date.now(), values: [10, 0, 0], deltas: [0, 0],
    enabled: [true, false, false], stops: [false, false, false] }
  const emit = (frame: typeof sample) => child.emit('message', { type: 'motion', frame })
  emit(sample)
  child.emit('message', { type: 'status', status: { session, consoleId, state: 'unverified' } })
  emit(sample)
  child.emit('message', { type: 'status', status: { session, consoleId, state: 'online' } })
  emit({ ...sample, session: session - 1 })
  emit({ ...sample, consoleId: 'other' })
  expect(motion).not.toHaveBeenCalled()
  emit(sample)
  emit(sample)
  expect(motion).toHaveBeenCalledTimes(1)
  expect(motion).toHaveBeenCalledWith(sample)
  manager.setDiagnostic(true)
  emit({ ...sample, seq: 2 })
  manager.setDiagnostic(false)
  emit({ ...sample, seq: 2 })
  expect(motion).toHaveBeenCalledTimes(1)
  emit({ ...sample, seq: 3 })
  expect(motion).toHaveBeenCalledTimes(2)
  child.emit('exit', 0)
  vi.advanceTimersByTime(500)
  const next = manager.status.session
  children[1].emit('message', { type: 'status', status: { session: next, consoleId, state: 'online' } })
  children[1].emit('message', { type: 'motion', frame: { ...sample, session: next } })
  expect(motion).toHaveBeenCalledTimes(3)
  manager.stop()
})

it('关闭时不启动子进程', () => {
  const { manager, fork } = setup(false)
  expect(manager.status.state).toBe('disabled')
  expect(fork).not.toHaveBeenCalled()
})

it('页面重新挂载从状态读取当前键盘锁，换会话须重新收到解锁电平', () => {
  const { manager, children, events, consoleId } = setup(true)
  const { session } = manager.status
  const child = children[0]
  const online = { consoleId, session, state: 'online' }
  child.emit('message', { type: 'status', status: online })
  expect(manager.status.keyLocked).toBe(true)
  const key = { consoleId, session, control: 'KeyboardLock', type: 'keyup', value: 0 }
  child.emit('message', { type: 'input', input: key })
  expect(manager.status.keyLocked).toBe(false)
  expect(events.slice(-2)).toEqual([{ ...online, keyLocked: false }, key])
  child.emit('message', { type: 'status', status: { ...online } })
  expect(manager.status.keyLocked).toBe(false)
  child.emit('message', { type: 'input', input: { ...key, type: 'keydown', value: 1 } })
  expect(manager.status.keyLocked).toBe(true)
  child.emit('message', { type: 'status', status: { ...online, session: session + 1 } })
  child.emit('message', { type: 'input', input: key })
  expect(manager.status.keyLocked).toBe(true)
  expect(events.filter(e => 'type' in e && e.type === 'keyup')).toEqual([key])
})

it('子进程退出通知到达前输出通道已关闭，清除准入并重新连接', () => {
  vi.useFakeTimers()
  const { manager, children, consoleId } = setup(true)
  const child = children[0]
  const { session } = manager.status
  child.emit('message', { type: 'status', status: { consoleId, session, state: 'online' } })
  child.postMessage.mockImplementation(() => { throw new Error('IPC closed') })
  expect(() => manager.setLights(session, [])).not.toThrow()
  expect(manager.status.state).toBe('offline')
  vi.advanceTimersByTime(1_000)
  expect(children).toHaveLength(2)
  children[1].postMessage.mockImplementation(() => { throw new Error('IPC closed') })
  expect(() => manager.stop()).not.toThrow()
})

it('仅当前在线会话心跳能续期，超时撤销准入并释放按键，心跳不推给界面', () => {
  vi.useFakeTimers()
  const { manager, children, events, consoleId } = setup(true)
  const { session } = manager.status
  const child = children[0]
  const online = { consoleId, session, state: 'online' }
  child.emit('message', { type: 'status', status: online })
  const held = { type: 'keydown', value: 1, control: 'A1', consoleId, session }
  child.emit('message', { type: 'input', input: held })
  const count = events.length
  vi.advanceTimersByTime(2_000)
  child.emit('message', { type: 'heartbeat', consoleId, session })
  expect(events).toHaveLength(count)
  vi.advanceTimersByTime(2_000)
  expect(manager.status.state).toBe('online')
  child.emit('message', { type: 'heartbeat', consoleId, session: session - 1 })
  child.emit('message', { type: 'heartbeat', consoleId: 'other', session })
  child.emit('message', { type: 'status', status: online })
  vi.advanceTimersByTime(1_500)
  expect(child.kill).toHaveBeenCalledOnce()
  expect(manager.status.state).toBe('offline')
  expect(events).toContainEqual({ ...held, type: 'keyup', value: 0 })
  vi.advanceTimersByTime(500)
  expect(children).toHaveLength(2)
  expect(manager.status.session).toBeGreaterThan(session)
  manager.stop()
})

it.each(['status', 'heartbeat'] as const)('挂起恢复时 %s 在定时器运行前也会拒绝失效会话', first => {
  vi.useFakeTimers()
  const { manager, children, consoleId } = setup(true)
  const { session } = manager.status
  const child = children[0]
  child.emit('message', { type: 'status', status: { consoleId, session, state: 'online' } })
  vi.setSystemTime(Date.now() + 5_000)
  if (first === 'heartbeat') child.emit('message', { type: 'heartbeat', consoleId, session })
  expect(manager.status.state).toBe('offline')
  expect(child.kill).toHaveBeenCalledOnce()
  manager.stop()
})

it('断开清除按住的键，退避重启，拒绝旧子进程的输入/旧灯图', () => {
  vi.useFakeTimers()
  const { manager, children, events, consoleId } = setup(true)
  const child = children[0]
  const { session } = manager.status
  const online = { consoleId, session, state: 'online' as const }
  child.emit('message', { type: 'status', status: online })
  const down = { consoleId, session, type: 'keydown' as const, value: 1, control: 'A1' }
  child.emit('message', { type: 'input', input: down })
  expect(events.at(-1)).toEqual(down)
  manager.setLights(session, [{ control: 'A1', rgb: [0, 50, 0] }])
  expect(child.postMessage).toHaveBeenLastCalledWith({ type: 'lights', lamps: [{ control: 'A1', rgb: [0, 50, 0] }] })
  child.emit('exit', 1)
  expect(events).toContainEqual({ ...down, type: 'keyup', value: 0 })
  expect(manager.status.state).toBe('offline')
  vi.advanceTimersByTime(1_000)
  const next = children[1]
  expect(manager.status.session).toBeGreaterThan(session)
  child.emit('message', { type: 'status', status: online })
  expect(manager.status.state).toBe('offline')
  next.emit('message', { type: 'status', status: { ...online, session: manager.status.session } })
  next.postMessage.mockClear()
  manager.setLights(session, [{ control: 'A1', rgb: [0, 50, 0] }])
  expect(next.postMessage).not.toHaveBeenCalled()
  manager.stop()
  next.emit('exit', 0)
  vi.advanceTimersByTime(60_000)
  expect(children).toHaveLength(2)
})
