// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { editPanelField, getPanelFieldCommand } from '../src/app/panel/panel-keypad'

afterEach(() => {
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function fixture() {
  const frame = document.body.appendChild(document.createElement('iframe'))
  const doc = frame.contentDocument!
  const field = doc.body.appendChild(doc.createElement('input'))
  const writeText = vi.fn().mockResolvedValue(undefined)
  const readText = vi.fn().mockResolvedValue('42')
  Object.defineProperty(doc.defaultView!.navigator, 'clipboard', { value: { writeText, readText } })
  field.focus()
  return { field, doc, readText, writeText, get: (key: string, current = () => true) => getPanelFieldCommand(key, doc, current) }
}

it('edits only the focused text field, preserves selections and emits a real input change', () => {
  const field = document.createElement('input')
  field.value = '123'
  document.body.append(field)
  field.focus()
  field.setSelectionRange(1,2)
  const input = vi.fn()
  field.addEventListener('input', input)
  expect(editPanelField('Digit5')).toBe(true)
  expect(field.value).toBe('153')
  editPanelField('Backspace')
  expect(field.value).toBe('13')
  expect(input).toHaveBeenCalledTimes(2)
  field.readOnly = true
  expect(editPanelField('Delete')).toBe(false)
  expect(field.value).toBe('13')
  field.remove()
})

it('never activates an execution button with the numeric Enter key', () => {
  const button = document.createElement('button')
  button.textContent = '执行'
  const hit = vi.fn()
  button.onclick = hit
  document.body.append(button)
  button.focus()
  expect(editPanelField('Enter')).toBe(false)
  expect(hit).not.toHaveBeenCalled()
  button.remove()
})

it('edits with the field owner window and refuses an inert auxiliary panel', () => {
  const frame = document.body.appendChild(document.createElement('iframe'))
  const doc = frame.contentDocument!
  const input = doc.body.appendChild(doc.createElement('input'))
  const changes = vi.fn()
  input.addEventListener('input', changes)
  input.focus()
  expect(editPanelField('Digit8', doc)).toBe(true)
  expect(input.value).toBe('8')
  expect(changes.mock.calls[0][0]).toBeInstanceOf(doc.defaultView!.Event)
  input.parentElement!.setAttribute('inert', '')
  expect(editPanelField('Digit9', doc)).toBe(false)
  expect(input.value).toBe('8')
  frame.remove()
})

it('copies just the selection, including read-only text, and never exposes passwords', () => {
  const { field, get, writeText } = fixture()
  field.value = 'abcde'
  field.readOnly = true
  field.setSelectionRange(1, 3)
  get('Copy')!.run()
  expect(writeText).toHaveBeenCalledWith('bc')
  expect(get('Paste')).toBeUndefined()
  const earlierCopy = get('Copy')!
  field.type = 'password'
  earlierCopy.run()
  expect(get('Copy')).toBeUndefined()
  expect(writeText).toHaveBeenCalledTimes(1)
  field.type = 'text'
  field.setSelectionRange(1, 1)
  expect(get('Copy')).toBeUndefined()
})

it('pastes into the current selection and reports a denied clipboard read', async () => {
  const { field, get, readText } = fixture()
  const report = vi.spyOn(toast, 'error').mockImplementation(() => 0)
  field.value = 'The cue'
  field.setSelectionRange(4, 7)
  const input = vi.fn()
  field.addEventListener('input', input)
  get('Paste')!.run()
  await vi.waitFor(() => expect(field.value).toBe('The 42'))
  expect(input).toHaveBeenCalledTimes(1)
  readText.mockRejectedValueOnce(new Error('denied'))
  get('Paste')!.run()
  await vi.waitFor(() => expect(report).toHaveBeenCalledWith('无法读取剪贴板'))
  expect(input).toHaveBeenCalledTimes(1)
})

it.each(['session', 'focus', 'selection', 'readonly', 'hidden'])('discards pending clipboard text after a change in %s', async change => {
  const { field, get, readText } = fixture()
  let finish!: (text: string) => void
  let current = true
  const pending = new Promise<string>(resolve => { finish = resolve })
  readText.mockReturnValueOnce(pending)
  field.value = '13'
  field.setSelectionRange(0, 1)
  get('Paste', () => current)!.run()
  if (change === 'session') current = false
  if (change === 'focus') { field.blur(); field.focus(); field.setSelectionRange(0, 1) }
  if (change === 'selection') field.setSelectionRange(0, 2)
  if (change === 'readonly') field.readOnly = true
  if (change === 'hidden') field.hidden = true
  finish('99')
  await pending
  expect(field.value).toBe('13')
})

it('uses Chromium native editing for number drafts, signs and forward deletion', () => {
  const { field, doc, get } = fixture()
  doc.execCommand = vi.fn()
  field.type = 'number'
  field.min = '0'
  expect(get('Sign')).toBeUndefined()
  expect(get('Decimal')).toBeUndefined()
  field.step = '0.1'
  field.min = '-100'
  get('Decimal')!.run()
  expect(doc.execCommand).toHaveBeenLastCalledWith('insertText', false, '.')
  vi.spyOn(doc.getSelection()!, 'toString').mockReturnValue('1.')
  get('Sign')!.run()
  expect(doc.execCommand).toHaveBeenLastCalledWith('insertText', false, '-1.')
  get('Delete')!.run()
  expect(doc.execCommand).toHaveBeenLastCalledWith('forwardDelete')
  get('Backspace')!.run()
  expect(doc.execCommand).toHaveBeenLastCalledWith('delete')
})

it('does not send a document-wide Undo to a field with no native edits', () => {
  const { doc, field, get } = fixture()
  doc.queryCommandEnabled = vi.fn(() => true)
  doc.execCommand = vi.fn()
  field.dispatchEvent(new doc.defaultView!.InputEvent('input', { bubbles: true, inputType: 'insertText' }))
  expect(get('Undo')).toBeUndefined()
  expect(get('Redo')).toBeUndefined()
  expect(doc.execCommand).not.toHaveBeenCalled()
})

it('offers deletion and insertion only where the text selection permits them', () => {
  const { field, get } = fixture()
  field.maxLength = 2
  field.value = '12'
  field.setSelectionRange(0, 0)
  expect(get('Backspace')).toBeUndefined()
  expect(get('Delete')).toBeDefined()
  expect(get('Digit8')).toBeUndefined()
  field.setSelectionRange(2, 2)
  expect(get('Backspace')).toBeDefined()
  expect(get('Delete')).toBeUndefined()
  field.setSelectionRange(0, 2)
  get('Digit8')!.run()
  expect(field.value).toBe('8')
})
