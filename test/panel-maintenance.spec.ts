import { createHash } from 'node:crypto'
import { createSocket, type RemoteInfo, type Socket } from 'node:dgram'
import { EventEmitter, once } from 'node:events'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { openPanelWorker } from '../electron/hardware-service/udp'
import { inspectPanelFirmwarePackage } from '../electron/main/panel/firmware-package'
import { PanelSupervisor } from '../electron/main/panel/supervisor'
import type { PanelWorkerMessage } from '../shared/panel/types'

afterEach(() => vi.useRealTimers())

it('升级包须为非空文件，返回修改时间供现场核对', async () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'test-firmware-'))
  try {
    const file = path.join(folder, 'keyupdate.bin')
    expect(await inspectPanelFirmwarePackage(file)).toEqual({ state: 'missing' })
    writeFileSync(file, '')
    expect(await inspectPanelFirmwarePackage(file)).toEqual({ state: 'missing' })
    expect(await inspectPanelFirmwarePackage(folder)).toEqual({ state: 'missing' })
    writeFileSync(file, Buffer.from([1, 2, 3]))
    utimesSync(file, 1_800_000_000, 1_800_000_000)
    expect(await inspectPanelFirmwarePackage(file)).toEqual({ state: 'found', modifiedAt: 1_800_000_000_000 })
    expect(await inspectPanelFirmwarePackage(path.join(file, 'child'))).toEqual({ state: 'unknown' })
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

it('区分中间层的发送和监听端口，合并 DMX、固件版本和输入快照，仅处理本次升级应答', async () => {
  const command = createSocket('udp4')
  const reports = createSocket('udp4')
  const bind = async (socket: Socket) => {
    const bound = once(socket, 'listening')
    socket.bind(0, '127.0.0.1')
    await bound
  }
  await Promise.all([bind(command), bind(reports)])
  const packets: { data: Buffer; peer: RemoteInfo }[] = []
  command.on('message', (data, peer) => packets.push({ data, peer }))
  const messages: PanelWorkerMessage[] = []
  let close!: () => void
  const closed = new Promise<void>(done => { close = done })
  const worker = openPanelWorker({
    hostPort: 0, boardPort: command.address().port, consoleId: 'test', session: 1,
    profile: { algorithm: 'sha256', digest: 'binary', challenge: 'digits8', secret: 'test-only' },
    publish: message => messages.push(message), closed: close,
  })
  const wait = (check: () => void) => vi.waitFor(check, { timeout: 4_000, interval: 10 })
  const wrote = (text: string) => packets.filter(p => p.data.toString() === text)
  try {
    worker.handle({ type: 'diagnostic', active: true })
    const sensitivity = { p: 100, r: 35, y: 70 }
    worker.handle({ type: 'sensitivity', value: sensitivity })
    await wait(() => expect(packets.some(p => p.data.subarray(0, 6).toString() === 'check+')).toBe(true))
    const challenge = packets.find(p => p.data.subarray(0, 6).toString() === 'check+')!
    const emit = (data: Buffer, socket = reports) => new Promise<void>((resolve, reject) => {
      socket.send(data, challenge.peer.port, '127.0.0.1', err => err ? reject(err) : resolve())
    })
    const digest = createHash('sha256').update(challenge.data.subarray(6)).update('test-only').digest()
    await emit(Buffer.concat([Buffer.from([6]), digest]))
    await wait(() => expect(wrote('key+request').length).toBeGreaterThan(1))
    const input = Buffer.alloc(256)
    input[0] = 2
    input[127] = 45
    input.writeInt8(-45, 71)
    input[253] = 17
    await emit(input)
    await wait(() => expect(messages).toContainEqual(expect.objectContaining({ status: expect.objectContaining({ state: 'online' }) })))
    expect(messages.find(m => m.type === 'motion')?.frame).toMatchObject({ values: [-45, 0, 0], sensitivity })
    const dmx = Buffer.alloc(513)
    dmx[0] = 0xcc
    dmx[512] = 0xae
    await emit(Buffer.from([5, 1]))
    await emit(dmx, command) // 授权后来自命令接收端口的包也应丢弃。
    await emit(dmx)
    await emit(dmx)
    await wait(() => {
      const frame = messages.filter(m => m.type === 'diagnostics').at(-1)
      expect(frame?.snapshot.input).toMatchObject({ hardware: 17, fader27: 45, cached: false, motionValues: [-45, 0, 0] })
      expect(frame?.snapshot.dmx).toMatchObject({ sequence: 2, startCode: 0xcc })
      expect(frame?.snapshot.dmx?.channels).toHaveLength(512)
      expect(frame?.snapshot.dmx?.channels[511]).toBe(0xae)
    })
    worker.handle({ type: 'firmware-upgrade' })
    worker.handle({ type: 'firmware-upgrade' })
    await wait(() => expect(wrote('update+key+/opt/keyupdate.bin')).toHaveLength(1))
    await emit(Buffer.from([5, 2]), command)
    await emit(Buffer.from([5, 0]))
    await emit(Buffer.from([5, 3]))
    await emit(Buffer.from([0x10, 4, 9]))
    await closed
    expect(packets.at(-1)?.data.toString()).toBe('update+key+/opt/keyupdate.bin')
    expect(messages.filter(m => m.type === 'firmware-result')).toEqual([{ type: 'firmware-result', code: 0 }])
    expect(messages).toContainEqual({ type: 'firmware-version', major: 4, minor: 9 })
  } finally {
    worker.handle({ type: 'shutdown' })
    await closed
    command.close()
    reports.close()
  }
})

it('升级过程中保持运动不可用，300 秒超时后旧进程应答不能改变结果', () => {
  vi.useFakeTimers()
  const child = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: vi.fn() })
  const supervisor = new PanelSupervisor(true, 'desk', () => child, () => {}, () => {})
  supervisor.start()
  const session = supervisor.status.session
  const online = { type: 'status', status: { state: 'online', session, consoleId: 'desk' } }
  child.emit('message', online)
  expect(supervisor.startFirmwareUpgrade(session)).toBe(false)
  supervisor.setDiagnostic(true)
  expect(supervisor.startFirmwareUpgrade(session - 1)).toBe(false)
  expect(supervisor.startFirmwareUpgrade(session)).toBe(true)
  expect(supervisor.startFirmwareUpgrade(session)).toBe(false)
  child.emit('message', online)
  vi.advanceTimersByTime(299_999)
  expect(child.kill).not.toHaveBeenCalled()
  expect(supervisor.status.state).toBe('offline')
  expect(supervisor.diagnostics().upgrade.state).toBe('pending')
  vi.advanceTimersByTime(1)
  expect(child.kill).toHaveBeenCalledOnce()
  child.emit('message', { type: 'firmware-result', code: 0 })
  expect(supervisor.diagnostics().upgrade.state).toBe('timeout')
  supervisor.stop()
})

