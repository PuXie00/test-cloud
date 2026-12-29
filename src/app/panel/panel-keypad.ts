import { toast } from 'sonner'
import { allowsDecimal, editNativeNumber, setInputValueAsUser } from '@/app/components/ui/field-edit'

type Field = HTMLInputElement | HTMLTextAreaElement
type Command = { run(): void }
type TextEdit = 'insertText' | 'delete' | 'forwardDelete'

function isInput(field: Field): field is HTMLInputElement {
  return field.tagName === 'INPUT'
}

function activeField(doc: Document): Field | undefined {
  const field = doc.activeElement
  if (!field || field.matches(':disabled') || field.closest('[inert],[hidden],[aria-hidden="true"]')) return
  const view = doc.defaultView
  if (view && (field instanceof view.HTMLTextAreaElement || (field instanceof view.HTMLInputElement &&
    ['text', 'search', 'tel', 'url', 'number', 'password'].includes(field.type)))) return field
}

function selection(field: Field): string {
  const start = field.selectionStart
  if (start !== null) return field.value.slice(start, field.selectionEnd ?? start)
  return field.ownerDocument.getSelection()?.toString() ?? ''
}

function edit(field: Field, command: TextEdit, text = '') {
  const doc = field.ownerDocument
  if (isInput(field) && field.type === 'number') {
    editNativeNumber(field, command, text)
  } else if (typeof doc.execCommand === 'function') {
    if (command === 'insertText') doc.execCommand(command, false, text)
    else doc.execCommand(command)
  } else {
    const value = field.value
    let start = field.selectionStart ?? value.length
    let end = field.selectionEnd ?? start
    if (start === end && command === 'delete') start = Math.max(0, start - 1)
    if (start === end && command === 'forwardDelete') end = Math.min(value.length, end + 1)
    if (field.maxLength >= 0) text = text.slice(0, Math.max(0, field.maxLength - (value.length - (end - start))))
    setInputValueAsUser(field, value.slice(0, start) + text + value.slice(end))
    field.setSelectionRange(start + text.length, start + text.length)
  }
}

type History = { field?: Field; initial?: string; latest?: string; undo: boolean; redo: boolean }
const histories = new WeakMap<Document, History>()
// 密码仅比较长度，撤销记录不另外保留密码内容。
const historyValue = (field: Field) => field.type === 'password' ? String(field.value.length) : field.value

// Chromium 的 undo 栈属于整个 document；离开字段后不能把撤销送到先前的输入框。
function fieldHistory(doc: Document, field: Field) {
  let state = histories.get(doc)
  if (state) return state
  state = { undo: false, redo: false }
  histories.set(doc, state)
  const history = state
  const lastValue = new WeakMap<Field, string>([[field, historyValue(field)]])
  const remember = () => {
    const active = activeField(doc)
    if (active) lastValue.set(active, historyValue(active))
  }
  doc.addEventListener('focusin', remember, true)
  doc.addEventListener('beforeinput', remember, true)
  doc.addEventListener('input', event => {
    const active = activeField(doc)
    if (!active || event.target !== active || !event.isTrusted || !(event as InputEvent).inputType) {
      history.field = undefined
      remember()
      return
    }
    if (active !== history.field) {
      history.field = active
      history.initial = lastValue.get(active)
      history.latest = undefined
    }
    const type = (event as InputEvent).inputType
    const value = historyValue(active)
    if (type !== 'historyUndo' && type !== 'historyRedo') history.latest = value
    // number 中追加小数点时 value 未变，但 Chromium 已记录了这次原生编辑。
    history.undo = type !== 'historyUndo' || (history.initial !== undefined && value !== history.initial)
    history.redo = type === 'historyUndo' || (type === 'historyRedo' && value !== history.latest)
    lastValue.set(active, value)
  }, true)
  return history
}

function canHistory(doc: Document, field: Field, kind: 'undo' | 'redo') {
  const history = fieldHistory(doc, field)
  return history.field === field && history[kind] && doc.queryCommandEnabled?.(kind)
}

