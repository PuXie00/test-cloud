import { expect, it } from 'vitest'
import {
  getPanelEncoderPositions, getPanelJoystick, getPressedPanelControls, KeySnapshots,
} from '../shared/panel/mapping'

it('将按键中的非零值归一为按下，仅向业务发送边沿，诊断可查看同时按住的键', () => {
  const decoder = new KeySnapshots()
  const frame = Buffer.alloc(256)
  frame[0] = 0x02
  frame[3] = 0xff
  frame[25] = 0x80
  frame[18] = frame[173] = 0xff // 保留字节
  expect(getPressedPanelControls(frame)).toEqual(['Digit1', 'KeyboardLock'])
  expect(decoder.accept(frame)?.filter(change => change.type === 'keydown')).toEqual([
    { control: 'KeyboardLock', type: 'keydown', value: 1 },
  ])
  frame[3] = frame[25] = 2
  expect(decoder.accept(frame)).toEqual([])
  frame[3] = frame[25] = 0
  expect(decoder.accept(frame)).toEqual([{ control: 'KeyboardLock', type: 'keyup', value: 0 }])
  frame[3] = 0x80
  expect(decoder.accept(frame)).toEqual([{ control: 'Digit1', type: 'keydown', value: 1 }])
  frame[3] = 0xff
  expect(decoder.accept(frame)).toEqual([])
  frame[3] = 0
  expect(decoder.accept(frame)).toEqual([{ control: 'Digit1', type: 'keyup', value: 0 }])
})

it('按厂家的 X/Y/Z 字节顺序读完整 int8，旋钮一二从 93 和 95 读大端累计值', () => {
  const decoder = new KeySnapshots()
  const frame = Buffer.alloc(256)
  frame[0] = 0x02
  frame.writeUInt16BE(0xffff, 93)
  frame.writeUInt16BE(0x0100, 95)
  decoder.accept(frame)
  frame[71] = 0x80
  frame[72] = 0x7f
  frame[73] = 0xff
  frame[91] = frame[92] = 0x13 // 保留字节
  frame.writeUInt16BE(0, 93)
  frame.writeUInt16BE(0x00ff, 95)
  expect(getPanelJoystick(frame)).toEqual([-128, 127, -1])
  expect(getPanelEncoderPositions(frame)).toEqual([0, 255])
  expect(decoder.accept(frame)).toEqual([
    { control: 'JoystickX', type: 'joystickchange', value: -128 },
    { control: 'JoystickY', type: 'joystickchange', value: 127 },
    { control: 'JoystickTwist', type: 'joystickchange', value: -1 },
    { control: 'Encoder1', type: 'encoderturn', value: 1 },
    { control: 'Encoder2', type: 'encoderturn', value: -1 },
  ])
})
