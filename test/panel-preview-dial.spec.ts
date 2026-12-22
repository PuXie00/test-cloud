import { describe, expect, it } from 'vitest'
import { PanelPreviewDial, previewGain } from '../shared/panel/preview-dial'
import { PANEL_AXIS_SENSITIVITY } from '../shared/panel/sensitivity'

const standard = PANEL_AXIS_SENSITIVITY.r

/** 每 50 ms 一帧喂计数，返回每帧影子转过的角度。 */
function dial(sensitivity = 100) {
  const knob = new PanelPreviewDial(standard)
  let at = 10_000
  return (counts: number, gap = 50) => knob.read(counts, at += gap, sensitivity)
}
const spin = (turn: ReturnType<typeof dial>, counts: number, frames: number) =>
  Array.from({ length: frames }, () => turn(counts))

describe('旋钮调影子的变速步长', () => {
  it('倍率在慢档为 1，随转速单调增大，每翻一倍转速乘同一个系数，到上限封顶', () => {
    expect(previewGain(0, standard)).toBe(1)
    expect(previewGain(standard.previewSlowCps, standard)).toBe(1)
    const ratio = previewGain(90, standard) / previewGain(45, standard)
    expect(ratio).toBeGreaterThan(1)
    expect(previewGain(180, standard) / previewGain(90, standard)).toBeCloseTo(ratio, 9)
    expect(previewGain(standard.fullScaleCps, standard)).toBeCloseTo(standard.previewMaxGain, 9)
    expect(previewGain(5000, standard)).toBeCloseTo(standard.previewMaxGain, 9)
  })

  it.each([1, -1])('慢转方向 %i 每格只走一个最小步长，转得再久也不加快', sign => {
    const turn = dial()
    for (const gap of [50, 100, 400, 1000]) {
      for (let i = 0; i < 10; i++) expect(turn(sign, gap)).toBeCloseTo(sign * 0.1, 9)
    }
  })

  it('默认灵敏度两格凑成一个最小步长，停顿不丢余量', () => {
    const turn = dial(50)
    expect(turn(1)).toBe(0)
    expect(turn(1, 2000)).toBeCloseTo(0.1, 9)
    expect(turn(1)).toBe(0)
    expect(turn(1)).toBeCloseTo(0.1, 9)
  })

  it('快转随转速加大步长，每格步长有上限，结果都是最小步长的整数倍', () => {
    const perCount = (counts: number) => spin(dial(), counts, 8).at(-1)! / counts
    expect(perCount(3)).toBeGreaterThan(perCount(1) * 2)
    expect(perCount(6)).toBeGreaterThan(perCount(3) * 2)
    const limit = standard.previewPerCount * standard.previewMaxGain
    expect(perCount(10)).toBeCloseTo(limit, 9)
    expect(perCount(30)).toBeCloseTo(limit, 9)
    for (const angle of spin(dial(35), 4, 12)) expect(Math.abs(angle * 10 - Math.round(angle * 10))).toBeLessThan(1e-9)
  })

  it('按计数逐条上报时，一格连着来几个计数仍是微调', () => {
    const turn = dial()
    for (let detent = 0; detent < 5; detent++) {
      const angles = [turn(1, 400), turn(1, 4), turn(1, 4), turn(1, 4)]
      for (const angle of angles) expect(angle).toBeCloseTo(0.1, 9)
    }
  })

  it('起转第一帧按微调走，不会一碰就跳', () => {
    const [first, second, third] = spin(dial(), 10, 3)
    expect(first).toBeCloseTo(1, 9)
    expect(second).toBeGreaterThan(first)
    expect(third).toBeGreaterThan(second)
  })

  it('快转后放慢，当帧就回到最小步长', () => {
    const turn = dial()
    spin(turn, 10, 10)
    expect(turn(1)).toBeCloseTo(0.1, 9)
    expect(turn(1)).toBeCloseTo(0.1, 9)
  })

  it('反向后第一帧从微调重新开始，不沿用原方向的速度和余量', () => {
    const turn = dial(50)
    spin(turn, 10, 10)
    turn(1)
    expect(turn(-2)).toBeCloseTo(-0.1, 9)
    spin(turn, -10, 10)
    expect(turn(2)).toBeCloseTo(0.1, 9)
  })

  it('停顿后再转从微调重新开始', () => {
    const turn = dial()
    const fast = spin(turn, 10, 10).at(-1)!
    for (let i = 0; i < 4; i++) expect(turn(0)).toBe(0)
    expect(turn(10)).toBeCloseTo(1, 9)
    expect(fast).toBeGreaterThan(10)
  })
})
