import { useLayoutEffect, useRef, type RefObject } from "react";

/** Type：没在输入框里时直接按数字，先进这个编辑器约定的输入框 */
type EditorControl = "Copy" | "Paste" | "Delete" | "Focus" | "Escape" | "Type";
type EditorCommand = { run: () => void; state?: "active" | "pending" | "warning" };
type Binding = { scope: HTMLElement; control: EditorControl; focusOnly: boolean; command: EditorCommand };
const bindings = new Set<Binding>();
const listeners = new Set<() => void>();

function notifyChange() {
  listeners.forEach((notify) => notify());
}

export function subscribePanelEditorCommands(notify: () => void) {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

/** Use the business callback committed by the current editor, including its current selection. */
export function usePanelEditorCommand(
  scopeRef: RefObject<HTMLElement | null>, control: EditorControl,
  enabled: boolean, run: () => void, focusOnly = false,
) {
  const latest = useRef(run);
  useLayoutEffect(() => { latest.current = run; });
  useLayoutEffect(() => {
    const scope = scopeRef.current;
    if (!enabled || !scope) return;
    const binding = { scope, control, focusOnly, command: { run: () => latest.current() } };
    bindings.add(binding);
    notifyChange();
    return () => {
      bindings.delete(binding);
      notifyChange();
    };
  }, [scopeRef, control, enabled, focusOnly]);
}

export function resolvePanelEditorCommand(control: string, doc: Document, windows: readonly Window[] = []): EditorCommand | undefined {
  const active = doc.activeElement;
  // The program panel owns key events independently from the timeline on the same display.
  const editScope = control !== "Focus" && active?.closest("[data-panel-edit-scope]");
  const candidates = [...bindings].filter(({ scope, control: key, focusOnly }) =>
    key === control && scope.isConnected &&
    (scope.ownerDocument === doc || (control === "Focus" && windows.some(view =>
      !view.closed && !view.document.hidden && view.document === scope.ownerDocument))) &&
    !scope.closest('[hidden], [inert], [aria-hidden="true"], [role="tabpanel"][data-state="inactive"]') &&
    (scope.checkVisibility?.({ visibilityProperty: true }) ?? true) &&
    (!focusOnly || scope.contains(active)) && (!editScope || editScope.contains(scope)),
  );
  const local = candidates.filter(({ scope }) => scope.ownerDocument === doc);
  const focused = local.filter(({ scope }) => scope.contains(active));
  const applicable = focused.length > 0 ? focused : local.length > 0 ? local : candidates;
  return applicable.length === 1 ? applicable[0]?.command : undefined;
}
