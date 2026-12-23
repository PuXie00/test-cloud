import { encodeLights, KeySnapshots, LAMP_COUNT } from '../../shared/panel/mapping'
import { PanelMotionSampler } from '../../shared/panel/motion'
import type { PanelSensitivity } from '../../shared/panel/sensitivity'
import { frameMotionRatio } from '../../shared/panel/jog'
import type { PanelInput, PanelLamp, PanelStatus, PanelWorkerMessage } from '../../shared/panel/types'
import { type BoardProfile, createBoardChallenge } from './auth'

const CHALLENGE_TIMEOUT_MS = 2_500
const MAX_CHALLENGES = 3
const AUTH_RETRY_BACKOFF_MS = 30_000
const KEY_POLL_MS = 500
const MOTION_POLL_MS = 50
const KEY_TIMEOUT_MS = 2_500
const LAMP_REFRESH_MS = 2_000
const requestKeys = Buffer.from('key+request', 'ascii')
const blackout = Buffer.alloc(LAMP_COUNT * 3)

interface Transport {
  send(data: Buffer): void
  publish(message: PanelWorkerMessage): void
  disconnect(): void
}

/** 一次认证对应一个 worker 的会话。断线后 supervisor 会分配新会话，防止旧 IPC 指令重放。 */
export class PanelSession {
  private state: PanelStatus['state'] = 'offline'
  private stopped = false
  private challenge?: ReturnType<typeof createBoardChallenge>
  private attempts = 0
  private sawInvalidReply = false
  private authDeadline = 0
  private verified = false
  private snapshots = new KeySnapshots()
  private readonly motion: PanelMotionSampler
  private motionActive = false
  private dmxSeq = 0
  private lastKeys = 0
  private lastHeartbeat = -Infinity
  private lastPoll = 0
  private lastLightRefresh = 0
  private lightsFrame = blackout

  constructor(
    private readonly consoleId: string,
    private readonly session: number,
    private readonly profile: BoardProfile | null,
    private readonly io: Transport,
  ) {
    this.motion = new PanelMotionSampler(consoleId, session)
  }

  private status(state: PanelStatus['state'], detail?: string) {
    this.state = state
    this.io.publish({ type: 'status', status: { state, consoleId: this.consoleId, session: this.session, detail } })
  }

  start(now: number) {
    if (this.stopped || this.state !== 'offline') return
    if (!this.profile) {
      this.diagnose(now, '按键板授权参数无效')
      return
    }
    this.authenticate(now)
    this.poll(now)
  }

  private authenticate(now: number) {
    this.attempts = 0
    this.sawInvalidReply = false
    this.status('authenticating')
    this.sendChallenge(now)
  }

  private sendChallenge(now: number) {
    if (!this.profile) return
    this.challenge = createBoardChallenge(this.profile)
    this.attempts += 1
    this.authDeadline = now + CHALLENGE_TIMEOUT_MS
    this.io.send(this.challenge.request)
  }

  private diagnose(now: number, detail: string) {
    this.challenge = undefined
    this.authDeadline = now + AUTH_RETRY_BACKOFF_MS
    this.lastKeys = now
    this.snapshots = new KeySnapshots()
    this.status('unverified', detail)
    this.poll(now)
  }

