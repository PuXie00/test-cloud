import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import type { Rectangle } from 'electron'
import { SYSTEM_KEYBOARD_SIZE, type SystemKeyboardMode } from '../../shared/system-keyboard'
import layout from './YzConsole.onboard?raw'
import geometry from './YzConsole.svg?raw'

type Command = { mode: 'hidden' } | ({ mode: Exclude<SystemKeyboardMode, 'hidden'> } & Rectangle)

const execute = promisify(execFile)
const onboard = 'org.onboard.Onboard'
const bus = 'org.freedesktop.DBus'
const layoutName = 'YzConsole'

async function call(destination: string, object: string, method: string, ...args: string[]) {
  const { stdout } = await execute('gdbus', [
    'call', '--session', '--dest', destination, '--object-path', object, '--method', method, ...args,
  ], { timeout: 2000 })
  return stdout.trim()
}

const hasOwner = async (name: string) =>
  await call(bus, '/org/freedesktop/DBus', bus + '.NameHasOwner', name) === '(true,)'

// 布局随子进程打包。系统 Onboard 无法直接读取 ASAR，只在本次启动的独立 HOME 中展开。
function prepareLayout(home: string) {
  const dir = path.join(home, '.local/share/onboard/layouts')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, layoutName + '.svg'), geometry)
  writeFileSync(path.join(dir, layoutName + '.onboard'), layout)
}

// GLib 会监听独立 HOME 下的 keyfile。一次更新两个方向的坐标，避免逐项改动时键盘跳动。
function settings(home: string) {
  const dir = path.join(home, '.config/glib-2.0/settings')
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'keyfile')
  // Ubuntu 24.04 上使用 GTK 接收触摸，22.04 保留实机验证过的默认输入方式。
  const release = existsSync('/etc/os-release') ? readFileSync('/etc/os-release', 'utf8') : ''
  const input = /^VERSION_ID="?22\.04"?$/m.test(release) ? '' : "[org/onboard/keyboard]\ninput-event-source='GTK'\n"
  // IBus 的 schema 名是 org.freedesktop.ibus.general，keyfile 用的是 schema 的实际路径。
  const defaults = `[org/onboard]
layout='${layoutName}'
use-system-defaults=false
start-minimized=true
show-status-icon=false

[org/onboard/window]
force-to-top=true
docking-enabled=false

[org/onboard/auto-show]
enabled=false

${input}
[org/onboard/typing-assistance/word-suggestions]
enabled=false
auto-learn=false
stealth-mode=true

[desktop/ibus/general]
use-system-keyboard-layout=true
preload-engines=['xkb:us::eng', 'libpinyin']
`
  writeFileSync(file, defaults)
  return ({ x, y, width, height }: Rectangle) => {
    const rect = `x=${x}\ny=${y}\nwidth=${width}\nheight=${height}\n`
    const positions = ['landscape', 'portrait'].map(name => `[org/onboard/window/${name}]\n${rect}`)
    writeFileSync(file + '.tmp', [defaults, ...positions].join('\n'))
    renameSync(file + '.tmp', file)
  }
}

function warn(error: unknown) {
  process.stderr.write(`[keyboard] ${error instanceof Error ? error.message : error}\n`)
}

async function start(home: string, address: string) {
  const children = new Set<ChildProcess>()
  let stopped = false
  // 只给自己启动的实例发消息，避免退出中的 Hide 通过 D-Bus 又拉起一份系统键盘。
  let destination = ''
  const keyboard = (action: 'Show' | 'Hide') =>
    call(destination, '/org/onboard/Onboard/Keyboard', onboard + '.Keyboard.' + action)
  let current: SystemKeyboardMode = 'hidden'
  let pending: Command | undefined
  let applying = false

  function stop(error?: unknown) {
    if (stopped) return
    stopped = true
    if (error) {
      warn(error)
      process.exitCode = 1
    }
    if (process.connected) process.disconnect?.()
    for (const child of children) {
      child.kill()
      const timer = setTimeout(() => child.kill('SIGKILL'), 2000)
      child.once('close', () => clearTimeout(timer))
    }
  }

  function service(program: string, args: string[]) {
    const child = spawn(program, args, { stdio: ['ignore', 'ignore', 'inherit'] })
    children.add(child)
    child.on('error', stop)
    child.once('close', () => {
      children.delete(child)
      stop(program + ' 已停止')
    })
    return child
  }

  // 命令串行处理，切换焦点时只执行最新请求。密码框必须等英文切换成功才显示。
  async function apply() {
    if (!destination || applying || stopped) return
    applying = true
    try {
      while (pending && !stopped) {
        const command = pending
        pending = undefined
        const { mode } = command
        if (mode === 'hidden' || (current !== 'hidden' && current !== mode)) await keyboard('Hide')
        if (stopped) break
        if (pending) continue
        if (mode !== current && (mode !== 'hidden' || current === 'text')) {
          await execute('ibus', ['engine', mode === 'text' ? 'libpinyin' : 'xkb:us::eng'], { timeout: 2000 })
        }
        current = mode
        if (command.mode !== 'hidden' && !pending && !stopped) {
          position(command)
          await keyboard('Show')
        }
      }
    } catch (error) {
      warn(error)
    } finally {
      applying = false
      if (pending) void apply()
    }
  }

  process.once('disconnect', () => stop())
  process.once('SIGTERM', () => stop())
  process.on('message', (command: Command) => {
    pending = command
    void apply()
  })
  const position = settings(home)
  try {
    if (await hasOwner(onboard) || await hasOwner('org.freedesktop.IBus')) {
      warn('当前桌面已有输入服务，跳过控台专用键盘')
      return stop()
    }
    if (stopped) return
    prepareLayout(home)
    service('ibus-daemon', [])
    const { width, height } = SYSTEM_KEYBOARD_SIZE
    const osk = service('onboard', ['-q', 'mutter', '-l', layoutName, '-s', `${width}x${height}`])
    const deadline = Date.now() + 15000
    while (!stopped && Date.now() < deadline) {
      if (existsSync(address) && await hasOwner(onboard)) {
        const reply = await call(bus, '/org/freedesktop/DBus', bus + '.GetNameOwner', onboard)
        const name = /^\('(:[0-9]+\.[0-9]+)',\)$/.exec(reply)?.[1]
        if (!name) throw new Error('无法确认 Onboard 连接')
        const owner = await call(bus, '/org/freedesktop/DBus', bus + '.GetConnectionUnixProcessID', name)
        if (owner !== `(uint32 ${osk.pid},)`) throw new Error('Onboard 已由其他进程启动')
        destination = name
        return apply()
      }
      await delay(100)
    }
    stop('等待输入服务超时')
  } catch (error) {
    stop(error)
  }
}

const home = process.env.HOME
const address = process.env.IBUS_ADDRESS_FILE
if (!process.send || !home || path.dirname(home) !== tmpdir() ||
    !/^yzapp-keyboard-[A-Za-z0-9]{6}$/.test(path.basename(home)) || address !== path.join(home, 'ibus.addr')) {
  throw new Error('缺少控台专用输入法目录')
}
// 主进程意外退出时 IPC 也会断开，由子进程回收自己启动的服务和临时配置。
process.once('exit', () => rmSync(home, { recursive: true, force: true }))
void start(home, address)
