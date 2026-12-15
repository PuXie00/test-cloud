import { motionAxes, motionRatio, PANEL_JOG_LEASE_MS, PanelGesture, type PanelJogRequest } from '../../../shared/panel/jog'
import type { PanelMotionFrame } from '../../../shared/panel/motion'
import { isCppAckOk } from '../../../shared/csocket/ack'
import type { CsocketApiService } from '../cSocket/api'
import { rendererStopGeneration } from './motion-access'

type Start = Extract<PanelJogRequest, { type: 'start' }>
type JogApi = Pick<CsocketApiService, 'jogMotor' | 'jogModel'>
type Hold = {
  start: Start
  seq: number
  ratio: number
  sentAt: number
  pending: boolean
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
    if (this.gesture.armed !== axis || !ratio || ratio * held.ratio < 0) {
      if (ratio * held.ratio < 0) this.gesture.reset()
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
        now - at >= PANEL_JOG_LEASE_MS || req.seq <= this.gesture.neutralSeq) return false
    const ratio = motionRatio(axis, frame.values[axis])
    if (!ratio) return false
    if (req.type === 'start') {
      if (current || req.session !== frame.session || req.generation !== generation ||
          req.axis !== axis || !valid(req)) return false
      this.hold = { start: req, seq: req.seq, ratio, sentAt: 0, pending: false }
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
    if (req.type === 'update') {
      if (hold.pending && now - hold.sentAt >= PANEL_JOG_LEASE_MS) {
        this.reset()
        return false
      }
      if (hold.pending || ratio === hold.ratio || now - hold.sentAt < 50) return true
    }
    hold.pending = true
    hold.sentAt = now
    hold.ratio = ratio
    const ok = await this.send(hold.start, ratio)
    if (hold !== this.hold) return false
    hold.pending = false
    if (!ok) this.reset()
    return ok
  }

  private stop() {
    clearTimeout(this.expiry)
    const hold = this.hold
    if (!hold) return this.stopping ?? Promise.resolve(true)
    this.hold = undefined
    this.stopping = this.send(hold.start, 0).then(ok => {
      this.stopping = undefined
      if (!ok) this.fault('主控未确认点动停止，请立即核查设备状态')
      return ok
    })
    return this.stopping
  }

  private async send(target: Start, ratio: number) {
    const direction = ratio > 0 ? 1 : ratio < 0 ? 2 : 0
    const velocity = Math.abs(ratio) * target.maxSpeed
    const acceleration = target.accelSeconds ? velocity / target.accelSeconds : 0
    if (!Number.isFinite(acceleration) || (direction && !velocity)) return false
    const speed = { direction, velocity, acceleration, deceleration: acceleration }
    try {
      const api = this.api()
      const result = await rendererStopGeneration.run(target.generation, () =>
        target.kind === 'motor'
          ? api.jogMotor(target.ids.map(deviceId => ({
            deviceId, rangeProtectEnable: Number(target.rangeProtect), ...speed,
          })))
          : api.jogModel(target.ids.map(deviceId => ({
            deviceId, virtualAxisType: target.axis, ...speed,
          }))))
      return isCppAckOk(result)
    } catch {
      return false
    }
  }
}
