import { createSocket } from 'node:dgram'
import { performance } from 'node:perf_hooks'
import { PANEL_FIRMWARE_FILE, type PanelMainMessage, type PanelWorkerMessage } from '../../shared/panel/types'
import type { BoardProfile } from './auth'
import { PanelSession } from './session'
import { PanelWireDiagnostics } from './wire-diagnostics'

interface Options {
  consoleId: string
  session: number
  profile: BoardProfile | null
  hostPort: number
  boardPort: number
  publish(message: PanelWorkerMessage): void
  closed(): void
}

/** 每台控台独占本机回环的一个协议端点，拒绝其它来源的报文。 */
export function openPanelWorker(options: Options) {
  const host = '127.0.0.1'
  const socket = createSocket('udp4')
  let timer: ReturnType<typeof setInterval> | undefined
  let diagnosticTimer: ReturnType<typeof setInterval> | undefined
  let drainTimeout: ReturnType<typeof setTimeout> | undefined
  let closing = false
  let closeRequested = false
  let inFlight = 0
  let sourcePort: number | undefined
  let online = false
  let upgrading = false
  let upgradeFinished = false
  let versionSeen = false
  let versionWait: ReturnType<typeof setTimeout> | undefined
  const diagnostics = new PanelWireDiagnostics()

  function closeSocket() {
    if (closeRequested) return
    closeRequested = true
    clearTimeout(drainTimeout)
    try { socket.close(options.closed) }
    catch { options.closed() }
  }

  function send(data: Buffer) {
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
  }

  const session = new PanelSession(options.consoleId, options.session, options.profile, {
    send(data) { if (!upgrading) send(data) },
    publish(message) {
      if (message.type === 'status') online = message.status.state === 'online'
      if (message.type === 'motion') diagnostics.observeMotion(message.frame)
      options.publish(message)
    },
    disconnect() {
      closing = true
      clearInterval(timer)
      clearInterval(diagnosticTimer)
      clearTimeout(versionWait)
      if (inFlight === 0) closeSocket()
      else drainTimeout = setTimeout(closeSocket, 200)
    },
  })

  socket.on('error', () => session.offline('无法使用按键板 UDP 端口'))
  socket.on('message', (packet, peer) => {
    if (closing || peer.address !== host) return
    const authPacket = packet.length === 17 || packet.length === 33 || packet.length === 65 || packet.length === 129
    if (sourcePort !== undefined ? peer.port !== sourcePort : peer.port !== options.boardPort) {
      // 回包源端口由中间层决定。首次仅允许最近一次挑战的合法应答建立关联。
      if (sourcePort === undefined && authPacket && packet[0] === 0x06 && session.receive(packet, performance.now())) {
        sourcePort = peer.port
      }
      return
    }
    diagnostics.observe(packet)
    if (packet.length === 3 && packet[0] === 0x10) {
      options.publish({ type: 'firmware-version', major: packet[1], minor: packet[2] })
      versionSeen = true
      if (upgradeFinished) session.offline('已收到固件版本，重新连接按键板')
    } else if (upgrading && !upgradeFinished && packet.length === 2 && packet[0] === 0x05) {
      upgradeFinished = true
      options.publish({ type: 'firmware-result', code: packet[1] })
      if (packet[1] !== 0 || versionSeen) session.offline('升级应答已到，重新连接按键板')
      else {
        // 保持原监听端口等待 MCU 重枚举后的版本通知。缺失通知时用新会话的输入块读取版本。
        versionWait = setTimeout(() => session.offline('等待版本上报结束，重新连接按键板'), 5_000)
        versionWait.unref()
      }
    } else if (!upgrading && (packet.length === 256 || packet.length === 513 || authPacket) &&
               session.receive(packet, performance.now())) {
      sourcePort = peer.port
    }
  })
  socket.bind({ address: host, port: options.hostPort, exclusive: true }, () => {
    if (closing) return
    session.start(performance.now())
    timer = setInterval(() => {
      if (!upgrading) session.tick(performance.now())
    }, 25)
    diagnosticTimer = setInterval(() => {
      const snapshot = diagnostics.flush()
      if (snapshot) options.publish({ type: 'diagnostics', snapshot })
    }, 200)
  })

  return {
    handle(message: PanelMainMessage) {
      if (message?.type === 'lights' && !upgrading) session.lights(message.lamps)
      else if (message?.type === 'sensitivity') session.setSensitivity(message.value)
      else if (message?.type === 'diagnostic') diagnostics.subscribe(message.active)
      else if (message?.type === 'firmware-upgrade') {
        if (!online || upgrading || closing || sourcePort === undefined) return
        upgrading = true
        versionSeen = false
        send(Buffer.from('update+key+' + PANEL_FIRMWARE_FILE, 'ascii'))
      } else if (message?.type === 'shutdown') session.shutdown()
    },
  }
}
