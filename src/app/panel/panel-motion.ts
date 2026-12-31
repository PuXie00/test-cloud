import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import type { PanelMotionFrame } from '@shared/panel/motion'
import { PanelPreviewDial } from '@shared/panel/preview-dial'
import { PANEL_AXIS_SENSITIVITY } from '@shared/panel/sensitivity'
import type { PanelLamp } from '@shared/panel/types'
import {
  frameMotionRatio, motionAxes, PANEL_JOG_LEASE_MS, PanelGesture,
  type ModelRunDirections, type MotorDirections, type PanelJogAxis, type PanelJogDeviceParams,
} from '@shared/panel/jog'
import { hasOtherManualHold, setManualHold } from '@/app/hot-standby/manual-hold-registry'
import { JOG_READY, type JogClearance } from '@/app/pages/console/hooks/jog-clearance'
import {
  endPanelJog, isScreenJogging, JOG_WAIT_LIMIT_MS, noteJogReleased, onWaitingJogCancelled, tryStartPanelJog,
} from '@/app/pages/console/hooks/jog-start-throttle'
import { panel } from './panel-events'
import { focusBlockReason, readPanelFocus, subscribePanelFocus } from './panel-focus'
import { panelLampColor } from './panel-lights'

export type PanelMotionAxis = {
  label: string
  detail?: string
  /** 点动的是谁、最快多少，如「摆动架-01 · 最快 50 mm/s」。手动控制没显示时，按下使能就弹出来。 */
  summary?: string
  ids: number[]
  modelRunDirections?: ModelRunDirections
  motorDirections?: MotorDirections
  deviceParams?: PanelJogDeviceParams
  maxSpeed: number
  accelSeconds: number
  running: boolean
  /** 现在不能点动的原因和怎么办，供拒绝起动和主控报错时说明。 */
  refusal?: string
  /** 起动前逐帧询问。正在回原或 GO 时由它先发停止，按住等到停稳再起动。 */
  clear?: () => JogClearance
  /** P 传带方向的比例 × 采样秒数，由模型按各自速度积分。R/Y 传旋钮变速换算后的角度增量。 */
  preview?: (delta: number) => void
  /** 现在不能调影子的原因。 */
  previewRefusal?: string
  onJogStart?: () => void
}
export type PanelMotionTarget = {
  kind: 'model' | 'motor'
  key: string
  axes: readonly (PanelMotionAxis | null)[]
  rangeProtect?: boolean
}

