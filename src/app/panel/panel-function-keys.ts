import { useLayoutEffect, useRef } from 'react'
import { flushSync } from 'react-dom'
import type { PanelInput, PanelLamp, PanelStatus } from '@shared/panel/types'
import { panel } from './panel-events'
import { panelOverlaySelector, readPanelFocus, subscribePanelFocus } from './panel-focus'
import { getPanelFieldCommand } from './panel-keypad'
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
const functionKeys = [...new Set([...fieldKeys, ...contextKeys, 'Select', 'Info', 'Save',
  'PrevPage', 'NextPage', 'PrevChapter', 'NextChapter', 'Build', 'Program', 'Control', 'Show'])]
const black: PanelLamp['rgb'] = [0, 0, 0]
const ready: PanelLamp['rgb'] = [35, 105, 125]
const selected: PanelLamp['rgb'] = [76, 214, 251]
const pressed: PanelLamp['rgb'] = [205, 245, 255]
const attention: PanelLamp['rgb'] = [255, 160, 35]
const marker = 'button[data-panel-command]'
const modalOrCommand = marker + ',' + panelOverlaySelector
const hidden = '[hidden],[inert],[aria-hidden="true"],[role="tabpanel"][data-state="inactive"]'

function lampColor(action: Command | undefined, held: boolean) {
  if (action?.state === 'pending' || action?.state === 'warning') return attention
  if (held && action?.run) return pressed
  if (action?.state === 'active') return selected
  return action?.run ? ready : black
}

function visibleTargets(doc: Document | null) {
  if (!doc) return []
  const scope = doc.activeElement?.closest('[data-panel-command-scope]') ?? doc
  return Array.from(scope.querySelectorAll<HTMLButtonElement>(marker)).filter(button =>
    !button.closest(hidden) && (button.checkVisibility?.({ visibilityProperty: true }) ?? true))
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
  useLayoutEffect(() => {
    current.current = context
    refresh.current()
  })
  useLayoutEffect(() => {
    const held = new Set<string>()
    let mounted = true
    let generation = 0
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
      if (focus.hasModal && !(key === 'Info' && focus.onlySettingsOpen)) return
      // PanelEvents already owns the held modifier used by the selection tools.
      if (key === 'Select') return { run: () => {} }
      if (contextKeys.includes(key)) {
        const editor = resolvePanelEditorCommand(key, doc, windows)
        if (editor) return editor
        return buttonCommand(targets.filter(button => button.dataset.panelCommand === key), doc)
      }
      return current.current.commands[key]
    }
    const draw = () => {
      const focus = readPanelFocus(windows)
      if (!live() || !focus.document) held.clear()
      const targets = live() ? visibleTargets(focus.document) : []
      const lamps = functionKeys.map((control): PanelLamp => {
        const action = resolve(control, focus, targets)
        return { control, rgb: lampColor(action, held.has(control)) }
      })
      const { status } = current.current
      lamps.push({ control: 'KeyboardLock', rgb: status.state === 'online' && status.keyLocked ? attention : black },
        { control: 'StopAll', rgb: status.state !== 'online' ? black : status.stopBlocked ? attention : ready })
      panel.setLights(lamps)
    }
    const keyDown = ({ detail }: CustomEvent<PanelInput>) => {
      if (!functionKeys.includes(detail.control)) return
      const focus = readPanelFocus(windows)
      const action = resolve(detail.control, focus, visibleTargets(focus.document))
      if (!action?.run || action.state === 'pending') return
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
      panel.setLights([...functionKeys, 'KeyboardLock', 'StopAll'].map(control => ({control, rgb: black})))
    }
  }, [windows])
}
