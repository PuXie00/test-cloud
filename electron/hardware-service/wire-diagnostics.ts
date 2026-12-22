import { getPanelEncoderPositions, getPanelJoystick, getPressedPanelControls } from '../../shared/panel/mapping'
import type { PanelWireSnapshot } from '../../shared/panel/types'
import type { PanelMotionFrame } from '../../shared/panel/motion'

/** 按接收顺序保存最近帧。仅在诊断窗口的刷新周期内解码并跨进程复制。 */
export class PanelWireDiagnostics {
  private input?: Buffer
  private motionValues?: PanelMotionFrame['values']
  private dmx?: Buffer
  private receivedAt = 0
  private sequence = 0
  private dirty = false
  private active = false

  observe(packet: Buffer): void {
    if (packet.length === 513) {
      this.dmx = packet
      this.receivedAt = Date.now()
      this.sequence++
    } else if (packet.length === 256 && packet[0] === 0x02) {
      this.input = packet
      this.motionValues = undefined
    } else {
      return
    }
    this.dirty = true
  }

  observeMotion(frame: PanelMotionFrame): void {
    this.motionValues = frame.rawValues ?? frame.values
  }

  subscribe(active: boolean): void {
    this.active = active
    this.dirty = true
  }

  flush(): PanelWireSnapshot | undefined {
    if (!this.active || !this.dirty) return
    this.dirty = false
    const input = this.input
    return {
      input: input && {
        hardware: input[253], major: input[254], minor: input[255],
        cached: !input.subarray(1).some(Boolean), pressed: getPressedPanelControls(input),
        faders: Array.from(input.subarray(101, 113)), fader27: input[127], fader28: input[128],
        encoders: getPanelEncoderPositions(input), joystick: getPanelJoystick(input),
        motionValues: this.motionValues,
      },
      dmx: this.dmx && {
        sequence: this.sequence, receivedAt: this.receivedAt, startCode: this.dmx[0],
        channels: Array.from(this.dmx.subarray(1)),
      },
    }
  }
}