type DisplayAxis = Pick<PanelMotionAxis, 'label' | 'detail' | 'running'> & { enabled: boolean; value: number }
type Snapshot = {
  axes: DisplayAxis[]
  notice?: string
  prompt?: string // 使能按住、推了就会动：点动的是谁、最快多少
  blocked?: string // 推了、转了却不起作用的原因，每帧重新判断
}
type Hold = {
  axis: PanelJogAxis; token: string; confirmed: boolean; moving: boolean
  kind: PanelMotionTarget['kind']; ids: readonly number[]
}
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
/** 手动控制没显示时要弹出来的话。逐帧采样时文字没变就不重新渲染。 */
export const usePanelMotionMessages = () => ({
  prompt: useSyncExternalStore(subscribe, () => display.prompt),
  warning: useSyncExternalStore(subscribe, () => display.blocked ?? display.notice),
})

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
  private readonly dials = {
    r: new PanelPreviewDial(PANEL_AXIS_SENSITIVITY.r),
    y: new PanelPreviewDial(PANEL_AXIS_SENSITIVITY.y),
  }
  private hold?: Hold
  private stopping?: Promise<unknown> // 上次松开的停止还没应答
  private waitingSince?: number // 按住等着，还没发出点动
  private last?: PanelMotionFrame
  private timeout?: ReturnType<typeof setTimeout>
  private notice?: string
  private blocked?: string
  private targetReason?: string // 没有可操作的对象时，页面给出的原因
  private usedLights = false

  constructor(private readonly windows: readonly Window[], private readonly available: boolean,
    private readonly online: boolean) {}

  setTarget(target: PanelMotionTarget | null, reason?: string) {
    this.targetReason = reason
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
    const armed = this.gesture.armed
    const spec = armed === undefined ? undefined : target?.axes[armed]
    publish({
      axes,
      notice: low ? controls[axis] + ' 零位低速，松开停止' : this.notice,
      prompt: spec?.summary && spec.maxSpeed > 0 && this.online
        ? `${controls[armed!]} ${spec.label} · ${spec.summary}` : undefined,
      blocked: this.blocked,
    })
    if (target || this.usedLights) updateLamps(axes, target, frame)
    this.usedLights = !!target
  }

  private release() {
    const hold = this.hold
    if (!hold) return
    this.hold = undefined
    const stopping = window.panelApi?.jog?.({ type: 'stop', token: hold.token }).catch(showJogError)
    this.stopping = stopping
    void stopping?.finally(() => { if (this.stopping === stopping) this.stopping = undefined })
    noteJogReleased(hold.kind, hold.axis, hold.ids)
    setManualHold(holdId, null)
    endPanelJog()
  }

  private cancel(notice?: string) {
    this.release()
    this.gesture.reset()
    this.dials.r.reset()
    this.dials.y.reset()
    this.waitingSince = undefined
    this.notice = notice
  }

  reset = () => {
    clearTimeout(this.timeout)
    this.cancel()
    this.blocked = undefined
    this.last = undefined
    this.render()
  }

  /** 整个面板都不能操作设备的原因。锁屏、校准、切到别的软件时不说。 */
  private whyBlocked() {
    if (panel.getStatus().stopBlocked) return '正在总停止，结束后再操作'
    if (!this.available || panel.isDiagnostic()) return
    if (panel.isKeyLocked()) return '键盘已锁，解锁后再操作'
    const focus = readPanelFocus(this.windows)
    if (!focus.document) return
    return focusBlockReason(focus) ?? (this.target ? undefined : this.targetReason)
  }

  checkFocus = () => {
    if (!this.allowed()) {
      this.cancel()
      this.render()
    }
  }

  /** 起动被主控拒绝时补上设备当前的状态。已经动起来后的调速失败照原文提示。 */
  explain = (message: string) => {
    const refusal = this.hold && !this.hold.confirmed ? this.target?.axes[this.hold.axis]?.refusal : undefined
    return refusal ? message + '：' + refusal : message
  }

  /** 等停稳时按了停止或总停止，停稳后也不能自己起动。 */
  cancelWait = () => {
    if (this.waitingSince === undefined) return
    this.cancel('已停止，松开后重按')
    this.render()
  }

  /** 不能动时说清原因。wait 保留这次按住，下一帧再问；blocked 须松开重按。 */
  private clearance(spec: PanelMotionAxis): JogClearance {
    if (isScreenJogging()) return { state: 'blocked', notice: '屏幕上正在点动，松开后再操作' }
    if (this.stopping) return { state: 'wait', notice: '正在停止，停稳后接着动' }
    if (spec.clear) return spec.clear()
    return spec.running ? { state: 'blocked', notice: spec.refusal ?? '正在运动，停稳后再操作' } : JOG_READY
  }

  private async jog(frame: PanelMotionFrame, axis: PanelJogAxis) {
    const target = this.target!
    const spec = target.axes[axis]
    const send = window.panelApi?.jog
    const current = this.hold
    if (!this.online || !send) return this.cancel('主控未连接')
    if (!spec?.ids.length) {
      return this.cancel(target.kind === 'motor' ? '实轴只能用 P 摇杆点动' : `所选物体没有虚轴 ${axis + 1}`)
    }
    if (!(spec.maxSpeed > 0)) return this.cancel(spec.refusal ?? '没有可用的点动速度，请检查速度参数')
    if (!current) {
      const clearance = this.clearance(spec)
      if (clearance.state === 'blocked') return this.cancel(clearance.notice)
      if (clearance.state === 'wait') {
        this.waitingSince ??= frame.at
        if (frame.at - this.waitingSince >= JOG_WAIT_LIMIT_MS) return this.cancel('设备还没停稳，检查后重按')
        this.notice = clearance.notice
        return
      }
    }
    if (hasOtherManualHold(holdId, new Set(spec.ids))) return this.cancel('所选设备正被其他操作驱动，结束后再操作')
    if (!current && !tryStartPanelJog()) {
      // 起动间隔没到就保持按住，下一帧再试。这期间按了停止同样作罢。
      this.waitingSince ??= frame.at
      return
    }
    this.waitingSince = undefined
    const hold: Hold = current ?? {
      axis, token: crypto.randomUUID(), confirmed: false, moving: false, kind: target.kind, ids: [...spec.ids],
    }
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
    this.blocked = undefined
    if (!target || !this.allowed() || frame.stops.some(Boolean)) {
      this.cancel(!target && frame.enabled.some(Boolean) ? '当前无可点动目标' : undefined)
      const touched = frame.enabled.some(Boolean) || frameMotionRatio(frame, 0) !== 0 || frame.deltas.some(Boolean)
      if (touched && !frame.stops.some(Boolean)) this.blocked = this.whyBlocked()
    } else if (frame.enabled.some(Boolean)) {
      if (axis === undefined) {
        const release = frame.enabled[0] ? '松开使能并回中' : '请松开旋钮后重新按下'
        this.cancel(frame.enabled.filter(Boolean).length > 1 ? '请只按一路使能' : this.notice ?? release)
      }
      else if (this.hold && this.hold.axis !== axis) this.cancel('请松开使能')
      else {
        // 等停稳的提示每帧重新判断，摇杆回中就收起。
        this.notice = undefined
        // 初按零位不启动，已点动时回零继续对同一目标发调速和续期请求。
        if (this.hold || frameMotionRatio(frame, axis)) void this.jog(frame, axis)
        else this.waitingSince = undefined
      }
    } else {
      this.release()
      this.waitingSince = undefined
      this.notice = undefined
      if (target.kind === 'model' && prev) {
        for (const i of motionAxes) {
          const spec = target.axes[i]
          if (!this.gesture.canPreview(i)) continue
          if (!spec?.preview || spec.running) {
            if (i === 0 ? frameMotionRatio(frame, i) : frame.deltas[i - 1]) {
              this.blocked = spec ? spec.previewRefusal ?? '正在运动，停稳后再调影子' : `所选物体没有虚轴 ${i + 1}`
            }
            continue
          }
          // P 连续积分，旋钮只累加新到的计数，停转后的速率尾段不移动影子。
          const knob = i === 1 ? 'r' : 'y'
          const delta = i === 0 ? frameMotionRatio(frame, i) *
            Math.min(100, frame.at - prev.at) / 1000 :
            this.dials[knob].read(frame.deltas[i - 1], frame.at, frame.sensitivity?.[knob] ?? 100)
          if (delta) spec.preview(delta)
        }
      }
    }
    this.render()
  }
}

