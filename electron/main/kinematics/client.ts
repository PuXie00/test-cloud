import fs from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import {
  KINEMATICS_CALL_FILE,
  KINEMATICS_HOST,
  KINEMATICS_PORT,
  KINEMATICS_RESULT_FILE,
  KINEMATICS_SOLVE_TIMEOUT_MS,
  KINEMATICS_START_TIMEOUT_MS,
} from '../../../shared/kinematics/protocol'
import { parseKinematicsResultFile } from '../../../shared/kinematics/parse-result'
import type { KinematicsSolveResult } from '../../../shared/kinematics/types'
import {
  isKinematicsRunning,
  ensureKinematicsCwd,
  startKinematicsRuntime,
  stopKinematicsRuntime,
} from './process'

const startTimeoutMs = (): number => {
  const raw = process.env.YZ_KINEMATICS_START_TIMEOUT_MS
  const parsed = raw ? Number(raw) : NaN
  return Number.isFinite(parsed) && parsed > 0 ? parsed : KINEMATICS_START_TIMEOUT_MS
}

const solveTimeoutMs = (): number => {
  const raw = process.env.YZ_KINEMATICS_SOLVE_TIMEOUT_MS
  const parsed = raw ? Number(raw) : NaN
  return Number.isFinite(parsed) && parsed > 0 ? parsed : KINEMATICS_SOLVE_TIMEOUT_MS
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

const STABLE_CONNECT_MS = 400

let socket: net.Socket | null = null
let queue: Promise<unknown> = Promise.resolve()
let triggerSeq = 1

const err = (
  code: Extract<KinematicsSolveResult, { ok: false }>['code'],
  message: string,
): KinematicsSolveResult => ({ ok: false, code, message })

const dropSocket = (): void => {
  if (!socket) return
  socket.destroy()
  socket = null
}

const connectOnce = (host: string, port: number, remainingMs: number, exited: AbortSignal): Promise<net.Socket | null> =>
  new Promise((resolve) => {
    const next = net.connect({ host, port })
    let stable: ReturnType<typeof setTimeout> | undefined
    const finish = (connected: boolean) => {
      clearTimeout(deadline)
      clearTimeout(stable)
      exited.removeEventListener('abort', fail)
      next.off('close', fail)
      next.off('connect', onConnect)
      if (!connected) next.destroy()
      resolve(connected ? next : null)
    }
    const fail = () => finish(false)
    const onConnect = () => {
      stable = setTimeout(() => finish(!next.destroyed), STABLE_CONNECT_MS)
    }
    const deadline = setTimeout(fail, remainingMs)
    exited.addEventListener('abort', fail, { once: true })
    // 连接稳定期和两次解算之间也可能收到 ECONNRESET，始终保留错误监听。
    next.on('error', () => next.destroy())
    next.once('close', fail)
    next.once('connect', onConnect)
  })

const waitForStableConnection = async (
  host: string,
  port: number,
  timeoutMs: number,
  exited: AbortSignal,
): Promise<net.Socket | null> => {
  const deadline = Date.now() + timeoutMs
  while (!exited.aborted && Date.now() < deadline) {
    const opened = await connectOnce(host, port, deadline - Date.now(), exited)
    if (opened) return opened
    const remaining = deadline - Date.now()
    if (!exited.aborted && remaining > 0) await sleep(Math.min(200, remaining))
  }
  return null
}

const attachSocket = (next: net.Socket): void => {
  dropSocket()
  socket = next
  socket.setNoDelay(true)
  socket.on('close', () => {
    if (socket === next) socket = null
  })
}

const requestReply = (connection: net.Socket, expected: Buffer, timeoutMs: number): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    const timer = setTimeout(() => {
      cleanup()
      reject(Object.assign(new Error('solve timed out'), { code: 'SOLVE_TIMEOUT' as const }))
    }, timeoutMs)

    const onData = (chunk: Buffer) => {
      chunks.push(chunk)
      const buf = Buffer.concat(chunks)
      if (buf.equals(expected)) {
        cleanup()
        resolve(buf)
        return
      }
      const text = buf.toString('utf8')
      if (text.startsWith('{')) {
        try {
          JSON.parse(text)
          cleanup()
          resolve(buf)
        } catch {
          /* incomplete json */
        }
      }
    }
    const onClose = () => {
      cleanup()
      reject(Object.assign(new Error('connection closed'), { code: 'PROTOCOL_ERROR' as const }))
    }
    const cleanup = () => {
      clearTimeout(timer)
      connection.off('data', onData)
      connection.off('close', onClose)
      connection.off('error', onClose)
    }
    connection.on('data', onData)
    connection.on('close', onClose)
    connection.on('error', onClose)
    try {
      connection.write(expected)
    } catch (error) {
      cleanup()
      reject(error)
    }
  })

