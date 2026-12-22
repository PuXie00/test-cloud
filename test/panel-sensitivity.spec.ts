import { afterEach, describe, expect, it, vi } from 'vitest'
import { frameMotionRatio } from '../shared/panel/jog'
import { PanelMotionSampler } from '../shared/panel/motion'
import {
  DEFAULT_PANEL_SENSITIVITY, PANEL_AXIS_SENSITIVITY, parseSavedPanelSensitivity, toSavedPanelSensitivity,
} from '../shared/panel/sensitivity'

afterEach(() => {
  vi.doUnmock('../shared/panel/sensitivity')
  vi.resetModules()
})

describe('三根虚轴各自的灵敏度标准', () => {
  it('默认值取自各轴的标准，虚轴 1 比原来的 50% 大 30%', () => {
    expect(DEFAULT_PANEL_SENSITIVITY).toEqual({ p: 65, r: 50, y: 50 })
    expect(PANEL_AXIS_SENSITIVITY.p.defaultPercent).toBe(50 * 1.3)
    expect(PANEL_AXIS_SENSITIVITY.r).not.toBe(PANEL_AXIS_SENSITIVITY.y)
  })

  it.each([-1, 1])('P 方向 %i：低灵敏度便于微调，各档满行程均达上限', sign => {
    const frame = Buffer.alloc(256)
    const sampler = new PanelMotionSampler('desk', 1)
    const ratio = (travel: number) => {
      frame.writeInt8(sign * travel, 71)
      const report = sampler.read(frame, 0)
      expect(report.values[0]).toBe(sign * Math.min(travel, 100))
      return Math.abs(frameMotionRatio(report, 0))
    }
    const standard = ratio(43)
    let previous = 0
    for (let p = 10; p <= 100; p += 5) {
      sampler.setSensitivity({ ...DEFAULT_PANEL_SENSITIVITY, p })
      expect(ratio(5)).toBe(0)
      expect(ratio(6)).toBeGreaterThan(0)
      const mid = ratio(43) // 死区外有效行程的 40%
      expect(mid).toBeGreaterThan(previous)
      if (p === 10) expect(mid).toBeCloseTo(0.16)
      if (p === 65) expect(mid).toBe(standard)
      if (p === 100) expect(mid).toBeCloseTo(0.4)
      expect(ratio(100)).toBe(1)
      expect(ratio(127)).toBe(1)
      previous = mid
    }
  })

  it('R、Y 各按自己的换算，改一根的标准不影响另一根', async () => {
    vi.resetModules()
    vi.doMock('../shared/panel/sensitivity', async importOriginal => {
      const actual = await importOriginal<typeof import('../shared/panel/sensitivity')>()
      const { r, y } = actual.PANEL_AXIS_SENSITIVITY
      return { ...actual, PANEL_AXIS_SENSITIVITY: { ...actual.PANEL_AXIS_SENSITIVITY,
        r: { ...r, jogStepPercent: 2 }, y: { ...y, fullScaleCps: 100 } } }
    })
    const { PanelMotionSampler: Sampler } = await import('../shared/panel/motion')
    const sampler = new Sampler('desk', 1)
    sampler.setSensitivity({ p: 100, r: 100, y: 100 })
    const frame = Buffer.alloc(256)
    const turn = (r: number, y: number, now: number) => {
      frame.writeUInt16BE(r, 93)
      frame.writeUInt16BE(y, 95)
      return sampler.read(frame, now)
    }
    turn(100, 100, 0)
    // 松开时 100 ms 内各转 5 个计数：R 满幅仍是 200 计数/秒，Y 改成 100 计数/秒。
    expect(turn(105, 105, 50).values).toEqual([0, 25, 50])
    frame[74] = 1
    turn(105, 105, 100)
    // 按住 R：每计数 2 个百分点原始幅度，输出翻倍，Y 的换算不受影响。
    expect(turn(110, 105, 150)).toMatchObject({ values: [0, 20, 0], rawValues: [0, 10, 0] })
  })
})

describe('本机保存的灵敏度', () => {
  it.each([
    [{ p: 50, r: 50, y: 50 }, { p: 65, r: 50, y: 50 }],
    [{ p: 50, r: 30, y: 80 }, { p: 65, r: 30, y: 80 }],
    [{ p: 40, r: 50, y: 100 }, { p: 40, r: 50, y: 100 }],
  ])('旧文件 %o 只把仍是旧默认 50%% 的轴换成新默认', (saved, expected) => {
    expect(parseSavedPanelSensitivity(saved)).toEqual(expected)
  })

  it('新文件带版本号，之后存下的 50% 按有意设置读回', () => {
    const value = { p: 50, r: 10, y: 100 }
    const file = JSON.parse(JSON.stringify(toSavedPanelSensitivity(value)))
    expect(file).toEqual({ version: 2, ...value })
    expect(parseSavedPanelSensitivity(file)).toEqual(value)
  })

  it.each([null, 'invalid', {}, { p: 50, r: 50 }, { version: 2, p: 55, r: 50, y: 3 }])('无效内容 %o 不采用', raw => {
    expect(parseSavedPanelSensitivity(raw)).toBeNull()
  })
})
