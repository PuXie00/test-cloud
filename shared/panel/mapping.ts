import type { PanelInput, PanelLamp } from './types'

export const LAMP_COUNT = 116
const FRAME_LENGTH = 256

// 输入是状态表的字节偏移，灯号是另一张布线图，两者完全独立。
const keyOffsets = new Map<number, string>([
  [12, 'Decimal'], [13, 'Enter'], [14, 'Backspace'], [15, 'Sign'], [16, 'Delete'], [17, 'Escape'],
  [20, 'FootSwitch'], [24, 'StopAll'], [25, 'KeyboardLock'], [26, 'Show'], [27, 'Control'],
  [29, 'Program'], [30, 'Couple'], [31, 'Reset'], [32, 'Enable'], [33, 'Focus'],
  [34, 'Undo'], [35, 'Copy'], [36, 'Paste'], [42, 'Redo'], [44, 'NextPage'],
  [46, 'Check'], [47, 'Save'], [48, 'Record'], [49, 'Info'], [50, 'PrevChapter'], [51, 'NextChapter'],
  [52, 'V1Stop'], [54, 'Select'], [55, 'PrevPage'], [70, 'V1Enable'],
  [74, 'V2Enable'], [75, 'V2Stop'], [76, 'V2Home'], [77, 'V3Enable'], [78, 'V3Stop'],
  [79, 'V3Home'], [80, 'Talk'],
])

// 未命名、旧面板功能及与实物冲突的按键只能用于逐键联调。搭建在协议原表写作 282。
for (let offset = 18; offset <= 81; offset += 1) {
  if (!keyOffsets.has(offset) && (offset < 71 || offset > 73)) keyOffsets.set(offset, `Key.${offset}`)
}
for (let digit = 0; digit <= 9; digit += 1) keyOffsets.set(2 + digit, `Digit${digit}`)
for (let offset = 161; offset <= 250; offset += 1) keyOffsets.set(offset, `Key.${offset}`)

