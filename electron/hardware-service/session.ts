import { encodeLights, KeySnapshots, LAMP_COUNT, type PanelBindings } from '../../shared/panel/mapping'
import type { PanelLamp, PanelStatus, PanelWorkerMessage } from '../../shared/panel/types'
import { type BoardProfile, createBoardChallenge } from './auth'

const CHALLENGE_TIMEOUT_MS = 1_000
const MAX_CHALLENGES = 3
const AUTH_RETRY_BACKOFF_MS = 30_000
const KEY_POLL_MS = 500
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
  private snapshots: KeySnapshots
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
    private readonly bindings?: PanelBindings,
  ) { this.snapshots = new KeySnapshots(bindings) }

  private status(state: PanelStatus['state'], detail?: string) {
    this.state = state
    this.io.publish({ type: 'status', status: { state, consoleId: this.consoleId, session: this.session, detail } })
  }

  start(now: number) {
    if (this.stopped || this.state !== 'offline') return
    if (!this.profile) {
      this.diagnose(now, '缺少完整的按键板授权参数')
      return
    }
    this.authenticate(now)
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
    this.snapshots = new KeySnapshots(this.bindings)
    this.status('unverified', detail)
    this.poll(now)
  }

  receive(packet: Buffer, now: number) {
    if (this.stopped) return
    if (this.state === 'authenticating' && this.challenge) {
      if (packet[0] !== 0x06 || now >= this.authDeadline) return
      if (!this.challenge.verify(packet)) {
        this.sawInvalidReply = true
        return
      }
      this.challenge = undefined
      this.verified = true
      this.snapshots = new KeySnapshots(this.bindings)
      this.lastKeys = now
      this.poll(now)
      return
    }
    if (!this.fresh(now)) return
    const changes = this.snapshots.accept(packet)
    if (!changes) return
    this.lastKeys = now
    if (this.verified && this.state !== 'online') {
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
      this.io.publish({ type: 'input', input: { ...change, consoleId: this.consoleId, session: this.session } })
    }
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
    if (now - this.lastPoll >= KEY_POLL_MS) this.poll(now)
    if (this.state === 'online' && now - this.lastLightRefresh >= LAMP_REFRESH_MS) {
      // UDP 没有灯光回读。低频重发当前图，用于恢复丢失的最后一帧。
      this.io.send(this.lightsFrame)
      this.lastLightRefresh = now
    }
  }

  lights(lamps: readonly PanelLamp[]) {
    if (this.stopped || this.state !== 'online' || !Array.isArray(lamps)) return
    const next = Buffer.from(encodeLights(lamps, this.bindings))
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
    this.snapshots = new KeySnapshots(this.bindings)
    this.lightsFrame = blackout
    this.io.disconnect()
  }
}
