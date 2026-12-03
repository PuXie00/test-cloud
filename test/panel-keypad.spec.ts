// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { editPanelField } from '../src/app/panel/panel-keypad'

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
