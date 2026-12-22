import type { PanelMotionFrame } from './motion'
import { DEFAULT_PANEL_SENSITIVITY, PANEL_SENSITIVITY_MAX, PANEL_SENSITIVITY_MIN, parsePanelSensitivity } from './sensitivity'

export type PanelJogAxis = 0 | 1 | 2
export type ModelRunDirections = Readonly<Record<number, 1 | 2>>
export type MotorDirections = Readonly<Record<number, 0 | 1>>
export type PanelJogDeviceParams = Readonly<Record<number, {
  maxSpeed: number
  accelSeconds: number
  /** 电机自定义档同时指定加、减速度。默认档省略此项，交给主控。 */
  acceleration?: number
}>>

export function hasModelRunDirections(ids: readonly number[], directions?: ModelRunDirections) {
  return ids.every(id => directions?.[id] === 1 || directions?.[id] === 2)
}

/** 虚轴 1 的上操作：正向模型减小轴值，反向模型增大轴值。 */
export function v1JogSign(modelRunDirection: 1 | 2) {
  return modelRunDirection === 2 ? 1 : -1
}

/** 输入正值代表向上。仅模型虚轴 1 按各自运行方向换算，停令始终为 0。 */
export function toModelJogDirection(input: number, axis: PanelJogAxis, modelRunDirection: 1 | 2 = 1): 0 | 1 | 2 {
  const value = axis === 0 ? input * v1JogSign(modelRunDirection) : input
  return value > 0 ? 1 : value < 0 ? 2 : 0
}

/** 电机轴方向 0 正向、1 反向。上推和向上点动在正向轴上减小位置值。 */
export function toMotorJogDirection(input: number, axisDirection: 0 | 1): 0 | 1 | 2 {
  const value = axisDirection === 1 ? input : -input
  return value > 0 ? 1 : value < 0 ? 2 : 0
}

/** 每次点动锁定目标，P/R/Y 按住过零后可在同一次手势中换向。 */
export type PanelJogRequest =
  | { type: 'stop'; token: string }
  | { type: 'update'; token: string; seq: number }
  | {
    type: 'start'; token: string; seq: number; session: number; generation: number
    kind: 'motor' | 'model'; axis: PanelJogAxis; ids: number[]
    modelRunDirections?: ModelRunDirections
    motorDirections?: MotorDirections
    deviceParams?: PanelJogDeviceParams
    maxSpeed: number; accelSeconds: number; rangeProtect: boolean
  }

export const motionAxes = [0, 1, 2] as const
export const PANEL_JOG_LEASE_MS = 250
export const PANEL_JOYSTICK_DEADBAND = 5
export const PANEL_JOG_MIN_SPEED = 0.1

/** 指令速度只有一位小数。上限向下取整，连最低档也无法满足时禁止点动。 */
export function panelJogSpeedLimit(maxSpeed: number) {
  if (!Number.isFinite(maxSpeed) || maxSpeed < PANEL_JOG_MIN_SPEED) return 0
  const tenths = Math.floor(maxSpeed * 10)
  return Number.isSafeInteger(tenths) ? tenths / 10 : 0
}

/** P 死区外由二次曲线逐渐过渡到线性。R/Y 的灵敏度已作用于每格增量。 */
export function motionRatio(axis: PanelJogAxis, value: number, pSensitivity = DEFAULT_PANEL_SENSITIVITY.p) {
  const magnitude = Math.min(100, Math.abs(value))
  if (axis !== 0) {
    const u = magnitude / 100
    return Math.sign(value) * (0.25 * u + 0.75 * u * u)
  }
  if (magnitude <= PANEL_JOYSTICK_DEADBAND) return 0
  const travel = (magnitude - PANEL_JOYSTICK_DEADBAND) / (100 - PANEL_JOYSTICK_DEADBAND)
  const exponent = 1 + (PANEL_SENSITIVITY_MAX - pSensitivity) / (PANEL_SENSITIVITY_MAX - PANEL_SENSITIVITY_MIN)
  return Math.sign(value) * travel ** exponent
}

export function frameMotionRatio(frame: PanelMotionFrame, axis: PanelJogAxis) {
  return motionRatio(axis, frame.values[axis], frame.sensitivity?.p)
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
        (frame.sensitivity !== undefined && !parsePanelSensitivity(frame.sensitivity)) ||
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
    const neutral = (i: PanelJogAxis) => frameMotionRatio(frame, i) === 0
    if (held.length || frame.stops.some(Boolean)) this.previewReady.fill(false)
    else for (const i of motionAxes) if (neutral(i)) this.previewReady[i] = true
    // 按住中调整灵敏度，旧手势不能套用新倍率继续运动。
    const changed = prev?.enabled.some(Boolean) && (prev.sensitivity?.p !== frame.sensitivity?.p ||
      prev.sensitivity?.r !== frame.sensitivity?.r || prev.sensitivity?.y !== frame.sensitivity?.y)
    if (axis === undefined || frame.invalid || frame.stops.some(Boolean) || changed) this.armed = undefined
    else if (prev && !prev.enabled.some(Boolean) && !prev.stops.some(Boolean) && neutral(axis) &&
      (axis !== 0 || frameMotionRatio(prev, axis) === 0)) this.armed = axis
    else if (this.armed !== axis || (prev && frameMotionRatio(prev, axis) * frameMotionRatio(frame, axis) < 0)) {
      // 起动 IPC 还在排队期间也可能反转，不能按新方向执行旧请求。
      this.armed = undefined
    }
    // 正常回零只作废旧的起动请求，保留本次手势，后续可继续反向。
    if (axis === undefined || neutral(axis)) this.neutralSeq = frame.seq
    return true
  }
}
