import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import type { PanelMotionFrame } from '@shared/panel/motion'
import { PANEL_AXIS_SENSITIVITY } from '@shared/panel/sensitivity'
import type { PanelLamp } from '@shared/panel/types'
import {
  frameMotionRatio, motionAxes, PANEL_JOG_LEASE_MS, PanelGesture,
  type ModelRunDirections, type MotorDirections, type PanelJogAxis, type PanelJogDeviceParams,
} from '@shared/panel/jog'
import { hasOtherManualHold, setManualHold } from '@/app/hot-standby/manual-hold-registry'
import { tryStartPanelJog, endPanelJog } from '@/app/pages/console/hooks/jog-start-throttle'
import { panel } from './panel-events'
import { readPanelFocus, subscribePanelFocus } from './panel-focus'
import { panelLampColor } from './panel-lights'

export type PanelMotionAxis = {
  label: string
  detail?: string
  ids: number[]
  modelRunDirections?: ModelRunDirections
  motorDirections?: MotorDirections
  deviceParams?: PanelJogDeviceParams
  maxSpeed: number
  accelSeconds: number
  running: boolean
  /** P 传带方向的比例 × 采样秒数，由模型按各自速度积分。R/Y 传旋钮的角度增量。 */
  preview?: (delta: number) => void
  onJogStart?: () => void
}
export type PanelMotionTarget = {
  kind: 'model' | 'motor'
  key: string
  axes: readonly (PanelMotionAxis | null)[]
  rangeProtect?: boolean
}

type DisplayAxis = Pick<PanelMotionAxis, 'label' | 'detail' | 'running'> & { enabled: boolean; value: number }
type Snapshot = { axes: DisplayAxis[]; notice?: string }
type Hold = { axis: PanelJogAxis; token: string; confirmed: boolean; moving: boolean }
const controls = ['P', 'R', 'Y']
const corners = ['TopRight', 'BottomRight', 'BottomLeft', 'TopLeft']
const holdId = 'panel-jog'
const showJogError = (error: unknown) => {
  toast.error((error instanceof Error && error.message) || '点动指令失败')
}
const listeners = new Set<() => void>()
let display: Snapshot = { axes: [] }
function publish(snapshot: Snapshot) {
  display = snapshot
  for (const fn of listeners) fn()
}
const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
export const usePanelMotion = () => useSyncExternalStore(subscribe, () => display)

// 不把遥测中的运动状态放进标识，起动后的正常反馈不能中断本次按住。
function targetKey(target: PanelMotionTarget | null) {
  return target && JSON.stringify([target.kind, target.key, target.rangeProtect,
    target.axes.map(axis => axis && [
      axis.ids, axis.modelRunDirections, axis.motorDirections, axis.deviceParams, axis.maxSpeed, axis.accelSeconds,
    ])])
}

function updateLamps(axes: DisplayAxis[], target: PanelMotionTarget | null, frame?: PanelMotionFrame) {
  const lamps: PanelLamp[] = []
  for (const i of motionAxes) {
    const axis = axes[i]
    const live = target?.axes[i]
    const available = !!live && (live.maxSpeed > 0 || !!live.preview)
    lamps.push({ control: 'V' + (i + 1) + 'Stop', rgb: panelLampColor(
      frame?.stops[i] ? 'pressed' : axis?.running ? 'running' : live?.maxSpeed ? 'available' : 'unavailable') })
    if (i === 0) continue
    const count = Math.ceil(Math.abs(axis?.value ?? 0) / 25)
    corners.forEach((corner, n) => {
      const lit = (axis?.value < 0 ? 3 - n : n) < count
      lamps.push({ control: controls[i] + corner, rgb: panelLampColor(
        !available ? 'unavailable' : lit ? axis.running ? 'running' : 'active' :
          axis.enabled ? 'available' : 'unavailable') })
    })
  }
  panel.setLights(lamps)
}