async function paste(field: Field, clipboard: Clipboard, current: () => boolean) {
  let cancelled = false
  const cancel = () => { cancelled = true }
  const view = field.ownerDocument.defaultView
  const start = field.selectionStart
  const end = field.selectionEnd
  const selected = selection(field)
  const value = field.value
  field.addEventListener('blur', cancel)
  field.addEventListener('input', cancel)
  field.addEventListener('pointerdown', cancel)
  field.addEventListener('keydown', cancel)
  field.ownerDocument.addEventListener('visibilitychange', cancel)
  view?.addEventListener('blur', cancel)
  try {
    const text = await clipboard.readText()
    if (text && !cancelled && current() && !field.readOnly && field.value === value &&
      field.selectionStart === start && field.selectionEnd === end && selection(field) === selected) {
      edit(field, 'insertText', text)
    }
  } catch {
    if (!cancelled && current()) toast.error('无法读取剪贴板')
  } finally {
    field.removeEventListener('blur', cancel)
    field.removeEventListener('input', cancel)
    field.removeEventListener('pointerdown', cancel)
    field.removeEventListener('keydown', cancel)
    field.ownerDocument.removeEventListener('visibilitychange', cancel)
    view?.removeEventListener('blur', cancel)
  }
}

/** 读取能力时不派发按键；真正执行时再检查焦点、板卡会话和字段状态。 */
export function getPanelFieldCommand(control: string, doc: Document, stillCurrent: () => boolean): Command | undefined {
  const field = activeField(doc)
  if (!field) return
  fieldHistory(doc, field)
  const current = () => activeField(doc) === field && stillCurrent()
  const guarded = (act: () => void, readOnly = false): Command => ({
    run: () => { if (current() && (readOnly || !field.readOnly)) act() },
  })
  const clipboard = doc.defaultView?.navigator.clipboard
  if (control === 'Copy') {
    if (!clipboard?.writeText || field.type === 'password' || !selection(field)) return
    return guarded(() => {
      const text = selection(field)
      if (text && field.type !== 'password') void clipboard.writeText(text).catch(() => {
        if (current()) toast.error('无法写入剪贴板')
      })
    }, true)
  }
  if (field.readOnly) return
  if (control === 'Cut') {
    if (!clipboard?.writeText || field.type === 'password' || !selection(field)) return
    return guarded(() => {
      const text = selection(field)
      // 写入剪贴板后再删，写入失败时保留原值。
      void clipboard.writeText(text).then(() => {
        if (current() && !field.readOnly && selection(field) === text) edit(field, 'delete')
      }, () => {
        if (current()) toast.error('无法写入剪贴板')
      })
    })
  }
  if (control === 'Paste') {
    if (clipboard?.readText) return guarded(() => { void paste(field, clipboard, current) })
    return
  }
  if (control === 'Undo' || control === 'Redo') {
    const kind = control === 'Undo' ? 'undo' : 'redo'
    if (canHistory(doc, field, kind)) return guarded(() => { if (canHistory(doc, field, kind)) doc.execCommand(kind) })
    return
  }
  if (control === 'Enter') return isInput(field) ? guarded(() => field.blur()) : undefined
  const nativeNumber = isInput(field) && field.type === 'number'
  if (nativeNumber && typeof doc.execCommand !== 'function') return
  const caret = field.selectionStart
  if (caret !== null && caret === field.selectionEnd) {
    if (control === 'Backspace' && caret === 0) return
    if (control === 'Delete' && caret === field.value.length) return
    if ((control === 'Decimal' || /^Digit[0-9]$/.test(control)) &&
      field.maxLength >= 0 && field.value.length >= field.maxLength) return
  }
  if (/^Digit[0-9]$/.test(control)) return guarded(() => edit(field, 'insertText', control.slice(-1)))
  if (control === 'Backspace' || control === 'Delete') return guarded(() => edit(field, control === 'Backspace' ? 'delete' : 'forwardDelete'))
  const numeric = isInput(field) && (nativeNumber || ['numeric', 'decimal'].includes(field.inputMode))
  if (control === 'Decimal' && (!numeric || allowsDecimal(field))) return guarded(() => edit(field, 'insertText', '.'))
  if (control === 'Sign' && (!numeric || field.min === '' || Number(field.min) < 0)) {
    return guarded(() => {
      if (nativeNumber) editNativeNumber(field, 'toggleSign')
      else if (field.value.startsWith('-')) {
        field.setSelectionRange(0, 1)
        edit(field, 'delete')
      } else {
        field.setSelectionRange(0, 0)
        edit(field, 'insertText', '-')
      }
    })
  }
}

/** 刚进输入框、原来的数还全选着：第一个键换掉它，正负号和键盘一样是打一个负号 */
export function startPanelField(control: string, doc: Document): void {
  const field = activeField(doc)
  if (field && !field.readOnly) edit(field, 'insertText', control === 'Sign' ? '-' : control.slice(-1))
}

export function editPanelField(control: string, doc: Document = document): boolean {
  if (!/^Digit[0-9]$/.test(control) && !['Enter', 'Decimal', 'Sign', 'Backspace', 'Delete'].includes(control)) return false
  const command = getPanelFieldCommand(control, doc, () => true)
  command?.run()
  return !!command
}
