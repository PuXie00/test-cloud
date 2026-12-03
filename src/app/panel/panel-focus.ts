import { useMemo } from 'react'
import { useConsoleDisplays } from '@/app/display/console-displays'

const modalSelector = ['dialog', 'alertdialog', 'menu']
  .map(role => `[role="${role}"]:not([hidden]):not([data-state="closed"])`).join(',')
const editingSelector = 'input:not([type="range"]), textarea, select, [contenteditable="true"]'

/** Only the main window and its own display portals may receive physical controls. */
export function usePanelWindows(): readonly Window[] {
  const { views, isTriple } = useConsoleDisplays()
  return useMemo(() => isTriple && views
    ? [views.workspace.view, views.panel.view, window]
    : [window], [isTriple, views])
}

export function readPanelFocus(windows: readonly Window[]) {
  const documents = windows.filter(view => !view.closed).map(view => view.document)
  const document = documents.find(doc => !doc.hidden && doc.hasFocus()) ?? null
  const activeElement = document?.activeElement ?? null
  // A dialog on an unfocused display still owns the console. Keypad input is
  // allowed inside the active dialog, never in a field behind it.
  const modals = documents.flatMap(doc => Array.from(doc.querySelectorAll(modalSelector)))
    .filter(modal => !modal.closest('[hidden], [aria-hidden="true"], [inert]'))
  return {
    document,
    activeElement,
    hasModal: modals.length > 0,
    editing: !!activeElement?.closest(editingSelector),
    canEditField: !!activeElement && !activeElement.closest('[hidden], [aria-hidden="true"], [inert]') &&
      modals.every(modal => modal.contains(activeElement)),
  }
}

export function subscribePanelFocus(windows: readonly Window[], listener: () => void) {
  const subscriptions = windows.filter(view => !view.closed).map(view => {
    const doc = view.document
    view.addEventListener('focus', listener)
    view.addEventListener('blur', listener)
    doc.addEventListener('focusin', listener)
    doc.addEventListener('visibilitychange', listener)
    return () => {
      view.removeEventListener('focus', listener)
      view.removeEventListener('blur', listener)
      doc.removeEventListener('focusin', listener)
      doc.removeEventListener('visibilitychange', listener)
    }
  })
  return () => subscriptions.forEach(remove => remove())
}