/** 手动与调试共用一个输入所有者。只在页面实际挂载且目标唯一时接受操作。 */
class MotionInput {
  private target: PanelMotionTarget | null = null
  private key: string | null = null
  private gesture = new PanelGesture()
  private hold?: Hold
  private last?: PanelMotionFrame
  private timeout?: ReturnType<typeof setTimeout>
  private notice?: string
  private usedLights = false

  constructor(private readonly windows: readonly Window[], private readonly available: boolean,
    private readonly online: boolean) {}

  setTarget(target: PanelMotionTarget | null) {
    const key = targetKey(target)
    if (key !== this.key) {
      this.cancel()
      this.key = key
    } else if (this.hold) {
      // 运动反馈退回静止后，继续推杆不能再次起动已经停下的物体。
      if (target?.axes[this.hold.axis]?.running) this.hold.moving = true
      else if (this.hold.moving) this.cancel('设备已停，请松开使能')
    }
    this.target = target
    if (this.last) this.render()
  }

  private allowed() {
    const status = panel.getStatus()
    if (!this.available || status.state !== 'online' || status.stopBlocked || panel.isKeyLocked() ||
        panel.isDiagnostic() || !this.target) return false
    const focus = readPanelFocus(this.windows)
    return !!focus.document && !focus.hasModal && !focus.editing
  }

  private render() {
    const frame = this.last
    const target = frame && this.allowed() ? this.target : null
    const axes = frame ? motionAxes.map(i => {
      const axis = target?.axes[i]
      const active = this.hold?.axis === i && this.hold
      const running = !!active && active.confirmed && !!axis?.running
      const detail = running ? '点动中' : active ? '等待运动反馈' : frame.enabled[i] ?
        this.gesture.armed === i ? '使能按住' : i === 0 ? '松开并回中' : '请松开旋钮' : axis?.preview ? '影子' : axis?.detail
      return { label: axis?.label ?? '', detail, enabled: frame.enabled[i], running, value: frame.values[i] }
    }) : []
    const axis = this.hold?.axis
    const low = axis !== undefined && frame && frameMotionRatio(frame, axis) === 0
    publish({ axes, notice: low ? controls[axis] + ' 零位低速，松开停止' : this.notice })
    if (target || this.usedLights) updateLamps(axes, target, frame)
    this.usedLights = !!target
  }

  private release() {
    const hold = this.hold
    if (!hold) return
    this.hold = undefined
    void window.panelApi?.jog?.({ type: 'stop', token: hold.token }).catch(showJogError)
    setManualHold(holdId, null)
    endPanelJog()
  }

  private cancel(notice?: string) {
    this.release()
    this.gesture.reset()
    this.notice = notice
  }

  reset = () => {
    clearTimeout(this.timeout)
    this.cancel()
    this.last = undefined
    this.render()
  }

  checkFocus = () => {
    if (!this.allowed()) {
      this.cancel()
      this.render()
    }
  }

  private async jog(frame: PanelMotionFrame, axis: PanelJogAxis) {
    const target = this.target!
    const spec = target.axes[axis]
    const send = window.panelApi?.jog
    const current = this.hold
    if (!spec || !send || !this.online || !(spec.maxSpeed > 0) || !spec.ids.length ||
        (!current && spec.running) || hasOtherManualHold(holdId, new Set(spec.ids))) {
      this.cancel(!this.online ? '主控未连接' : '当前目标不可点动')
      return
    }
    if (!current && !tryStartPanelJog()) {
      this.cancel('请松开使能，稍后重试')
      return
    }
    const hold = current ?? { axis, token: crypto.randomUUID(), confirmed: false, moving: false }
    this.hold = hold
    if (!current) setManualHold(holdId, spec.ids)
    const { seq, session } = frame
    let ok = false
    try {
      ok = await send(current ? { type: 'update', token: hold.token, seq } : {
        type: 'start', token: hold.token, seq, session, generation: panel.getStatus().stopGeneration ?? 0,
        axis, kind: target.kind, rangeProtect: !!target.rangeProtect,
        modelRunDirections: spec.modelRunDirections,
        motorDirections: spec.motorDirections,
        deviceParams: spec.deviceParams,
        ids: [...spec.ids], maxSpeed: spec.maxSpeed, accelSeconds: spec.accelSeconds,
      })
    } catch (error) {
      if (this.hold === hold) showJogError(error)
    }
    if (this.hold !== hold) return
    // 主控返回的失败原因由 onJogFault 统一提示，布尔结果只负责撤销占用。
    if (!ok) this.cancel('请松开使能')
    else if (!current) {
      hold.confirmed = true
      spec.onJogStart?.()
    } else return
    this.render()
  }

