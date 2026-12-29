import { useLayoutEffect, useRef } from 'react'
import { flushSync } from 'react-dom'
import { toast } from 'sonner'
import type { PanelInput, PanelLamp, PanelStatus } from '@shared/panel/types'
import { panel } from './panel-events'
import { panelLampColor, type PanelLampState } from './panel-lights'
import { focusBlockReason, panelOverlaySelector, readPanelFocus, subscribePanelFocus } from './panel-focus'
import { getPanelFieldCommand, startPanelField } from './panel-keypad'
import { resolvePanelEditorCommand, subscribePanelEditorCommands } from './panel-editor-commands'

type Command = { run?: () => void; state?: 'active' | 'pending' | 'warning' }
type Context = {
  available: boolean
  plcOnline: boolean
  status: PanelStatus
  calibrationOpen: boolean
  commands: Readonly<Record<string, Command | undefined>>
}

const digits = Array.from({ length: 10 }, (_, digit) => 'Digit' + digit)
const fieldKeys = [...digits, 'Decimal', 'Backspace', 'Sign', 'Delete', 'Enter', 'Copy', 'Paste', 'Undo', 'Redo']
const contextKeys = ['Couple', 'Reset', 'Enable', 'Focus', 'Copy', 'Paste', 'Delete', 'Escape', 'Check', 'Record']
const manualKeys: Readonly<Record<string, string>> = { Couple: '耦合', Enable: '使能', Reset: '复位', Record: '保存位姿' }
const functionKeys = [...new Set([...fieldKeys, ...contextKeys, 'Select', 'Info', 'Save',
  'PrevPage', 'NextPage', 'PrevChapter', 'NextChapter', 'Build', 'Program', 'Control', 'Show'])]
const marker = 'button[data-panel-command]'
const modalOrCommand = marker + ',' + panelOverlaySelector
const hidden = '[hidden],[inert],[aria-hidden="true"],[role="tabpanel"][data-state="inactive"]'

function lampState(action: Command | undefined, held: boolean): PanelLampState {
  if (action?.state === 'pending' || action?.state === 'warning') return action.state
  if (held && action?.run) return 'pressed'
  if (action?.state === 'active') return 'active'
  return action?.run ? 'available' : 'unavailable'
}

function visibleTargets(doc: Document | null) {
  if (!doc) return []
  const scope = doc.activeElement?.closest('[data-panel-command-scope]') ?? doc
  return Array.from(scope.querySelectorAll<HTMLButtonElement>(marker)).filter(button =>
    !button.closest(hidden) && (button.checkVisibility?.({ visibilityProperty: true }) ?? true))
}

/** 控制页的手动控制一直挂着，没显示时、在别的屏幕上时也从它取按钮。整个控制台只有一份，不会认错对象。 */
function manualButton(windows: readonly Window[], key: string) {
  if (!(key in manualKeys)) return
  const buttons = windows.filter(view => !view.closed).flatMap(view =>
    Array.from(view.document.querySelectorAll<HTMLButtonElement>(`[data-panel-manual] button[data-panel-command="${key}"]`)))
  return buttons.length === 1 ? buttons[0] : undefined
}

function buttonCommand(buttons: HTMLButtonElement[], doc: Document): Command | undefined {
  const button = buttons.length === 1 ? buttons[0] : buttons.find(candidate => candidate === doc.activeElement)
  if (!button) return
  const { panelState } = button.dataset
  const state = panelState === 'active' || panelState === 'pending' || panelState === 'warning' ? panelState : undefined
  const disabled = button.matches(':disabled,[aria-disabled="true"]') || state === 'pending'
  return {
    state: disabled && state !== 'pending' && state !== 'warning' ? undefined : state,
    run: disabled ? undefined : () => button.click(),
  }
}

