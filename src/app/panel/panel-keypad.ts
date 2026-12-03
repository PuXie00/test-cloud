import { setInputValueAsUser } from '@/app/components/ui/field-edit'

/** 将数字区输入送入正在编辑的字段，沿用现有的 React onChange 和失焦提交。 */
export function editPanelField(control: string, doc: Document = document): boolean {
  const field = doc.activeElement
  if (!doc.defaultView || !(field instanceof doc.defaultView.HTMLInputElement) || field.readOnly ||
    field.matches(':disabled') || field.closest('[inert], [hidden], [aria-hidden="true"]')) return false
  if (!['text','search','tel','number','password'].includes(field.type)) return false
  if (control === 'Enter') {
    field.blur()
    return true
  }
  const value = field.value
  let start = field.selectionStart ?? value.length
  let end = field.selectionEnd ?? start
  let chars = ''
  if (/^Digit[0-9]$/.test(control)) chars = control.slice(-1)
  else if (control === 'Decimal') chars = '.'
  else if (control === 'Backspace') {
    if (start === end) start = Math.max(0, start - 1)
  } else if (control === 'Delete') {
    if (start === end) end = Math.min(value.length, end + 1)
  } else if (control === 'Sign') {
    start = 0
    end = value.startsWith('-') ? 1 : 0
    chars = end ? '' : '-'
  } else return false
  const next = value.slice(0, start) + chars + value.slice(end)
  if (field.maxLength >= 0 && next.length > field.maxLength) return true
  setInputValueAsUser(field, next)
  if (field.selectionStart !== null) field.setSelectionRange(start + chars.length, start + chars.length)
  return true
}
