const modalSelector = [
  '[data-slot="dialog-overlay"][data-state="open"]',
  '[data-slot="alert-dialog-overlay"][data-state="open"]',
  '[role="dialog"][aria-modal="true"]',
].join(",");

/** A modal in one native window must also guard controls in the other two. */
export function guardDisplayModals(windows: Window[]) {
  const removers = windows.map((view) => {
    const guard = (event: Event) => {
      const target = event.target as Element | null;
      if (target?.closest?.("[data-console-all-stop]") || view.document.querySelector(modalSelector)) return;
      const owner = windows.find((other) => other !== view && !other.closed && other.document.querySelector(modalSelector));
      if (!owner) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      owner.focus();
    };
    const events = ["pointerdown", "click", "keydown", "contextmenu"];
    for (const name of events) view.addEventListener(name, guard, true);
    return () => {
      for (const name of events) view.removeEventListener(name, guard, true);
    };
  });
  return () => removers.forEach((remove) => remove());
}
