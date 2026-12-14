import type { PanelInput, PanelLamp } from './types'

export const LAMP_COUNT = 116
// 协议保留完整 116 个 RGB 槽位。实体中间 12 路推子只上报位置，79～90 不驱动灯。
export const PANEL_LAMP_INDICES: readonly number[] = Array.from({ length: LAMP_COUNT }, (_, index) => index)
  .filter(index => index < 79 || index > 90)
const FRAME_LENGTH = 256

// 输入是状态表的字节偏移，灯号是另一张布线图，两者完全独立。
const keyOffsets = new Map<number, string>([
  [12, 'Decimal'], [13, 'Enter'], [14, 'Backspace'], [15, 'Sign'], [16, 'Delete'], [17, 'Escape'],
  [20, 'FootSwitch'], [24, 'StopAll'], [25, 'KeyboardLock'], [26, 'Show'], [27, 'Control'], [28, 'Build'],
  [29, 'Program'], [30, 'Couple'], [31, 'Reset'], [32, 'Enable'], [33, 'Focus'],
  [34, 'Undo'], [35, 'Copy'], [36, 'Paste'], [42, 'Redo'], [44, 'NextPage'],
  [46, 'Check'], [47, 'Save'], [48, 'Record'], [49, 'Info'], [50, 'PrevChapter'], [51, 'NextChapter'],
  [52, 'V1Stop'], [54, 'Select'], [55, 'PrevPage'], [70, 'V1Enable'],
  [74, 'V2Enable'], [75, 'V2Stop'], [76, 'V2Home'], [77, 'V3Enable'], [78, 'V3Stop'],
  [79, 'V3Home'], [80, 'Talk'], [81, 'Go'],
])

// 厂家将 26～69 定义为功能键区，未标键帽的点位沿用原始偏移。
for (let offset = 26; offset <= 69; offset += 1) {
  if (!keyOffsets.has(offset)) keyOffsets.set(offset, `Key.${offset}`)
}
for (let digit = 0; digit <= 9; digit += 1) keyOffsets.set(2 + digit, `Digit${digit}`)

// 灯号按协议灯位图的物理位置，名称按实体面板的键帽。厂家标明槽位 57 为键盘锁灯。
const lampNumbers = new Map<string, number>([
  ['Couple', 66], ['Reset', 65], ['Enable', 64], ['Focus', 63], ['Go', 52], ['KeyboardLock', 57],
  ['Undo', 7], ['Redo', 0], ['Copy', 6], ['Paste', 1], ['Check', 5], ['Save', 2],
  ['Record', 4], ['Info', 3],
  ['Digit1', 23], ['Digit2', 16], ['Digit3', 15], ['Backspace', 8],
  ['Digit4', 22], ['Digit5', 17], ['Digit6', 14], ['Sign', 9],
  ['Digit7', 21], ['Digit8', 18], ['Digit9', 13], ['Delete', 10],
  ['Decimal', 19], ['Digit0', 20], ['Escape', 11], ['Enter', 12],
  ['PrevChapter', 48], ['NextChapter', 49], ['PrevPage', 50], ['NextPage', 51],
  ['StopAll', 58], ['Show', 62], ['Control', 61], ['Build', 60], ['Program', 59], ['Select', 53],
  ['Talk', 91], ['V1Stop', 54],
  ['V2Home', 67], ['V2Stop', 68], ['V3Home', 69], ['V3Stop', 70],
  ['RTopLeft', 71], ['RTopRight', 72], ['RBottomRight', 73], ['RBottomLeft', 74],
  ['YTopLeft', 75], ['YTopRight', 76], ['YBottomRight', 77], ['YBottomLeft', 78],
])
for (let column = 1; column <= 12; column += 1) {
  keyOffsets.set(160 + column, `A${column}`)
  keyOffsets.set(190 + column, `C${column}`)
  keyOffsets.set(210 + column, `B${column}`)
  keyOffsets.set(230 + column, `D${column}`)
  // A/C 灯线在相邻列折返，1 列 A=47/C=46，2 列 A=44/C=45。
  const top = 49 - 2 * column
  const odd = column % 2 === 1
  lampNumbers.set(`A${column}`, odd ? top : top - 1)
  lampNumbers.set(`C${column}`, odd ? top - 1 : top)
  lampNumbers.set(`B${column}`, 91 + column)
  lampNumbers.set(`D${column}`, 103 + column)
}

