import { useMemo } from 'react'
import { useConsoleDisplays } from '@/app/display/console-displays'

// The action library is a permanent listbox. Only popup lists take over the console.
export const panelOverlaySelector = '[role="dialog"],[role="alertdialog"],[role="menu"],[data-slot="select-content"]'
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
  const modals = documents.flatMap(doc => Array.from(doc.querySelectorAll(panelOverlaySelector)))
    .filter(modal => !modal.closest('[hidden], [aria-hidden="true"], [inert], [data-state="closed"]'))
  const localModal = modals.filter(modal => modal.ownerDocument === document).at(-1)
  const ownsEscape = modals.every(modal => modal.ownerDocument === document) &&
    !localModal?.hasAttribute('data-panel-escape-disabled')
  return {
    document,
    activeElement,
    hasModal: modals.length > 0,
    pendingCommands: modals.map(modal => modal.getAttribute('data-panel-pending-command')).filter(Boolean),
    onlySettingsOpen: modals.length > 0 && modals.every(modal => modal.hasAttribute('data-system-settings')),
    escapeTarget: ownsEscape
      ? localModal && !localModal.contains(activeElement) ? localModal : activeElement
      : null,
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
    doc.addEventListener('focusout', listener)
    doc.addEventListener('visibilitychange', listener)
    return () => {
      view.removeEventListener('focus', listener)
      view.removeEventListener('blur', listener)
      doc.removeEventListener('focusin', listener)
      doc.removeEventListener('focusout', listener)
      doc.removeEventListener('visibilitychange', listener)
    }
  })
  return () => subscriptions.forEach(remove => remove())
}

/** Moving focus between console displays should preserve a held physical Select key. */
export function trackPanelSelectFocus(windows: readonly Window[], setFocused: (focused: boolean) => void) {
  const hasFocus = () => windows.some(view => !view.closed && !view.document.hidden && view.document.hasFocus())
  let pending: ReturnType<typeof setTimeout> | undefined
  const refresh = () => {
    clearTimeout(pending)
    if (hasFocus()) setFocused(true)
    else pending = setTimeout(() => setFocused(hasFocus()), 0)
  }
  setFocused(hasFocus())
  const unsubscribe = subscribePanelFocus(windows, refresh)
  return () => {
    unsubscribe()
    clearTimeout(pending)
    setFocused(false)
  }
}
