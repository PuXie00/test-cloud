import { motionAxes, motionRatio, PANEL_JOG_LEASE_MS, PanelGesture, type PanelJogRequest } from '../../../shared/panel/jog'
import type { PanelMotionFrame } from '../../../shared/panel/motion'
import { isCppAckFailed, isCppAckOk } from '../../../shared/csocket/ack'
import type { CppAckResult } from '../../../shared/csocket/types'
import type { CsocketApiService } from '../cSocket/api'
import { rendererStopGeneration } from './motion-access'

type Start = Extract<PanelJogRequest, { type: 'start' }>
type JogApi = Pick<CsocketApiService, 'jogMotor' | 'jogModel'>
const UPDATE_INTERVAL_MS = 200
const JOG_ACK_TIMEOUT_MS = 1000
const DIAL_LOW_SPEED = 1
type Hold = {
  start: Start
  seq: number
  velocity: number // 上次发送的有符号速度
  sentAt: number
  pending: boolean
  reportedError?: string
}

function requestedVelocity(hold: Hold, ratio: number) {
  const { axis, maxSpeed } = hold.start
  if (axis === 0) return ratio * maxSpeed
  // 旋钮过零保持原方向低速。快速过零时也必须先完成这一档调速才能反向。
  const low = Math.min(DIAL_LOW_SPEED, maxSpeed)
  const previous = hold.velocity
  if (!ratio || (previous * ratio < 0 && Math.abs(previous) > low)) return Math.sign(previous) * low
  return Math.sign(ratio) * (low + (maxSpeed - low) * Math.abs(ratio))
}

function valid(start: Start) {
  return (start.kind === 'model' || (start.kind === 'motor' && start.axis === 0)) &&
    motionAxes.includes(start.axis) && typeof start.rangeProtect === 'boolean' &&
    Number.isFinite(start.maxSpeed) && start.maxSpeed > 0 &&
    Number.isFinite(start.accelSeconds) && start.accelSeconds >= 0 &&
    Array.isArray(start.ids) && start.ids.length > 0 && new Set(start.ids).size === start.ids.length &&
    start.ids.every(id => Number.isSafeInteger(id) && id > 0 && id <= 65535)
}

/** 主进程以原始输入为准。渲染层只能锁定一次目标、续期或停止，不能指定方向或瞬时速度。 */
export class PanelJog {
  private readonly gesture = new PanelGesture()
  private hold?: Hold
  private expiry?: ReturnType<typeof setTimeout>
  private stopping?: Promise<boolean>
  private readonly seen = new Map<number, number>()

  constructor(
    private readonly api: () => JogApi,
    private readonly fault: (message: string) => void,
  ) {}

  frame(frame: PanelMotionFrame) {
    const now = Date.now()
    if (!this.gesture.read(frame, now)) return this.reset()
    for (const [seq, at] of this.seen) if (now - at >= PANEL_JOG_LEASE_MS) this.seen.delete(seq)
    this.seen.set(frame.seq, frame.at)
    const held = this.hold
    if (!held) return
    const axis = held.start.axis
    const ratio = motionRatio(axis, frame.values[axis])
    // 不等渲染进程、节流窗口或上一条指令应答。
    if (this.gesture.armed !== axis || (axis === 0 && !ratio)) {
      void this.stop()
    }
  }

  reset() {
    this.gesture.reset()
    this.seen.clear()
    void this.stop()
  }

  interrupt(ids?: number[]) {
    if (!ids || this.hold?.start.ids.some(id => ids.includes(id))) this.reset()
  }

  async request(req: PanelJogRequest, generation: number): Promise<boolean> {
    if (!req || typeof req.token !== 'string' || !req.token || req.token.length > 128) return false
    const current = this.hold
    if (req.type === 'stop') {
      if (current && current.start.token !== req.token) return false
      if (current) {
        this.gesture.reset()
        this.seen.clear()
      }
      return this.stop()
    }
    const now = Date.now()
    const frame = this.gesture.last
    const at = this.seen.get(req.seq)
    const axis = this.gesture.armed
    if (this.stopping || !frame || axis === undefined || at === undefined ||
        now - at >= PANEL_JOG_LEASE_MS) return false
    const ratio = motionRatio(axis, frame.values[axis])
    if (req.type === 'start') {
      if (!ratio || req.seq <= this.gesture.neutralSeq || current ||
          req.session !== frame.session || req.generation !== generation ||
          req.axis !== axis || !valid(req)) return false
      this.hold = { start: req, seq: req.seq, velocity: 0, sentAt: 0, pending: false }
    } else if (req.type === 'update' && current && current.start.token === req.token &&
        req.seq > current.seq && current.start.generation === generation) {
      current.seq = req.seq
    } else return false

    const hold = this.hold!
    clearTimeout(this.expiry)
    this.expiry = setTimeout(() => {
      this.reset()
      this.fault('运动输入超时，已请求停止')
    }, PANEL_JOG_LEASE_MS - (now - at))
    // 每一帧只负责续期，主控应答使用独立时限。只取最新速度，不排队重放中间值。
    const velocity = requestedVelocity(hold, ratio)
    if (req.type === 'update' && (hold.pending || velocity === hold.velocity ||
        now - hold.sentAt < UPDATE_INTERVAL_MS || (ratio && req.seq <= this.gesture.neutralSeq))) return true
    hold.pending = true
    hold.sentAt = now
    hold.velocity = velocity
    const result = await this.send(hold.start, velocity)
    if (hold !== this.hold) return false
    hold.pending = false
    if (isCppAckOk(result)) return true
    this.reset()
    this.reportError(hold, result)
    return false
  }

  private stop() {
    clearTimeout(this.expiry)
    const hold = this.hold
    if (!hold) return this.stopping ?? Promise.resolve(true)
    this.hold = undefined
    this.stopping = this.send(hold.start, 0).then(result => {
      this.stopping = undefined
      this.reportError(hold, result)
      return isCppAckOk(result)
    })
    return this.stopping
  }

  private reportError(hold: Hold, result: unknown) {
    if (!isCppAckFailed(result)) return
    const message = String(result.message || '点动指令失败')
    // 起动或调速失败后的保护停令可能返回同一个错误。
    if (hold.reportedError === message) return
    hold.reportedError = message
    this.fault(message)
  }

  private async send(target: Start, signedVelocity: number): Promise<CppAckResult> {
    const direction = signedVelocity > 0 ? 1 : signedVelocity < 0 ? 2 : 0
    const velocity = Math.abs(signedVelocity)
    const acceleration = target.accelSeconds ? velocity / target.accelSeconds : 0
    if (!Number.isFinite(acceleration) || (direction && !velocity)) return { success: false }
    const speed = { direction, velocity, acceleration, deceleration: acceleration }
    try {
      const api = this.api()
      const options = direction ? [{ timeoutMs: JOG_ACK_TIMEOUT_MS }] : []
      return await rendererStopGeneration.run(target.generation, () =>
        target.kind === 'motor'
          ? api.jogMotor(target.ids.map(deviceId => ({
            deviceId, rangeProtectEnable: Number(target.rangeProtect), ...speed,
          })), ...options)
          : api.jogModel(target.ids.map(deviceId => ({
            deviceId, virtualAxisType: target.axis, ...speed,
          })), ...options))
    } catch (error) {
      return { success: false, message: error instanceof Error ? error.message : undefined }
    }
  }
}