  frame = (frame: PanelMotionFrame) => {
    const status = panel.getStatus()
    if (status.state !== 'online' || frame.session !== status.session || frame.consoleId !== status.consoleId) return
    const now = Date.now()
    const prev = this.gesture.last
    clearTimeout(this.timeout)
    if (!this.gesture.read(frame, now)) return this.reset()
    this.last = frame
    if (frame.enabled.some(Boolean) || motionAxes.some(i => frameMotionRatio(frame, i))) {
      this.timeout = setTimeout(this.reset, PANEL_JOG_LEASE_MS - (now - frame.at))
    }

    const target = this.target
    const axis = this.gesture.armed
    if (!target || !this.allowed() || frame.stops.some(Boolean)) {
      this.cancel(!target && frame.enabled.some(Boolean) ? '当前无可点动目标' : undefined)
    } else if (frame.enabled.some(Boolean)) {
      if (axis === undefined) {
        const release = frame.enabled[0] ? '松开使能并回中' : '请松开旋钮后重新按下'
        this.cancel(frame.enabled.filter(Boolean).length > 1 ? '请只按一路使能' : this.notice ?? release)
      }
      else if (this.hold && this.hold.axis !== axis) this.cancel('请松开使能')
      else if (this.hold || frameMotionRatio(frame, axis)) {
        // 初按零位不启动，已点动时回零继续对同一目标发调速和续期请求。
        void this.jog(frame, axis)
      }
    } else {
      this.release()
      this.notice = undefined
      if (target.kind === 'model' && prev) {
        for (const i of motionAxes) {
          const spec = target.axes[i]
          if (!this.gesture.canPreview(i) || !spec?.preview || spec.running) continue
          // P 连续积分，旋钮只累加新到的计数，停转后的速率尾段不移动影子。
          const knob = i === 1 ? 'r' : 'y'
          const delta = i === 0 ? frameMotionRatio(frame, i) *
            Math.min(100, frame.at - prev.at) / 1000 :
            frame.deltas[i - 1] * PANEL_AXIS_SENSITIVITY[knob].previewPerCount * ((frame.sensitivity?.[knob] ?? 100) / 100)
          if (delta) spec.preview(delta)
        }
      }
    }
    this.render()
  }
}

const targets = new Map<symbol, PanelMotionTarget>()
let input: MotionInput | undefined
function refreshTarget() {
  input?.setTarget(targets.size === 1 ? targets.values().next().value ?? null : null)
}

export function usePanelMotionTarget(target: PanelMotionTarget | null) {
  const owner = useRef(Symbol('panel-motion'))
  useLayoutEffect(() => {
    const id = owner.current
    return () => { targets.delete(id); refreshTarget() }
  }, [])
  useLayoutEffect(() => {
    if (target) targets.set(owner.current, target)
    else targets.delete(owner.current)
    refreshTarget()
  }, [target])
}

export function usePanelMotionInput(windows: readonly Window[], available: boolean, session: symbol | null,
  scope: string) {
  useLayoutEffect(() => {
    const api = window.panelApi
    if (!api?.onMotion) return
    const controller = new MotionInput(windows, available, !!session)
    input = controller
    refreshTarget()
    const off = api.onMotion(controller.frame)
    const offFault = api.onJogFault?.(message => {
      controller.reset()
      toast.error(message)
    })
    const offFocus = subscribePanelFocus(windows, controller.checkFocus)
    panel.addEventListener('contextchange', controller.reset)
    return () => {
      off()
      offFault?.()
      offFocus()
      panel.removeEventListener('contextchange', controller.reset)
      input = undefined
      controller.reset()
    }
  }, [windows, available, session, scope])
}