const ensureSocket = async (): Promise<KinematicsSolveResult | null> => {
  if (!isKinematicsRunning()) dropSocket()
  if (socket && !socket.destroyed) return null

  try {
    const started = await startKinematicsRuntime()
    if (!started.ok) return err(started.code, started.message)
    const opened = await waitForStableConnection(
      KINEMATICS_HOST,
      KINEMATICS_PORT,
      startTimeoutMs(),
      started.exited,
    )
    if (started.exited.aborted) {
      opened?.destroy()
      return err('SPAWN_FAILED', started.exited.reason)
    }
    if (!opened) return err('START_TIMEOUT', `Kinematics exe did not listen on ${KINEMATICS_HOST}:${KINEMATICS_PORT}`)
    attachSocket(opened)
  } catch (error) {
    return err('PROTOCOL_ERROR', error instanceof Error ? error.message : String(error))
  }
  return null
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

/** YXZ_call.json 顶层就是请求数组；程序从当前目录读它，并把 YXZ.json 写回当前目录 */
const writeCallFile = async (items: unknown[]): Promise<string> => {
  const cwd = ensureKinematicsCwd()
  const callPath = path.join(cwd, KINEMATICS_CALL_FILE)
  const handle = await fs.open(callPath, 'w')
  try {
    await handle.writeFile(`${JSON.stringify(items, null, 2)}\n`, 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
  console.info(`[kinematics] wrote ${callPath}`)
  return path.join(cwd, KINEMATICS_RESULT_FILE)
}

const solveOnce = async (items: unknown[]): Promise<KinematicsSolveResult> => {
  let resultPath: string
  try {
    resultPath = await writeCallFile(items)
  } catch (caught) {
    return err('PROTOCOL_ERROR', caught instanceof Error ? caught.message : String(caught))
  }

  const connectErr = await ensureSocket()
  if (connectErr) return connectErr
  if (!socket) return err('PROTOCOL_ERROR', 'socket missing')

  const trigger = String(triggerSeq++)
  const triggerBuf = Buffer.from(trigger, 'utf8')
  let reply: Buffer
  try {
    reply = await requestReply(socket, triggerBuf, solveTimeoutMs())
  } catch (caught) {
    dropSocket()
    const code = isRecord(caught) && caught.code === 'SOLVE_TIMEOUT' ? 'SOLVE_TIMEOUT' : 'PROTOCOL_ERROR'
    return err(code, caught instanceof Error ? caught.message : String(caught))
  }

  if (!reply.equals(triggerBuf)) {
    let message = reply.toString('utf8')
    try {
      const parsed = JSON.parse(message) as { error?: string }
      if (parsed.error) message = parsed.error
    } catch {
      /* keep raw */
    }
    return err('PROTOCOL_ERROR', message)
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(await fs.readFile(resultPath, 'utf8'))
  } catch {
    return err('INVALID_RESULT', `failed to read ${KINEMATICS_RESULT_FILE}`)
  }
  return parseKinematicsResultFile(parsed, items.length)
}

export const solveKinematics = (items: unknown[]): Promise<KinematicsSolveResult> => {
  const run = queue.then(() => solveOnce(items), () => solveOnce(items))
  queue = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

export const shutdownKinematics = (): void => {
  dropSocket()
  stopKinematicsRuntime()
}
