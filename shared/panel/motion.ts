import { getPanelEncoderPositions, getPanelJoystick } from './mapping'
import { PANEL_JOG_LEASE_MS } from './jog'
import {
  DEFAULT_PANEL_SENSITIVITY, PANEL_AXIS_SENSITIVITY, parsePanelSensitivity,
  type PanelEncoderStandard, type PanelSensitivity,
} from './sensitivity'

/** 同一份已验证的 256 字节输入块，三个维度的顺序均为 P、R、Y。 */
export type PanelMotionFrame = {
  consoleId: string
  session: number
  seq: number
  at: number // 输入到达时的 UTC 毫秒
  values: [number, number, number] // P 行程，R/Y 松开时为转速、按住时为输出幅度，均为 −100～100
  /** 同一帧的原始读数，只给校准页。R/Y 按住时是换算前的幅度，其余与 values 相同。 */
  rawValues?: [number, number, number]
  deltas: [number, number] // 本次 R、Y 的有向脉冲增量，不积分速度
  sensitivity?: PanelSensitivity // P 保留实际行程，R/Y 幅度已换算，deltas 保留原始计数。
  invalid?: boolean // 按住期间计数异常或手势中断，不能作为正常过零处理。
  enabled: [boolean, boolean, boolean]
  stops: [boolean, boolean, boolean]
}

// 松开时只显示最近一段的转速。R、Y 各自的换算见 PANEL_AXIS_SENSITIVITY。
const WINDOW_MS = 100
// 保留小数累计，避免低灵敏度时向正向或反向舍入不对称。
const percent = (value: number) => Math.min(100, Math.max(-100, value))

class PanelEncoder {
  private previous?: number
  private lastAt = 0
  private pressed = false
  private level = 0 // 输出幅度
  private raw = 0 // 原始幅度
  private suspended = false
  private samples: { time: number; delta: number }[] = []
  private readonly fullScaleCounts: number

  constructor(private readonly standard: PanelEncoderStandard) {
    this.fullScaleCounts = standard.fullScaleCps * WINDOW_MS / 1000
  }

  get invalid() { return this.pressed && this.suspended }

  resetLevel() {
    this.samples.length = 0
    this.level = 0
    this.raw = 0
    this.suspended = this.pressed
  }

  /** 正常过零必须上报一次零幅度，舍弃本帧跨过零点的余量。再拧才反向。 */
  private advance(level: number, step: number) {
    const next = percent(level + step)
    return this.suspended || level * next < 0 ? 0 : next
  }

  read(position: number, now: number, pressed: boolean, blocked: boolean, sensitivity: number) {
    const previous = this.previous
    const gap = now - this.lastAt
    this.previous = position
    this.lastAt = now
    if (previous === undefined || pressed !== this.pressed) {
      // 按下时以当前计数为零点，松开当帧不把最后一格送给影子。
      this.pressed = pressed
      this.samples.length = 0
      this.level = 0
      this.raw = 0
      this.suspended = pressed && (previous === undefined || blocked)
      return { delta: 0, value: 0, raw: 0 }
    }
    // 大端无符号累计值的最短有向增量，包含 65535 ↔ 0 回绕。
    const distance = (position - previous + 65536) % 65536
    const delta = distance > 32768 ? distance - 65536 : distance
    // 半圈歧义、计数器重置等异常跳变不参与点动或影子，下一帧从新读数开始。
    if (Math.abs(delta) > this.fullScaleCounts * 2) {
      this.resetLevel()
      return { delta: 0, value: 0, raw: 0 }
    }
    if (pressed) {
      if (blocked || gap >= PANEL_JOG_LEASE_MS || gap < 0) this.resetLevel()
      const step = delta * this.standard.jogStepPercent * sensitivity / 100
      this.raw = this.advance(this.raw, step)
      // 两份幅度各自封顶。输出满幅后多拧的不积压，反拧一格就开始减速。
      this.level = this.advance(this.level, step * 100 / this.standard.fullOutputPercent)
      return { delta, value: this.level, raw: this.raw }
    }
    // 只使用本方向最近 100 ms 内真实增加的计数，反转立即丢弃旧方向的余量。
    while (this.samples.length && now - this.samples[0].time >= WINDOW_MS) this.samples.shift()
    if (delta) {
      if (this.samples.length && delta * this.samples[0].delta < 0) this.samples.length = 0
      this.samples.push({ time: now, delta })
    }
    const counts = this.samples.reduce((sum, sample) => sum + sample.delta, 0)
    const value = percent(counts * sensitivity / this.fullScaleCounts)
    return { delta, value, raw: value }
  }
}

/** 由子进程按实际收包读取。速率使用单调时钟，跨进程新鲜度使用 UTC 毫秒。 */
export class PanelMotionSampler {
  private seq = 0
  private sensitivity = DEFAULT_PANEL_SENSITIVITY
  private readonly r = new PanelEncoder(PANEL_AXIS_SENSITIVITY.r)
  private readonly y = new PanelEncoder(PANEL_AXIS_SENSITIVITY.y)

  constructor(private readonly consoleId: string, private readonly session: number) {}

  setSensitivity(value: PanelSensitivity) {
    const next = parsePanelSensitivity(value)
    const { p, r, y } = this.sensitivity
    if (!next || (p === next.p && r === next.r && y === next.y)) return
    this.sensitivity = next
    this.r.resetLevel()
    this.y.resetLevel()
  }

  read(input: Uint8Array, now: number): PanelMotionFrame {
    const [p] = getPanelJoystick(input)
    const [rPosition, yPosition] = getPanelEncoderPositions(input)
    const enabled: PanelMotionFrame['enabled'] = [!!input[70], !!input[74], !!input[77]]
    const stops: PanelMotionFrame['stops'] = [!!input[52], !!input[75], !!input[78]]
    const blocked = stops.some(Boolean) || enabled.filter(Boolean).length > 1
    const sensitivity = this.sensitivity
    const r = this.r.read(rPosition, now, enabled[1], blocked, sensitivity.r)
    const y = this.y.read(yPosition, now, enabled[2], blocked, sensitivity.y)
    return {
      consoleId: this.consoleId, session: this.session, seq: ++this.seq, at: Date.now(),
      values: [percent(p), r.value, y.value],
      rawValues: [percent(p), r.raw, y.raw],
      deltas: [r.delta, y.delta],
      invalid: this.r.invalid || this.y.invalid,
      enabled, stops, sensitivity,
    }
  }
}
