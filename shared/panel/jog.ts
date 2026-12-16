import type { PanelMotionFrame } from './motion'

export type PanelJogAxis = 0 | 1 | 2

/** 每次点动锁定目标，R/Y 按住过零后可在同一次手势中换向。 */
export type PanelJogRequest =
  | { type: 'stop'; token: string }
  | { type: 'update'; token: string; seq: number }
  | {
    type: 'start'; token: string; seq: number; session: number; generation: number
    kind: 'motor' | 'model'; axis: PanelJogAxis; ids: number[]
    maxSpeed: number; accelSeconds: number; rangeProtect: boolean
  }

export const motionAxes = [0, 1, 2] as const
export const PANEL_JOG_LEASE_MS = 250
export const PANEL_JOYSTICK_DEADBAND = 5

/** P 有机械中位偏差。R/Y 使用按住期间的有符号调节幅度。 */
export function motionRatio(axis: PanelJogAxis, value: number) {
  const deadband = axis === 0 ? PANEL_JOYSTICK_DEADBAND : 0
  const u = Math.min(1, Math.max(0, (Math.abs(value) - deadband) / (100 - deadband)))
  return Math.sign(value) * (0.25 * u + 0.75 * u * u)
}

/** 两端都检查实体键的先后次序，禁止在偏转中切换用途或切换目标后直接起动。 */
export class PanelGesture {
  last?: PanelMotionFrame
  armed?: PanelJogAxis
  neutralSeq = 0
  private previewReady = [false, false, false]

  reset() {
    this.last = undefined
    this.armed = undefined
    this.previewReady.fill(false)
  }

  canPreview(axis: PanelJogAxis) { return this.previewReady[axis] }

  read(frame: PanelMotionFrame, now: number) {
    const prev = this.last
    if (frame.at > now + 25 || now - frame.at >= PANEL_JOG_LEASE_MS ||
        !frame.values.every(value => Number.isFinite(value) && Math.abs(value) <= 100) ||
        (prev && (prev.session !== frame.session || prev.consoleId !== frame.consoleId ||
          frame.seq <= prev.seq || prev.at > frame.at ||
          (prev.enabled.some(Boolean) && frame.at - prev.at >= PANEL_JOG_LEASE_MS)))) {
      this.reset()
      return false
    }
    this.last = frame
    const held = motionAxes.filter(i => frame.enabled[i])
    const axis = held.length === 1 ? held[0] : undefined
    const neutral = (i: PanelJogAxis) => motionRatio(i, frame.values[i]) === 0
    if (held.length || frame.stops.some(Boolean)) this.previewReady.fill(false)
    else for (const i of motionAxes) if (neutral(i)) this.previewReady[i] = true
    // 按住中调整灵敏度，旧手势不能套用新倍率继续运动。
    const changed = prev?.enabled.some(Boolean) && (prev.sensitivity?.p !== frame.sensitivity?.p ||
      prev.sensitivity?.r !== frame.sensitivity?.r || prev.sensitivity?.y !== frame.sensitivity?.y)
    if (axis === undefined || frame.invalid || frame.stops.some(Boolean) || changed) this.armed = undefined
    else if (prev && !prev.enabled.some(Boolean) && !prev.stops.some(Boolean) && neutral(axis) &&
      (axis !== 0 || motionRatio(axis, prev.values[axis]) === 0)) this.armed = axis
    else if (this.armed !== axis || (prev && motionRatio(axis, prev.values[axis]) * motionRatio(axis, frame.values[axis]) < 0)) {
      // 起动 IPC 还在排队期间也可能反转，不能按新方向执行旧请求。
      this.armed = undefined
    }
    // 正常回零只作废旧的起动请求，保留本次手势，后续可继续反向。
    if (axis === undefined || neutral(axis)) this.neutralSeq = frame.seq
    return true
  }
}
