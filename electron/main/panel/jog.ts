import {
  frameMotionRatio, hasModelRunDirections, motionAxes, PANEL_JOG_LEASE_MS, PANEL_JOG_MIN_SPEED, panelJogSpeedLimit,
  PanelGesture, toModelJogDirection, type PanelJogRequest,
} from '../../../shared/panel/jog'
import type { PanelMotionFrame } from '../../../shared/panel/motion'
import { isCppAckFailed, isCppAckOk } from '../../../shared/csocket/ack'
import type { CppAckResult } from '../../../shared/csocket/types'
import type { CsocketApiService } from '../cSocket/api'
import { rendererStopGeneration } from './motion-access'

type Start = Extract<PanelJogRequest, { type: 'start' }>
type JogApi = Pick<CsocketApiService, 'jogMotor' | 'jogModel'>
const UPDATE_INTERVAL_MS = 200
const JOG_ACK_TIMEOUT_MS = 1000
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
  const low = PANEL_JOG_MIN_SPEED
  // 三轴回零都保持原向低速。快速过零也要先收到低速指令的应答才能反向。
  if (!ratio || (hold.velocity * ratio < 0 && Math.abs(hold.velocity) > low)) {
    return Math.sign(hold.velocity) * low
  }
  const base = axis === 0 ? 0 : low
  const speed = base + (maxSpeed - base) * Math.abs(ratio)
  // 先取绝对速度再量化，正反向一致。只有停令能发送 0。
  return Math.sign(ratio) * Math.max(low, Math.round(speed * 10) / 10)
}

function valid(start: Start) {
  return (start.kind === 'model' || (start.kind === 'motor' && start.axis === 0)) &&
    motionAxes.includes(start.axis) && typeof start.rangeProtect === 'boolean' &&
    Number.isFinite(start.accelSeconds) && start.accelSeconds >= 0 &&
    Array.isArray(start.ids) && start.ids.length > 0 && new Set(start.ids).size === start.ids.length &&
    start.ids.every(id => Number.isSafeInteger(id) && id > 0 && id <= 65535) &&
    (start.kind !== 'model' || start.axis !== 0 || hasModelRunDirections(start.ids, start.modelRunDirections))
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
    // 回零只调速。松开使能或手势失效时直接停，不等界面、调速间隔或上一条应答。
    if (this.hold && this.gesture.armed !== this.hold.start.axis) void this.stop()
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
    const ratio = frameMotionRatio(frame, axis)
    if (req.type === 'start') {
      if (!ratio || req.seq <= this.gesture.neutralSeq || current ||
          req.session !== frame.session || req.generation !== generation ||
          req.axis !== axis || !valid(req)) return false
      const maxSpeed = panelJogSpeedLimit(req.maxSpeed)
      if (!maxSpeed) return false
      this.hold = { start: { ...req, maxSpeed }, seq: req.seq, velocity: 0, sentAt: 0, pending: false }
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
    const speed = { velocity, acceleration, deceleration: acceleration }
    try {
      const api = this.api()
      const options = direction ? [{ timeoutMs: JOG_ACK_TIMEOUT_MS }] : []
      return await rendererStopGeneration.run(target.generation, () =>
        target.kind === 'motor'
          ? api.jogMotor(target.ids.map(deviceId => ({
            deviceId, rangeProtectEnable: Number(target.rangeProtect), direction, ...speed,
          })), ...options)
          : api.jogModel(target.ids.map(deviceId => ({
            deviceId, virtualAxisType: target.axis,
            direction: toModelJogDirection(signedVelocity, target.axis, target.modelRunDirections?.[deviceId]),
            ...speed,
          })), ...options))
    } catch (error) {
      return { success: false, message: error instanceof Error ? error.message : undefined }
    }
  }
}