  /** 仅本次接收的报文通过待处理挑战时返回 true，供 UDP 层绑定中间层的回包端口。 */
  receive(packet: Buffer, now: number): boolean {
    if (this.stopped) return false
    if (this.state === 'authenticating' && this.challenge) {
      if (packet.length !== this.challenge.responseLength || now >= this.authDeadline) return false
      if (!this.challenge.verify(packet)) {
        this.sawInvalidReply = true
        return false
      }
      this.challenge = undefined
      this.verified = true
      this.snapshots = new KeySnapshots()
      this.lastKeys = now
      this.poll(now)
      return true
    }
    if (!this.fresh(now)) return false
    // DMX 不参与按键续期，未完成授权和首次按键同步前不进入业务通道。
    if (packet.length === 513) {
      if (this.state === 'online') {
        this.io.publish({ type: 'dmx', consoleId: this.consoleId, session: this.session,
          seq: ++this.dmxSeq, packet: Uint8Array.from(packet) })
      }
      return false
    }
    // 中间层在首次 MCU INPUT_REPORT 之前可以用仅含 0x02 的空缓存响应 key+request。
    if (packet.length === 256 && packet[0] === 0x02 && !packet.subarray(1).some(Boolean)) {
      if (this.state === 'online') this.offline('中间层正在等待 MCU 首次按键上报')
      return false
    }
    const changes = this.snapshots.accept(packet)
    if (!changes) return false
    this.lastKeys = now
    const wasOnline = this.state === 'online'
    if (this.verified && !wasOnline) {
      // 首次同步只使用本会话状态。先发送全黑，再交给 UI 重算当前动作对应的灯。
      this.io.send(blackout)
      this.lastLightRefresh = now
      this.status('online')
    }
    if (this.verified && now - this.lastHeartbeat >= KEY_POLL_MS) {
      this.lastHeartbeat = now
      this.io.publish({ type: 'heartbeat', consoleId: this.consoleId, session: this.session })
    }
    for (const change of changes) {
      const input: PanelInput = { ...change, consoleId: this.consoleId, session: this.session }
      if (wasOnline && change.control === 'KeyboardLock') input.lockChangedAtMs = now
      this.io.publish({ type: 'input', input })
    }
    if (this.verified) {
      // 先分派锁定、停止等键边沿，再通知同帧的运动量。定时器只请求快照，不合成输入。
      const frame = this.motion.read(packet, now)
      this.motionActive = frame.enabled.some(Boolean) || frameMotionRatio(frame, 0) !== 0 ||
        frame.values[1] !== 0 || frame.values[2] !== 0
      this.io.publish({ type: 'motion', frame })
    }
    return false
  }

  private poll(now: number) {
    this.lastPoll = now
    this.io.send(requestKeys)
  }

  private fresh(now: number): boolean {
    if (!this.verified && this.state !== 'unverified') return false
    if (now - this.lastKeys < KEY_TIMEOUT_MS) return true
    this.offline('按键板状态上报超时')
    return false
  }

  tick(now: number) {
    if (this.stopped) return
    if (this.state === 'unverified' && this.profile && now >= this.authDeadline) {
      this.authenticate(now)
      return
    }
    if (this.challenge && now >= this.authDeadline) {
      if (this.attempts < MAX_CHALLENGES) {
        this.sendChallenge(now)
      } else {
        this.diagnose(now, this.sawInvalidReply ? '按键板授权应答不匹配' : '按键板授权应答超时')
      }
      return
    }
    if (!this.fresh(now)) return
    if (now - this.lastPoll >= (this.motionActive ? MOTION_POLL_MS : KEY_POLL_MS)) this.poll(now)
    if (this.state === 'online' && now - this.lastLightRefresh >= LAMP_REFRESH_MS) {
      // UDP 没有灯光回读。低频重发当前图，用于恢复丢失的最后一帧。
      this.io.send(this.lightsFrame)
      this.lastLightRefresh = now
    }
  }

  setSensitivity(value: PanelSensitivity) {
    this.motion.setSensitivity(value)
  }

  lights(lamps: readonly PanelLamp[]) {
    if (this.stopped || this.state !== 'online' || !Array.isArray(lamps)) return
    const next = Buffer.from(encodeLights(lamps))
    if (this.lightsFrame.equals(next)) return
    this.lightsFrame = next
    this.io.send(next)
  }

  offline(detail: string) {
    if (this.stopped) return
    this.status('offline', detail)
    this.shutdown()
  }

  shutdown() {
    if (this.stopped) return
    this.stopped = true
    this.challenge = undefined
    if (this.verified) this.io.send(blackout)
    this.verified = false
    this.snapshots = new KeySnapshots()
    this.lightsFrame = blackout
    this.io.disconnect()
  }
}
