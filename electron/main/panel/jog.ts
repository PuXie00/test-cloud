import {
  frameMotionRatio, hasModelRunDirections, motionAxes, PANEL_JOG_LEASE_MS, PANEL_JOG_MIN_SPEED, panelJogSpeedLimit,
  PanelGesture, toModelJogDirection, toMotorJogDirection, type PanelJogDeviceParams, type PanelJogRequest,
} from '../../../shared/panel/jog'
import type { PanelMotionFrame } from '../../../shared/panel/motion'
import { isCppAckFailed, isCppAckOk } from '../../../shared/csocket/ack'
import type { CppAckResult } from '../../../shared/csocket/types'
import type { CsocketApiService } from '../cSocket/api'
import { rendererStopGeneration } from './motion-access'

type Start = Extract<PanelJogRequest, { type: 'start' }>
type Target = Start & { deviceParams: PanelJogDeviceParams }
type JogApi = Pick<CsocketApiService, 'jogMotor' | 'jogModel'>
const UPDATE_INTERVAL_MS = 200
const JOG_ACK_TIMEOUT_MS = 1000
type Hold = {
  start: Target
  seq: number
  velocities: number[] // 按目标顺序保存上次发送的速度，正负表示操作方向
  sentAt: number
  pending: boolean
  reportedError?: string
}

function requestedVelocities(hold: Hold, ratio: number) {
  const { axis, ids, deviceParams } = hold.start
  const low = PANEL_JOG_MIN_SPEED
  // 任一台尚未降到低速，整组都要先按原方向降速，等该批成功应答才能换向。
  if (!ratio || hold.velocities.some(speed => speed * ratio < 0 && Math.abs(speed) > low)) {
    return hold.velocities.map(speed => Math.sign(speed) * low)
  }
  const base = axis === 0 ? 0 : low
  return ids.map(id => {
    const speed = base + (deviceParams[id].maxSpeed - base) * Math.abs(ratio)
    // 先取绝对速度再量化，正反向一致。只有停令能发送 0。
    return Math.sign(ratio) * Math.max(low, Math.round(speed * 10) / 10)
  })
}

/** 起动时逐台校验并锁定。传了分设备参数就必须覆盖整组，不回退到公共值。 */
function lockTarget(start: Start): Target | undefined {
  if (!motionAxes.includes(start.axis) || typeof start.rangeProtect !== 'boolean' ||
      !Array.isArray(start.ids) || !start.ids.length || new Set(start.ids).size !== start.ids.length) return
  if (start.kind === 'motor') {
    if (start.axis !== 0 || !start.ids.every(id => start.motorDirections?.[id] === 0 || start.motorDirections?.[id] === 1)) return
  } else if (start.kind !== 'model' || (start.axis === 0 && !hasModelRunDirections(start.ids, start.modelRunDirections))) return

  const deviceParams: Record<number, PanelJogDeviceParams[number]> = {}
  for (const id of start.ids) {
    if (!Number.isSafeInteger(id) || id <= 0 || id > 65535) return
    const params: PanelJogDeviceParams[number] | undefined = start.deviceParams === undefined
      ? { maxSpeed: start.maxSpeed, accelSeconds: start.accelSeconds }
      : start.deviceParams?.[id]
    if (!params) return
    const { accelSeconds, acceleration } = params
    const maxSpeed = panelJogSpeedLimit(params.maxSpeed)
    if (!maxSpeed || !Number.isFinite(accelSeconds) || accelSeconds < 0) return
    if (start.kind === 'motor') {
      if (accelSeconds !== 0 || (acceleration !== undefined &&
          (!Number.isInteger(acceleration) || acceleration < 1 || acceleration > 65535))) return
    } else if (acceleration !== undefined || (start.deviceParams && !accelSeconds)) return
    deviceParams[id] = { maxSpeed, accelSeconds, acceleration }
  }
  return {
    ...start, ids: [...start.ids], deviceParams,
    modelRunDirections: { ...start.modelRunDirections }, motorDirections: { ...start.motorDirections },
  }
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
          req.axis !== axis) return false
      const start = lockTarget(req)
      if (!start) return false
      this.hold = { start, seq: req.seq, velocities: [], sentAt: 0, pending: false }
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
    if (req.type === 'update' && (hold.pending ||
        now - hold.sentAt < UPDATE_INTERVAL_MS || (ratio && req.seq <= this.gesture.neutralSeq))) return true
    const velocities = requestedVelocities(hold, ratio)
    if (velocities.every((speed, i) => speed === hold.velocities[i])) return true
    hold.pending = true
    hold.sentAt = now
    hold.velocities = velocities
    const result = await this.send(hold.start, velocities)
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
    this.stopping = this.send(hold.start).then(result => {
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

  private async send(target: Target, velocities?: readonly number[]): Promise<CppAckResult> {
    const items = target.ids.map((deviceId, index) => {
      const input = velocities?.[index] ?? 0
      const velocity = Math.abs(input)
      const params = target.deviceParams[deviceId]
      const direction = target.kind === 'motor'
        ? toMotorJogDirection(input, target.motorDirections![deviceId])
        : toModelJogDirection(input, target.axis, target.modelRunDirections?.[deviceId])
      const acceleration = !velocity ? 0 : params.accelSeconds ? velocity / params.accelSeconds : params.acceleration ?? 0
      return { deviceId, direction, velocity, acceleration, deceleration: acceleration }
    })
    if (velocities && items.some(item => !item.velocity || !Number.isFinite(item.acceleration))) return { success: false }
    try {
      const api = this.api()
      const options = velocities ? [{ timeoutMs: JOG_ACK_TIMEOUT_MS }] : []
      return await rendererStopGeneration.run(target.generation, () =>
        target.kind === 'motor'
          ? api.jogMotor(items.map(item => ({ ...item, rangeProtectEnable: Number(target.rangeProtect) })), ...options)
          : api.jogModel(items.map(item => ({ ...item, virtualAxisType: target.axis })), ...options))
    } catch (error) {
      return { success: false, message: error instanceof Error ? error.message : undefined }
    }
  }
}
