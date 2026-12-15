import { getPanelEncoderPositions, getPanelJoystick } from './mapping'

/** 同一份已验证的 256 字节输入块，三个维度的顺序均为 P、R、Y。 */
export type PanelMotionFrame = {
  consoleId: string
  session: number
  seq: number
  at: number // 输入到达时的 UTC 毫秒
  values: [number, number, number] // P 上下、R 转速、Y 转速，均为 −100～100
  deltas: [number, number] // 本次 R、Y 的有向脉冲增量，不积分速度
  enabled: [boolean, boolean, boolean]
  stops: [boolean, boolean, boolean]
}

// 旋钮只提供累计计数。满速所需的每秒计数须按实板手感标定。
export const PANEL_ENCODER_FULL_SCALE_CPS = 200
const WINDOW_MS = 100
const FULL_SCALE_COUNTS = PANEL_ENCODER_FULL_SCALE_CPS * WINDOW_MS / 1000
const percent = (value: number) => Math.min(100, Math.max(-100, Math.round(value)))

export class PanelEncoderRate {
  private previous?: number
  private samples: { time: number; delta: number }[] = []

  read(position: number, now: number) {
    const previous = this.previous
    this.previous = position
    if (previous === undefined) return { delta: 0, value: 0 }
    // 大端无符号累计值的最短有向增量，包含 65535 ↔ 0 回绕。
    const distance = (position - previous + 65536) % 65536
    const delta = distance > 32768 ? distance - 65536 : distance
    // 半圈歧义、计数器重置等异常跳变不参与点动或影子，下一帧从新读数开始。
    if (Math.abs(delta) > FULL_SCALE_COUNTS * 2) {
      this.samples.length = 0
      return { delta: 0, value: 0 }
    }
    // 只使用本方向最近 100 ms 内真实增加的计数，反转立即丢弃旧方向的余量。
    while (this.samples.length && now - this.samples[0].time >= WINDOW_MS) this.samples.shift()
    if (delta) {
      if (this.samples.length && delta * this.samples[0].delta < 0) this.samples.length = 0
      this.samples.push({ time: now, delta })
    }
    const counts = this.samples.reduce((sum, sample) => sum + sample.delta, 0)
    return { delta, value: percent(counts * 100 / FULL_SCALE_COUNTS) }
  }
}

/** 由子进程按实际收包读取。速率使用单调时钟，跨进程新鲜度使用 UTC 毫秒。 */
export class PanelMotionSampler {
  private seq = 0
  private readonly r = new PanelEncoderRate()
  private readonly y = new PanelEncoderRate()

  constructor(private readonly consoleId: string, private readonly session: number) {}

  read(input: Uint8Array, now: number): PanelMotionFrame {
    const [p] = getPanelJoystick(input)
    const [rPosition, yPosition] = getPanelEncoderPositions(input)
    const r = this.r.read(rPosition, now)
    const y = this.y.read(yPosition, now)
    return {
      consoleId: this.consoleId, session: this.session, seq: ++this.seq, at: Date.now(),
      values: [percent(p), r.value, y.value],
      deltas: [r.delta, y.delta],
      enabled: [!!input[70], !!input[74], !!input[77]],
      stops: [!!input[52], !!input[75], !!input[78]],
    }
  }
}
