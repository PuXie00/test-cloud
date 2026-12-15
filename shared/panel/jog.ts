import type { PanelMotionFrame } from './motion'

export type PanelJogAxis = 0 | 1 | 2

/** 单次按住期间只认原来的目标与方向，后续报文仅续期和更新速度。 */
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

/** P 有机械中位偏差。编码器停转后由实际采样归零，小幅转动仍能调速。 */
export function motionRatio(axis: PanelJogAxis, value: number) {
  const deadband = axis === 0 ? 5 : 0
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
    if (axis === undefined || frame.stops.some(Boolean)) this.armed = undefined
    else if (prev && !prev.enabled.some(Boolean) && !prev.stops.some(Boolean) && neutral(axis) &&
      motionRatio(axis, prev.values[axis]) === 0) this.armed = axis
    else if (this.armed !== axis || (prev && motionRatio(axis, prev.values[axis]) * motionRatio(axis, frame.values[axis]) < 0)) {
      // 起动 IPC 还在排队期间也可能反转，不能按新方向执行旧请求。
      this.armed = undefined
    }
    if (axis === undefined || neutral(axis)) this.neutralSeq = frame.seq
    return true
  }
}