it.each([0, 2])('升级状态码 %i 单独保存；新会话用实际板卡的版本和输入', code => {
  vi.useFakeTimers()
  const fork = () => Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: vi.fn() })
  const first = fork()
  const second = fork()
  const children = [first, second]
  const supervisor = new PanelSupervisor(true, 'desk', () => children.shift()!, () => {}, () => {})
  supervisor.start()
  const status = (child: typeof first) => child.emit('message', { type: 'status', status: {
    state: 'online', session: supervisor.status.session, consoleId: 'desk',
  } })
  status(first)
  supervisor.setDiagnostic(true)
  expect(supervisor.startFirmwareUpgrade(supervisor.status.session)).toBe(true)
  first.emit('message', { type: 'firmware-result', code })
  first.emit('message', { type: 'firmware-result', code: 3 })
  first.emit('message', { type: 'firmware-version', major: 1, minor: 1 })
  const state = code === 0 ? 'success' : 'error'
  expect(supervisor.diagnostics().upgrade).toEqual({ state, code })
  first.emit('exit', 0)
  vi.advanceTimersByTime(500)
  expect(supervisor.status.state).toBe('offline')
  status(second)
  second.emit('message', { type: 'diagnostics', snapshot: { input: { cached: false, major: 2, minor: 2 } } })
  expect(supervisor.diagnostics().version).toBeUndefined()
  expect(supervisor.diagnostics().input).toMatchObject({ major: 2, minor: 2 })
  second.emit('message', { type: 'firmware-version', major: 2, minor: 3 })
  second.emit('message', { type: 'diagnostics', snapshot: { input: { cached: false, major: 2, minor: 2 } } })
  expect(supervisor.diagnostics().version).toEqual({ major: 2, minor: 3 })
  expect(supervisor.diagnostics().upgrade).toEqual({ state, code })
  supervisor.stop()
})

it('休眠恢复时回包先于计时器到达也不能把超时升级标为成功', () => {
  vi.useFakeTimers()
  const child = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: vi.fn() })
  const supervisor = new PanelSupervisor(true, 'desk', () => child, () => {}, () => {})
  supervisor.start()
  child.emit('message', { type: 'status', status: { ...supervisor.status, state: 'online' } })
  supervisor.setDiagnostic(true)
  expect(supervisor.startFirmwareUpgrade(supervisor.status.session)).toBe(true)
  vi.setSystemTime(Date.now() + 300_001)
  child.emit('message', { type: 'firmware-result', code: 0 })
  expect(supervisor.diagnostics().upgrade.state).toBe('timeout')
  supervisor.stop()
})
