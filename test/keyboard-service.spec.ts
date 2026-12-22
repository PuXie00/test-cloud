import { EventEmitter } from 'node:events'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'

const port = Object.assign(new EventEmitter(), { connected: true })
const { spawn, write, command } = vi.hoisted(() => ({
  spawn: vi.fn(), write: vi.fn(), command: vi.fn(),
}))
vi.mock('node:process', () => ({ default: port }))
vi.mock('node:fs', () => ({
  existsSync: (name: string) => name.endsWith('ibus.addr'),
  mkdirSync: vi.fn(), writeFileSync: write, renameSync: vi.fn(), rmSync: vi.fn(),
}))
vi.mock('node:child_process', () => ({
  spawn,
  execFile(program: string, args: string[], _options: unknown, done: (error: unknown, value: unknown) => void) {
    Promise.resolve(command(program, args)).then(stdout => done(null, { stdout }), error => done(error, null))
  },
}))

afterEach(() => {
  port.emit('disconnect')
  port.removeAllListeners()
  vi.resetAllMocks()
  vi.resetModules()
})

async function launch(existing = false) {
  const home = path.join(tmpdir(), 'yzapp-keyboard-abc123')
  Object.assign(port, {
    env: { HOME: home, IBUS_ADDRESS_FILE: path.join(home, 'ibus.addr') },
    connected: true, send: vi.fn(), stderr: { write: vi.fn() },
    disconnect() { port.connected = false },
  })
  const calls: string[] = []
  const services: Array<{ kill: () => void }> = []
  spawn.mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), {
      pid: 1234,
      kill: vi.fn(() => queueMicrotask(() => child.emit('close'))),
    })
    services.push(child)
    return child
  })
  command.mockImplementation((program: string, args: string[]) => {
    const arg = args.at(-1)!
    if (args.at(-2)?.endsWith('NameHasOwner')) return existing || services.length ? '(true,)' : '(false,)'
    if (args.at(-2)?.endsWith('GetNameOwner')) return "(':1.42',)"
    if (args.at(-2)?.endsWith('GetConnectionUnixProcessID')) return '(uint32 1234,)'
    calls.push(program === 'ibus' ? arg : arg.split('.').at(-1)!)
    return '()'
  })
  await import('../electron/keyboard-service/index')
  if (!existing) await vi.waitFor(() => expect(command).toHaveBeenCalledTimes(5))
  return { calls, services, home }
}

it('unpacks the bundled keyboard into the private Onboard layout directory before launch', async () => {
  const { home } = await launch()
  const dir = path.join(home, '.local/share/onboard/layouts')
  const [, args] = spawn.mock.calls[1]
  expect(args[args.indexOf('-l') + 1]).toBe('YzConsole')
  expect(args[args.indexOf('-s') + 1]).toBe('960x310')
  for (const [name, signature] of [['YzConsole.onboard', '<keyboard id="YzConsole"'], ['YzConsole.svg', '<svg ']]) {
    const index = write.mock.calls.findIndex(([file]) => file === path.join(dir, name))
    expect(index).toBeGreaterThanOrEqual(0)
    expect(write.mock.calls[index][1]).toContain(signature)
    expect(write.mock.invocationCallOrder[index]).toBeLessThan(spawn.mock.invocationCallOrder[1])
  }
})

it('keeps the compact size on both orientations when reopening on another screen', async () => {
  const { calls } = await launch()
  for (const [mode, x, y] of [['text', 480, 762], ['password', 3960, 1602]] as const) {
    port.emit('message', { mode, x, y, width: 960, height: 310 })
    await vi.waitFor(() => expect(calls.at(-1)).toBe('Show'))
    const config = write.mock.calls.at(-1)![1]
    for (const orientation of ['landscape', 'portrait']) {
      expect(config).toContain('[org/onboard/window/' + orientation + ']\nx=' + x + '\ny=' + y + '\nwidth=960\nheight=310')
    }
    port.emit('message', { mode: 'hidden' })
    await vi.waitFor(() => expect(calls.at(-1)).toBe(mode === 'text' ? 'xkb:us::eng' : 'Hide'))
  }
})

it('runs keyboard and input method only inside the child and stops its own services on disconnect', async () => {
  const { calls, services } = await launch()
  expect(spawn.mock.calls.map(([program]) => program)).toEqual(['ibus-daemon', 'onboard'])
  const bounds = { x: 420, y: 700, width: 1080, height: 350 }
  port.emit('message', { mode: 'text', ...bounds })
  await vi.waitFor(() => expect(calls).toEqual(['libpinyin', 'Show']))
  port.emit('message', { mode: 'password', ...bounds, y: 80 })
  await vi.waitFor(() => expect(calls.slice(2)).toEqual(['Hide', 'xkb:us::eng', 'Show']))
  const config = write.mock.calls.at(-1)![1]
  expect(config).toContain('x=420\ny=80\nwidth=1080\nheight=350')
  expect(config).toContain('auto-learn=false')
  // 每次重写浮窗位置后，Ubuntu 仍须能从 IBus 实际的配置路径读取这些设置。
  const settings = write.mock.calls.filter(([file]) => ['keyfile', 'keyfile.tmp'].includes(path.basename(file)))
  expect(settings).toHaveLength(3)
  for (const [, contents] of settings) {
    expect(contents).toContain("layout='YzConsole'")
    expect(contents).toContain("[desktop/ibus/general]\nuse-system-keyboard-layout=true\npreload-engines=['xkb:us::eng', 'libpinyin']")
  }
  port.emit('message', { mode: 'hidden' })
  await vi.waitFor(() => expect(calls.at(-1)).toBe('Hide'))
  for (const [, args] of command.mock.calls.filter(([, args]) => args.includes('/org/onboard/Onboard/Keyboard'))) {
    expect(args[args.indexOf('--dest') + 1]).toBe(':1.42')
  }
  port.emit('disconnect')
  for (const service of services) expect(service.kill).toHaveBeenCalledOnce()
})

it('does not reopen a stale keyboard when a field loses focus during an engine change', async () => {
  const { calls } = await launch()
  let finish!: () => void
  command.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  port.emit('message', { mode: 'text', x: 0, y: 0, width: 960, height: 320 })
  await vi.waitFor(() => expect(finish).toBeDefined())
  port.emit('message', { mode: 'hidden' })
  finish()
  await vi.waitFor(() => expect(calls).toEqual(['Hide', 'xkb:us::eng']))
})

it('leaves an existing desktop input service alone', async () => {
  await launch(true)
  await vi.waitFor(() => expect(port.connected).toBe(false))
  expect(spawn).not.toHaveBeenCalled()
  expect(write.mock.calls.some(([file]) => file.endsWith('.onboard') || file.endsWith('.svg'))).toBe(false)
})