// 图纸存在版本差异，仅使用位置与功能可对应的灯。其余保留原始单灯诊断入口。
const lampNumbers = new Map<string, number>([
  ['Undo', 7], ['Redo', 0], ['Copy', 6], ['Paste', 1], ['Check', 5], ['Save', 2],
  ['Record', 4], ['Info', 3], ['Backspace', 8], ['Sign', 9], ['Delete', 10], ['Escape', 11],
  ['Enter', 12], ['Decimal', 19], ['Digit0', 20], ['Digit4', 22], ['Digit5', 17], ['Digit6', 14],
  ['Couple', 66], ['Reset', 65], ['StopAll', 58], ['Select', 53], ['Talk', 91],
  ['V2Home', 67], ['V2Stop', 68], ['V3Home', 69], ['V3Stop', 70],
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
  lampNumbers.set(`Fader${column}`, 91 - column)
  lampNumbers.set(`B${column}`, 91 + column)
  lampNumbers.set(`D${column}`, 103 + column)
}

type SiteControl = 'Go' | 'Build'
export interface PanelBindings {
  inputs: ReadonlyMap<number, SiteControl>
  lamps: ReadonlyMap<SiteControl, number>
}
type SiteMappings = Partial<Record<SiteControl, { input?: string; lamp?: string }>>

/** 同一端子的两个声明一并作废。原始 Key./Light. 标识始终可用于未确认的现场。 */
export function confirmPanelBindings(raw: SiteMappings): PanelBindings {
  const inputs = new Map<number, SiteControl>()
  const lamps = new Map<SiteControl, number>()
  for (const name of ['Go', 'Build'] as const) {
    const settings = raw[name]
    if (!settings) continue
    const other = raw[name === 'Go' ? 'Build' : 'Go']
    const input = settings.input
    if (input && input !== other?.input) {
      const offset = Number(input.slice(4))
      if (input === `Key.${offset}` && keyOffsets.get(offset) === input) inputs.set(offset, name)
    }
    const lamp = settings.lamp
    if (lamp?.startsWith('Light.') && lamp !== other?.lamp) {
      const index = lampIndex(lamp)
      if (index !== undefined && !Array.from(lampNumbers.values()).includes(index)) lamps.set(name, index)
    }
  }
  return { inputs, lamps }
}

export function lampIndex(control: string, bindings?: PanelBindings): number | undefined {
  if (typeof control !== 'string') return undefined
  if (control === 'Go' || control === 'Build') return bindings?.lamps.get(control)
  if (!control.startsWith('Light.')) return lampNumbers.get(control)
  const raw = control.slice(6)
  if (!/^(0|[1-9]\d{0,2})$/.test(raw)) return undefined
  const index = Number(raw)
  return index < LAMP_COUNT ? index : undefined
}

/** 绑定到当前会话的完整 RGB 图。未提供的灯位默认为黑。 */
export function encodeLights(lamps: readonly PanelLamp[], bindings?: PanelBindings): Uint8Array {
  const frame = new Uint8Array(LAMP_COUNT * 3)
  for (const lamp of lamps) {
    const index = lampIndex(lamp?.control, bindings)
    const rgb = lamp?.rgb
    if (index === undefined || !Array.isArray(rgb) || rgb.length !== 3) continue
    if (rgb.every(v => Number.isInteger(v) && v >= 0 && v <= 255)) frame.set(rgb, index * 3)
  }
  return frame
}

type Change = Pick<PanelInput, 'control' | 'type' | 'value'>
const joystick = ['JoystickY', 'JoystickX', 'JoystickTwist']

/** 每个已验证会话一个状态表。首帧只同步持续状态，长按键先抬起才能触发。 */
export class KeySnapshots {
  private previous?: Uint8Array
  private readonly heldAtConnect = new Set<number>()
  constructor(private readonly bindings?: PanelBindings) {}

  accept(bytes: Uint8Array): Change[] | null {
    if (bytes.length !== FRAME_LENGTH || bytes[0] !== 0x02) return null
    for (const [offset, control] of keyOffsets) {
      if ((!control.startsWith('Key.') || this.bindings?.inputs.has(offset)) && bytes[offset] > 1) return null
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    if (joystick.some((_, i) => Math.abs(view.getInt8(71 + i)) > 100)) return null

    const previous = this.previous
    const changes: Change[] = []
    // 同包含锁状态变化时，业务先看到锁，再分派其它键。
    if (!previous || previous[25] !== bytes[25]) {
      changes.push({ type: bytes[25] ? 'keydown' : 'keyup', control: 'KeyboardLock', value: bytes[25] })
    }
    for (const [offset, protocolName] of keyOffsets) {
      const control = this.bindings?.inputs.get(offset) ?? protocolName
      const value = bytes[offset]
      if (offset === 25 || value > 1) continue
      if (!previous) {
        if (value === 1) this.heldAtConnect.add(offset)
      } else if (this.heldAtConnect.has(offset)) {
        if (value === 0) this.heldAtConnect.delete(offset)
      } else if (previous[offset] !== value) {
        changes.push({ type: value ? 'keydown' : 'keyup', control, value })
      }
    }
    for (let column = 1; column <= 12; column += 1) {
      const offset = 100 + column
      if (!previous || previous[offset] !== bytes[offset]) {
        changes.push({ type: 'faderchange', control: `Fader${column}`, value: bytes[offset] })
      }
    }
    if (previous) {
      for (const [i, control] of joystick.entries()) {
        if (previous[71 + i] !== bytes[71 + i]) {
          changes.push({ type: 'joystickchange', control, value: view.getInt8(71 + i) })
        }
      }
      for (let encoder = 1; encoder <= 3; encoder += 1) {
        const offset = 89 + encoder * 2
        const before = previous[offset] * 256 + previous[offset + 1]
        const distance = (view.getUint16(offset) - before + 65536) % 65536
        // 16 位累计位置回绕。在恰好半圈处方向不可判定，重新取基线。
        if (distance !== 0 && distance !== 32768) {
          changes.push({ type: 'encoderturn', control: `Encoder${encoder}`, value: distance > 32768 ? distance - 65536 : distance })
        }
      }
    }
    this.previous = Uint8Array.from(bytes)
    return changes
  }
}