/** The current field, dialog or visible business control also determines which lamp can light. */
export function usePanelFunctionKeys(windows: readonly Window[], context: Context) {
  const current = useRef(context)
  const refresh = useRef<() => void>(() => {})
  const ownsGo = !!context.commands.Go
  // 手动目标撤销时，先还原底色，再由通道的布局回调接管 GO。
  useLayoutEffect(() => {
    if (ownsGo) return () => panel.setLights([{ control: 'Go', rgb: panelLampColor('unavailable') }])
  }, [ownsGo])
  useLayoutEffect(() => {
    current.current = context
    refresh.current()
  })
  useLayoutEffect(() => {
    const held = new Set<string>()
    let mounted = true
    let generation = 0
    const pending = new Set<string>()
    let pulse: ReturnType<typeof setInterval> | undefined
    const drawPending = () => {
      const rgb = panelLampColor('pending')
      panel.setLights(Array.from(pending, control => ({ control, rgb })))
    }
    const live = () => {
      const { available, calibrationOpen, status } = current.current
      const latest = panel.getStatus()
      return mounted && available && !calibrationOpen && !panel.isDiagnostic() &&
        latest.state === 'online' && status.session === latest.session && status.consoleId === latest.consoleId &&
        status.state === 'online' && !status.keyLocked && !panel.isKeyLocked()
    }
    const resolve = (key: string, focus: ReturnType<typeof readPanelFocus>, targets: HTMLButtonElement[]): Command | undefined => {
      const doc = focus.document
      if (!live() || !doc) return
      if (['Couple', 'Enable', 'Reset'].includes(key) && (!current.current.plcOnline || panel.getStatus().stopBlocked)) return
      if (focus.pendingCommands.includes(key)) return { state: 'pending' }
      if (key === 'Escape' && (focus.hasModal || focus.editing)) {
        const target = focus.escapeTarget
        if (!target) return
        return { run: () => {
          const view = doc.defaultView
          if (!view) return
          target.dispatchEvent(new view.KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
        } }
      }
      if (focus.editing) {
        if (!focus.canEditField || !fieldKeys.includes(key)) return
        const { session, consoleId } = current.current.status
        const field = focus.activeElement
        const sequence = generation
        return getPanelFieldCommand(key, doc, () => {
          const now = readPanelFocus(windows)
          const status = panel.getStatus()
          return sequence === generation && live() && status.state === 'online' && !status.keyLocked && status.session === session &&
            status.consoleId === consoleId && now.canEditField && now.activeElement === field
        })
      }
      if (focus.hasModal) return
      if (key === 'Go' && focus.activeElement?.closest('input, [data-panel-go-target]')) return
      // PanelEvents already owns the held modifier used by the selection tools.
      if (key === 'Select') return { run: () => {} }
      if (contextKeys.includes(key)) {
        const editor = resolvePanelEditorCommand(key, doc, windows)
        if (editor) return editor
        const visible = targets.filter(button => button.dataset.panelCommand === key)
        const manual = visible.length === 0 && manualButton(windows, key)
        return buttonCommand(manual ? [manual] : visible, doc)
      }
      if (digits.includes(key) || key === 'Sign') {
        const entry = resolvePanelEditorCommand('Type', doc, windows)
        return entry && { run: () => {
          entry.run()
          startPanelField(key, doc)
        } }
      }
      return current.current.commands[key]
    }
    /** 手动控制没显示时，这几个键按了没反应要说明原因。弹窗开着时一看便知，不用再说。 */
    const explain = (key: string, focus: ReturnType<typeof readPanelFocus>) => {
      const button = manualButton(windows, key)
      if (!live() || focus.hasModal || !button?.closest('[hidden]')) return
      const reason = panel.getStatus().stopBlocked ? '正在总停止，结束后再操作'
        : focusBlockReason(focus)
          ?? (key !== 'Record' && !current.current.plcOnline ? `未连接主控，不能${manualKeys[key]}` : button.dataset.panelReason)
      if (reason) toast.warning(reason, { id: 'panel-function-key' })
    }
    const draw = () => {
      const focus = readPanelFocus(windows)
      if (!live() || !focus.document) held.clear()
      const targets = live() ? visibleTargets(focus.document) : []
      const lamps: PanelLamp[] = []
      const now = Date.now()
      pending.clear()
      const paint = (control: string, state: PanelLampState) => {
        if (state === 'pending') pending.add(control)
        lamps.push({ control, rgb: panelLampColor(state, now) })
      }
      const paintCommand = (control: string) => paint(control, lampState(resolve(control, focus, targets), held.has(control)))
      functionKeys.forEach(paintCommand)
      if (current.current.commands.Go) paintCommand('Go')
      else held.delete('Go')
      const { status } = current.current
      const online = status.state === 'online'
      paint('KeyboardLock', online && panel.isKeyLocked() ? 'active' : 'unavailable')
      paint('StopAll', !online ? 'unavailable' : status.stopBlocked ? 'pending' : held.has('StopAll') ? 'pressed' : 'available')
      panel.setLights(lamps)
      // 呼吸灯只刷新正在等待的键，避免定时遍历所有屏幕上的业务按钮。
      if (pending.size && pulse === undefined) pulse = setInterval(drawPending, 100)
      if (!pending.size && pulse !== undefined) {
        clearInterval(pulse)
        pulse = undefined
      }
    }
    const keyDown = ({ detail }: CustomEvent<PanelInput>) => {
      if (detail.control === 'StopAll') {
        held.add(detail.control)
        // 让总停止回调直接处理，不为按下反馈扫描各屏控件。
        if (!panel.getStatus().stopBlocked) panel.setLights([{ control: 'StopAll', rgb: panelLampColor('pressed') }])
        return
      }
      if (detail.control === 'Go' ? !current.current.commands.Go : !functionKeys.includes(detail.control)) return
      const focus = readPanelFocus(windows)
      const action = resolve(detail.control, focus, visibleTargets(focus.document))
      if (!action?.run || action.state === 'pending') {
        if (action?.state !== 'pending') explain(detail.control, focus)
        return
      }
      held.add(detail.control)
      // A panel snapshot may contain several edges. The next key must see a newly opened dialog or page.
      flushSync(action.run)
      draw()
    }
    const keyUp = ({ detail }: CustomEvent<PanelInput>) => { if (held.delete(detail.control)) draw() }
    const reset = () => { generation++; held.clear(); draw() }
    refresh.current = draw
    panel.addEventListener('keydown', keyDown)
    panel.addEventListener('keyup', keyUp)
    panel.addEventListener('contextchange', reset)
    const stopFocus = subscribePanelFocus(windows, draw)
    const stopEditor = subscribePanelEditorCommands(draw)
    const observer = new MutationObserver(records => {
      const relevant = records.some(record => {
        if (record.type === 'attributes') {
          const el = record.target as Element
          return el === el.ownerDocument.activeElement || el.matches(modalOrCommand) ||
            record.attributeName === 'data-panel-command' || !!el.querySelector(modalOrCommand)
        }
        return [...record.addedNodes, ...record.removedNodes].some(node => {
          if (node.nodeType !== 1) return false
          const el = node as Element
          return el.matches(modalOrCommand) || !!el.querySelector(modalOrCommand)
        })
      })
      if (relevant) draw()
    })
    const documents = windows.filter(view => !view.closed).map(view => view.document)
    for (const doc of documents) {
      observer.observe(doc.body, {
        subtree: true, childList: true, attributes: true,
        attributeFilter: [
          'data-panel-command', 'data-panel-state', 'data-panel-pending-command', 'data-panel-escape-disabled', 'data-state',
          'aria-disabled', 'disabled', 'hidden', 'inert', 'aria-hidden', 'readonly', 'type',
          'min', 'step', 'maxlength', 'inputmode', 'data-numeric-precision',
        ],
      })
      doc.addEventListener('selectionchange', draw)
      doc.addEventListener('input', draw)
    }
    draw()
    return () => {
      mounted = false
      clearInterval(pulse)
      refresh.current = () => {}
      observer.disconnect()
      stopEditor()
      stopFocus()
      for (const doc of documents) {
        doc.removeEventListener('selectionchange', draw)
        doc.removeEventListener('input', draw)
      }
      panel.removeEventListener('keydown', keyDown)
      panel.removeEventListener('keyup', keyUp)
      panel.removeEventListener('contextchange', reset)
      panel.setLights([...functionKeys, 'KeyboardLock', 'StopAll'].map(control => ({ control, rgb: panelLampColor('unavailable') })))
    }
  }, [windows])
}
