import { describe, expect, it } from 'vitest'
import { PanelMotionSampler } from '../shared/panel/motion'

function axes() {
  const frame = Buffer.alloc(256)
  frame[0] = 2
  frame[253] = 17
  const sampler = new PanelMotionSampler('desk', 7)
  const turn = (r: number, y: number, now: number) => {
    frame.writeUInt16BE(r, 93)
    frame.writeUInt16BE(y, 95)
    return sampler.read(frame, now)
  }
  return { frame, turn }
}

describe('实体 P/R/Y 原子输入', () => {
  it('首帧同步实际使能、停止与 P 上下，旋钮先取基线，P 左右和扭动不串入', () => {
    const { frame, turn } = axes()
    frame[70] = frame[77] = frame[75] = 1
    frame.writeInt8(-128, 71)
    frame[72] = frame[73] = 100
    expect(turn(40000, 60000, 0)).toEqual({
      consoleId: 'desk', session: 7, seq: 1, at: expect.any(Number),
      values: [-100, 0, 0], deltas: [0, 0],
      enabled: [true, false, true], stops: [false, true, false],
    })
    frame[70] = frame[77] = frame[75] = 0
    frame[74] = frame[52] = frame[78] = 1
    frame[71] = 127
    expect(turn(40001, 59999, 10)).toMatchObject({
      seq: 2, values: [100, 5, -5], deltas: [1, -1],
      enabled: [false, true, false], stops: [true, false, true],
    })
    frame[71] = 0
    expect(turn(40001, 59999, 110).values).toEqual([0, 0, 0])
  })

  it('16 位计数双向回绕，转速只取最近 100 ms，同样的计数不重复移动影子', () => {
    const { turn } = axes()
    turn(65535, 0, 0)
    expect(turn(0, 65535, 10)).toMatchObject({ values: [0, 5, -5], deltas: [1, -1] })
    expect(turn(5, 65532, 50)).toMatchObject({ values: [0, 30, -20], deltas: [5, -3] })
    expect(turn(5, 65532, 110)).toMatchObject({ values: [0, 25, -15], deltas: [0, 0] })
    expect(turn(5, 65532, 150).values).toEqual([0, 0, 0])
  })

  it('转速封顶，反向不沿用旧余量，半圈与跳变仅重建基线', () => {
    const { turn } = axes()
    turn(0, 300, 0)
    expect(turn(24, 270, 50)).toMatchObject({ values: [0, 100, -100], deltas: [24, -30] })
    expect(turn(23, 273, 75)).toMatchObject({ values: [0, -5, 15], deltas: [-1, 3] })
    expect(turn(32791, 3000, 90)).toMatchObject({ values: [0, 0, 0], deltas: [0, 0] })
    expect(turn(32790, 3001, 99)).toMatchObject({ values: [0, -5, 5], deltas: [-1, 1] })
  })
})