/** 只为有实体名称的灯铺业务底光，保留位仅供协议校准。 */
export const PANEL_LAMP_CONTROLS: readonly string[] = [...lampNumbers.keys()]

export function lampIndex(control: string): number | undefined {
  if (typeof control !== 'string') return undefined
  if (!control.startsWith('Light.')) return lampNumbers.get(control)
  const raw = control.slice(6)
  if (!/^(0|[1-9]\d{0,2})$/.test(raw)) return undefined
  const index = Number(raw)
  return PANEL_LAMP_INDICES.includes(index) ? index : undefined
}

/** 绑定到当前会话的完整 RGB 图。未提供的灯位默认为黑。 */
export function encodeLights(lamps: readonly PanelLamp[]): Uint8Array {
  const frame = new Uint8Array(LAMP_COUNT * 3)
  for (const lamp of lamps) {
    const index = lampIndex(lamp?.control)
    const rgb = lamp?.rgb
    if (index === undefined || !Array.isArray(rgb) || rgb.length !== 3) continue
    if (rgb.every(v => Number.isInteger(v) && v >= 0 && v <= 255)) frame.set(rgb, index * 3)
  }
  return frame
}

type Change = Pick<PanelInput, 'control' | 'type' | 'value'>
const joystick = ['JoystickX', 'JoystickY', 'JoystickTwist']

/** 诊断界面按厂家输入表的偏移顺序列出实际按住的键，包括接入时已按住的键。 */
export function getPressedPanelControls(frame: Uint8Array): string[] {
  const pressed: string[] = []
  for (let offset = 0; offset < frame.length; offset++) {
    if (!frame[offset]) continue
    const control = keyOffsets.get(offset)
    if (control) pressed.push(control)
  }
  return pressed
}

export function getPanelJoystick(frame: Uint8Array): [number, number, number] {
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength)
  return [view.getInt8(71), view.getInt8(72), view.getInt8(73)]
}

/** 两个大端 uint16 绝对计数。91/92 是厂家保留字节。 */
export function getPanelEncoderPositions(frame: Uint8Array): [number, number] {
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength)
  return [view.getUint16(93), view.getUint16(95)]
}

/** 每个已验证会话一个状态表。首帧只同步持续状态，长按键先抬起才能触发。 */
export class KeySnapshots {
  private previous?: Uint8Array
  private readonly heldAtConnect = new Set<number>()

  accept(bytes: Uint8Array): Change[] | null {
    if (bytes.length !== FRAME_LENGTH || bytes[0] !== 0x02) return null
    const previous = this.previous
    const changes: Change[] = []
    // 同包含锁状态变化时，业务先看到锁，再分派其它键。
    if (!previous || Boolean(previous[25]) !== Boolean(bytes[25])) {
      changes.push({ type: bytes[25] ? 'keydown' : 'keyup', control: 'KeyboardLock', value: bytes[25] ? 1 : 0 })
    }
    for (const [offset, control] of keyOffsets) {
      if (offset === 25) continue
      const pressed = Boolean(bytes[offset])
      if (!previous) {
        if (pressed) this.heldAtConnect.add(offset)
      } else if (this.heldAtConnect.has(offset)) {
        if (!pressed) this.heldAtConnect.delete(offset)
      } else if (Boolean(previous[offset]) !== pressed) {
        changes.push({ type: pressed ? 'keydown' : 'keyup', control, value: pressed ? 1 : 0 })
      }
    }
    for (let column = 1; column <= 12; column += 1) {
      const offset = 100 + column
      if (!previous || previous[offset] !== bytes[offset]) {
        changes.push({ type: 'faderchange', control: `Fader${column}`, value: bytes[offset] })
      }
    }
    if (previous) {
      const axes = getPanelJoystick(bytes)
      for (const [i, control] of joystick.entries()) {
        if (previous[71 + i] !== bytes[71 + i]) {
          changes.push({ type: 'joystickchange', control, value: axes[i] })
        }
      }
      const before = getPanelEncoderPositions(previous)
      for (const [i, position] of getPanelEncoderPositions(bytes).entries()) {
        const distance = (position - before[i] + 65536) % 65536
        // 16 位累计位置回绕。在恰好半圈处方向不可判定，重新取基线。
        if (distance !== 0 && distance !== 32768) {
          changes.push({ type: 'encoderturn', control: `Encoder${i + 1}`, value: distance > 32768 ? distance - 65536 : distance })
        }
      }
    }
    this.previous = Uint8Array.from(bytes)
    return changes
  }
}
