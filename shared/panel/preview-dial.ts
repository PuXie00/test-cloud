import type { PanelEncoderStandard } from './sensitivity'

/** 影子角度的最小步长，与界面输入框的一位小数一致。 */
export const PANEL_PREVIEW_STEP = 0.1
// 采样约 50 ms 一帧，取三帧左右的平均转速。单帧突发不会立刻走大步。
const RATE_WINDOW_MS = 150

type PreviewStandard = Pick<PanelEncoderStandard,
  'previewPerCount' | 'previewSlowCps' | 'previewMaxGain' | 'fullScaleCps'>

/** 转速（计数/秒）对应的步长倍率：慢档 1 倍，之后在对数坐标上线性增大，到满幅转速封顶。 */
export function previewGain(cps: number, { previewSlowCps, previewMaxGain, fullScaleCps }: PreviewStandard) {
  const travel = Math.log(cps / previewSlowCps) / Math.log(fullScaleCps / previewSlowCps)
  return previewMaxGain ** Math.min(1, Math.max(0, travel))
}

/**
 * 松开的旋钮调影子：慢转微调，快转加大步长。只用于影子的目标角度，点动不经过这里。
 * 转速取本帧和近期平均中较小的一个，加速平缓，放慢、反向、停顿后当帧就回到微调。
 */
export class PanelPreviewDial {
  private samples: { at: number; delta: number }[] = []
  private rest = 0 // 不足一个最小步长的余量，单位为步

  constructor(private readonly standard: PreviewStandard) {}

  reset() {
    this.samples.length = 0
    this.rest = 0
  }

  /** 传入本帧的有向计数，返回影子要转的角度，总是最小步长的整数倍。 */
  read(delta: number, at: number, sensitivity: number): number {
    if (!delta) return 0
    if (this.samples.length && delta * this.samples[0].delta < 0) this.reset()
    while (this.samples.length && at - this.samples[0].at >= RATE_WINDOW_MS) this.samples.shift()
    const previous = this.samples.at(-1)
    this.samples.push({ at, delta })
    const current = previous ? Math.abs(delta) * 1000 / (at - previous.at) : 0
    const recent = Math.abs(this.samples.reduce((sum, sample) => sum + sample.delta, 0)) * 1000 / RATE_WINDOW_MS
    const gain = previewGain(Math.min(current, recent), this.standard)
    this.rest += delta * gain * this.standard.previewPerCount * sensitivity / 100 / PANEL_PREVIEW_STEP
    // 容许浮点误差，凑满整步时不多等一格。
    const steps = Math.trunc(this.rest + Math.sign(delta) * 1e-6)
    this.rest -= steps
    return steps * PANEL_PREVIEW_STEP
  }
}