const targets = new Map<symbol, PanelMotionTarget>()
const reasons = new Map<symbol, string>()
let input: MotionInput | undefined
const only = <T,>(entries: ReadonlyMap<symbol, T>) => entries.size === 1 ? entries.values().next().value : undefined
function refreshTarget() {
  input?.setTarget(only(targets) ?? null, only(reasons))
}

/** 登记摇杆、旋钮的控制对象。现在没有可操作的对象就传 null，用 reason 说明原因。 */
export function usePanelMotionTarget(target: PanelMotionTarget | null, reason?: string) {
  const owner = useRef(Symbol('panel-motion'))
  useLayoutEffect(() => {
    const id = owner.current
    return () => { targets.delete(id); reasons.delete(id); refreshTarget() }
  }, [])
  useLayoutEffect(() => {
    const id = owner.current
    if (target) targets.set(id, target)
    else targets.delete(id)
    if (!target && reason) reasons.set(id, reason)
    else reasons.delete(id)
    refreshTarget()
  }, [target, reason])
}

/** online 是有能用的主控。所选设备的主控断过、切过仿真由目标的 key 体现，别的主控变化不打断按住的点动。 */
export function usePanelMotionInput(windows: readonly Window[], available: boolean, online: boolean,
  scope: string) {
  useLayoutEffect(() => {
    const api = window.panelApi
    if (!api?.onMotion) return
    const controller = new MotionInput(windows, available, online)
    input = controller
    refreshTarget()
    const off = api.onMotion(controller.frame)
    const offFault = api.onJogFault?.(message => {
      const text = controller.explain(message)
      controller.reset()
      toast.error(text)
    })
    const offFocus = subscribePanelFocus(windows, controller.checkFocus)
    const offWait = onWaitingJogCancelled(controller.cancelWait)
    panel.addEventListener('contextchange', controller.reset)
    return () => {
      off()
      offFault?.()
      offFocus()
      offWait()
      panel.removeEventListener('contextchange', controller.reset)
      input = undefined
      controller.reset()
    }
  }, [windows, available, online, scope])
}
