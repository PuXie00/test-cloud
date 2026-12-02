import { createSocket } from 'node:dgram'
import { performance } from 'node:perf_hooks'
import type { PanelMainMessage, PanelWorkerMessage } from '../../shared/panel/types'
import type { PanelBindings } from '../../shared/panel/mapping'
import type { BoardProfile } from './auth'
import { PanelSession } from './session'

interface Options {
  consoleId: string
  session: number
  profile: BoardProfile | null
  hostPort: number
  boardPort: number
  bindings?: PanelBindings
  publish(message: PanelWorkerMessage): void
  closed(): void
}

/** 每台控台独占本机回环的一个协议端点，拒绝其它来源的报文。 */
export function openPanelWorker(options: Options) {
  const host = '127.0.0.1'
  const socket = createSocket('udp4')
  let timer: ReturnType<typeof setInterval> | undefined
  let drainTimeout: ReturnType<typeof setTimeout> | undefined
  let closing = false
  let closeRequested = false
  let inFlight = 0

  function closeSocket() {
    if (closeRequested) return
    closeRequested = true
    clearTimeout(drainTimeout)
    try { socket.close(options.closed) }
    catch { options.closed() }
  }

  const session = new PanelSession(options.consoleId, options.session, options.profile, {
    send(data) {
      if (closing) return
      inFlight += 1
      socket.send(data, options.boardPort, host, error => {
        inFlight -= 1
        if (closing) {
          if (inFlight === 0) closeSocket()
        } else if (error) {
          session.offline('按键板 UDP 写入失败')
        }
      })
    },
    publish: options.publish,
    disconnect() {
      closing = true
      clearInterval(timer)
      if (inFlight === 0) closeSocket()
      else drainTimeout = setTimeout(closeSocket, 200)
    },
  }, options.bindings)

  socket.on('error', () => session.offline('无法使用按键板 UDP 端口'))
  socket.on('message', (packet, peer) => {
    if (peer.address === host && peer.port === options.boardPort) session.receive(packet, performance.now())
  })
  socket.bind({ address: host, port: options.hostPort, exclusive: true }, () => {
    if (closing) return
    session.start(performance.now())
    timer = setInterval(() => session.tick(performance.now()), 200)
  })

  return {
    handle(message: PanelMainMessage) {
      if (message?.type === 'lights') session.lights(message.lamps)
      else if (message?.type === 'shutdown') session.shutdown()
    },
  }
}
