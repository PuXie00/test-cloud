import { describe, expect, it } from 'vitest'
import { motionRatio, PanelGesture } from '../shared/panel/jog'
import { PanelWireDiagnostics } from '../electron/hardware-service/wire-diagnostics'
import { PanelMotionSampler } from '../shared/panel/motion'
import type { PanelSensitivity } from '../shared/panel/sensitivity'

const full = { p: 100, r: 100, y: 100 }

function axes(sensitivity?: PanelSensitivity) {
  const frame = Buffer.alloc(256)
  frame[0] = 2
  frame[253] = 17
  const sampler = new PanelMotionSampler('desk', 7)
  if (sensitivity) sampler.setSensitivity(sensitivity)
  const turn = (r: number, y: number, now: number) => {
    frame.writeUInt16BE(r, 93)
    frame.writeUInt16BE(y, 95)
    return sampler.read(frame, now)
  }
  return { frame, turn, sampler }
}

describe('实体 P/R/Y 原子输入', () => {
  it('首帧同步实际使能、停止与 P 上下，旋钮先取基线，P 左右和扭动不串入', () => {
    const { frame, turn } = axes()
    frame[70] = frame[77] = frame[75] = 1
    frame.writeInt8(-128, 71)
    frame[72] = frame[73] = 100
    expect(turn(40000, 60000, 0)).toEqual({
      consoleId: 'desk', session: 7, seq: 1, at: expect.any(Number),
      values: [-100, 0, 0], rawValues: [-100, 0, 0], deltas: [0, 0], sensitivity: { p: 65, r: 50, y: 50 },
      enabled: [true, false, true], stops: [false, true, false], invalid: true,
    })
    frame[70] = frame[77] = frame[75] = 0
    frame[74] = frame[52] = frame[78] = 1
    frame[71] = 127
    expect(turn(40001, 59999, 10)).toMatchObject({
      seq: 2, values: [100, 0, 0], deltas: [0, 0],
      enabled: [false, true, false], stops: [true, false, true],
    })
    frame[71] = 0
    expect(turn(40001, 59999, 110).values).toEqual([0, 0, 0])
  })

  it.each([1, 2] as const)('旋钮 %i 按住拧到 50 就是满幅，再拧保持，反拧一格即减速，拧回起点输出为零', axis => {
    const { frame, turn } = axes()
    const read = (offset: number, now: number) => turn((65530 + offset) % 65536, (65540 - offset) % 65536, now)
    const sign = axis === 1 ? 1 : -1
    read(0, 0)
    frame[axis === 1 ? 74 : 77] = 1
    read(0, 50)
    const values: number[] = []
    const raw: number[] = []
    // 默认灵敏度每格 2.5：20 格是原始幅度 50，40 格是 100。
    ;[10, 20, 30, 40, 50, 49].forEach((offset, i) => {
      const report = read(offset, 100 + i * 50)
      values.push(report.values[axis] * sign)
      raw.push(report.rawValues![axis] * sign)
    })
    expect(values).toEqual([50, 100, 100, 100, 100, 95])
    expect(raw).toEqual([25, 50, 75, 100, 100, 97.5])
    expect(Math.abs(motionRatio(axis, values[1]))).toBe(1)

    frame[74] = frame[77] = 0
    read(49, 400)
    frame[axis === 1 ? 74 : 77] = 1
    read(49, 450)
    expect(read(55, 500).values[axis]).toBe(sign * 30)
    const back = read(49, 550)
    expect(back.values[axis]).toBe(0)
    expect(back.rawValues![axis]).toBe(0)
    expect(Math.abs(motionRatio(axis, back.values[axis]))).toBe(0)
  })

  it('校准页读到的仍是原始幅度', () => {
    const { frame, turn } = axes()
    const diagnostics = new PanelWireDiagnostics()
    diagnostics.subscribe(true)
    turn(0, 0, 0)
    frame[74] = 1
    turn(0, 0, 50)
    const report = turn(20, 0, 100)
    diagnostics.observe(frame)
    diagnostics.observeMotion(report)
    expect(report.values).toEqual([0, 100, 0])
    expect(diagnostics.flush()?.input?.motionValues).toEqual([0, 50, 0])
  })

  it('换算只作用于按住的旋钮，摇杆行程和松开时的转速读数不变', () => {
    const { frame, turn } = axes()
    frame.writeInt8(50, 71)
    turn(0, 0, 0)
    const report = turn(8, 65532, 50)
    expect(report.values).toEqual([50, 20, -10])
    expect(report.rawValues).toEqual(report.values)
  })

  it.each([1, 2] as const)('旋钮 %i 按住调到 60%% 后持续保持，反拧减速，松开清零且不带入影子', axis => {
    const { frame, turn } = axes(full)
    const key = axis === 1 ? 74 : 77
    const read = (offset: number, now: number) => turn((65534 + offset) % 65536, (65538 - offset) % 65536, now)
    const sign = axis === 1 ? 1 : -1
    read(0, 0)
    frame[key] = 1
    expect(read(1, 10).values[axis]).toBe(0)
    expect(read(7, 60).values[axis]).toBe(sign * 60)
    for (let t = 110; t <= 2060; t += 50) {
      const held = read(7, t)
      expect(held.values[axis]).toBe(sign * 60)
      expect(held.deltas[axis - 1]).toBe(0)
    }
    expect(read(5, 2110).values[axis]).toBe(sign * 40)
    frame[key] = 0
    const release = read(6, 2160)
    expect(release.values[axis]).toBe(0)
    expect(release.deltas[axis - 1]).toBe(0)
    expect(read(7, 2210).deltas[axis - 1]).toBe(sign)
    expect(read(7, 2310).values[axis]).toBe(0)
  })

  it('满幅不积压多余计数，反拧越过零点当帧幅度为零，继续拧才反向', () => {
    const { frame, turn } = axes(full)
    turn(10, 10, 0)
    frame[74] = 1
    turn(10, 10, 10)
    expect(turn(40, 10, 60).values[1]).toBe(100)
    expect(turn(39, 10, 110).values[1]).toBe(90)
    expect(turn(18, 10, 160).values[1]).toBe(0)
    expect(turn(18, 10, 210).values[1]).toBe(0)
    expect(turn(17, 10, 260).values[1]).toBe(-10)
  })

  it.each([1, 2] as const)('旋钮 %i 保持按住时正负双向过零，经过零点必须有新输入才换向', axis => {
    const { frame, turn } = axes()
    const gesture = new PanelGesture()
    let now = 0
    const rotate = (position: number) => {
      // R 从 65535 往正方向开始，Y 从 0 往负方向开始，覆盖两种回绕。
      now += 50
      const report = turn((65535 + position) % 65536, (65536 - position) % 65536, now)
      expect(report.invalid).toBe(false)
      expect(gesture.read(report, report.at)).toBe(true)
      return report.values[axis]
    }
    const sign = axis === 1 ? 1 : -1
    rotate(0)
    frame[axis === 1 ? 74 : 77] = 1
    expect(rotate(0)).toBe(0)
    expect(rotate(1)).toBe(sign * 5)
    expect(rotate(2)).toBe(sign * 10)
    expect(rotate(0)).toBe(0)
    expect(gesture.armed).toBe(axis)
    expect(gesture.neutralSeq).toBe(5)
    expect(rotate(0)).toBe(0)
    expect(rotate(-1)).toBe(-sign * 5)
    expect(gesture.armed).toBe(axis)
    expect(rotate(3)).toBe(0)
    expect(gesture.neutralSeq).toBe(8)
    expect(rotate(3)).toBe(0)
    expect(rotate(4)).toBe(sign * 5)
    expect(gesture.armed).toBe(axis)
  })

  it('未经过零的直接反向报文不可使能', () => {
    const { frame, turn } = axes()
    const gesture = new PanelGesture()
    const accept = (position: number, now: number, value?: number) => {
      const report = turn(position, 0, now)
      if (value !== undefined) report.values[1] = value
      gesture.read(report, report.at)
    }
    accept(0, 0)
    frame[74] = 1
    accept(0, 50)
    accept(1, 100)
    expect(gesture.armed).toBe(1)
    accept(1, 150, -5)
    expect(gesture.armed).toBeUndefined()
  })

  it('P 报告实际行程，R/Y 按各自灵敏度换算显示，保留原始增量', () => {
    const sensitivity = { p: 10, r: 25, y: 75 }
    const { frame, turn } = axes(sensitivity)
    frame.writeInt8(-5, 71)
    expect(Math.abs(motionRatio(0, turn(0, 100, 0).values[0]))).toBe(0)
    frame.writeInt8(6, 71)
    const report = turn(1, 99, 50)
    expect(report.sensitivity).toEqual(sensitivity)
    expect(report.values).toEqual([6, 1.25, -3.75])
    expect(report.deltas).toEqual([1, -1])
    expect(motionRatio(0, report.values[0])).toBeGreaterThan(0)
    frame.writeInt8(-6, 71)
    expect(turn(1, 99, 100).values[0]).toBe(-6)
    frame.writeInt8(100, 71)
    expect(turn(1, 99, 150).values).toEqual([100, 0, 0])
  })

  it('低灵敏度按计数保留小数，按住改设置后必须松开才能再动', () => {
    const { frame, turn, sampler } = axes({ p: 100, r: 10, y: 100 })
    turn(20, 0, 0)
    frame[74] = 1
    turn(20, 0, 50)
    expect(turn(19, 0, 100).values[1]).toBe(-1)
    expect(turn(18, 0, 150)).toMatchObject({ values: [0, -2, 0], rawValues: [0, -1, 0] })
    sampler.setSensitivity({ p: 100, r: 10, y: 100 })
    expect(turn(17, 0, 200).values[1]).toBe(-3)
    sampler.setSensitivity(full)
    expect(turn(16, 0, 250)).toMatchObject({ values: [0, 0, 0], invalid: true })
    expect(turn(15, 0, 300).values[1]).toBe(0)
    frame[74] = 0
    turn(15, 0, 350)
    frame[74] = 1
    turn(15, 0, 400)
    expect(turn(14, 0, 450).values[1]).toBe(-10)
  })

  it('摇杆灵敏度异常时作废手势，禁止按超范围曲线调速', () => {
    const { frame, turn } = axes()
    const gesture = new PanelGesture()
    const neutral = turn(0, 0, 0)
    gesture.read(neutral, neutral.at)
    frame[70] = 1
    const held = turn(0, 0, 50)
    gesture.read(held, held.at)
    expect(gesture.armed).toBe(0)
    frame[71] = 10
    const invalid = { ...turn(0, 0, 100), sensitivity: { ...full, p: 200 } }
    expect(gesture.read(invalid, invalid.at)).toBe(false)
    expect(gesture.armed).toBeUndefined()
  })

  it('按住 P 调整灵敏度后，即使回中也须重新按下', () => {
    const { frame, turn, sampler } = axes()
    const gesture = new PanelGesture()
    const accept = (pressed: boolean, position: number, now: number) => {
      frame[70] = Number(pressed)
      frame.writeInt8(position, 71)
      const report = turn(0, 0, now)
      gesture.read(report, report.at)
      return gesture.armed
    }
    accept(false, 0, 0)
    accept(true, 0, 50)
    expect(accept(true, 50, 100)).toBe(0)
    sampler.setSensitivity(full)
    expect(accept(true, 50, 150)).toBeUndefined()
    expect(accept(true, 0, 200)).toBeUndefined()
    expect(accept(true, 50, 250)).toBeUndefined()
    accept(false, 0, 300)
    expect(accept(true, 0, 350)).toBe(0)
  })

  it.each(['停止键', '双使能', '异常计数', '采样超时'])('%s 清除已保持的幅度，仍按住时不再起动', reason => {
    const { frame, turn } = axes()
    const gesture = new PanelGesture()
    const accept = (position: number, now: number) => {
      const report = turn(0, position, now)
      gesture.read(report, report.at)
      return report
    }
    accept(0, 0)
    frame[77] = 1
    accept(0, 50)
    expect(accept(6, 100).values[2]).toBe(30)
    expect(gesture.armed).toBe(2)
    const position = reason === '异常计数' ? 5000 : 6
    const now = reason === '采样超时' ? 350 : 150
    if (reason === '停止键') frame[78] = 1
    if (reason === '双使能') frame[74] = 1
    expect(accept(position, now)).toMatchObject({ values: [0, 0, 0], invalid: true })
    expect(gesture.armed).toBeUndefined()
    frame[78] = frame[74] = 0
    expect(accept(position + 2, now + 50)).toMatchObject({ values: [0, 0, 0], invalid: true })
    expect(gesture.armed).toBeUndefined()
    frame[77] = 0
    expect(accept(position + 2, now + 100).invalid).toBe(false)
    frame[77] = 1
    accept(position + 2, now + 150)
    expect(accept(position + 1, now + 200).values[2]).toBe(-5)
    expect(gesture.armed).toBe(2)
  })

  it('16 位计数双向回绕，转速只取最近 100 ms，同样的计数不重复移动影子', () => {
    const { turn } = axes(full)
    turn(65535, 0, 0)
    expect(turn(0, 65535, 10)).toMatchObject({ values: [0, 5, -5], deltas: [1, -1] })
    expect(turn(5, 65532, 50)).toMatchObject({ values: [0, 30, -20], deltas: [5, -3] })
    expect(turn(5, 65532, 110)).toMatchObject({ values: [0, 25, -15], deltas: [0, 0] })
    expect(turn(5, 65532, 150).values).toEqual([0, 0, 0])
  })

  it('转速封顶，反向不沿用旧余量，半圈与跳变仅重建基线', () => {
    const { turn } = axes(full)
    turn(0, 300, 0)
    expect(turn(24, 270, 50)).toMatchObject({ values: [0, 100, -100], deltas: [24, -30] })
    expect(turn(23, 273, 75)).toMatchObject({ values: [0, -5, 15], deltas: [-1, 3] })
    expect(turn(32791, 3000, 90)).toMatchObject({ values: [0, 0, 0], deltas: [0, 0] })
    expect(turn(32790, 3001, 99)).toMatchObject({ values: [0, -5, 5], deltas: [-1, 1] })
  })
})
