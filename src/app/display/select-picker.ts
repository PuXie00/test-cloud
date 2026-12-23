/**
 * 下拉列表画在页面里（见 host-shell.css），展开时的按键和滚动会冒到页面上。在窗口入口拦下：
 * Esc 只收起列表，空格、Delete 不触发快捷键，弹窗的滚动锁不挡列表滚动。
 * keyup 照常放行，按住点动时靠它停下。按键板的 Esc 由脚本派发，也放行给弹窗。
 */
export function isolateSelectPicker(view: Window) {
  const isolate = (event: Event) => {
    if (!event.isTrusted) return;
    const select = (event.target as Element | null)?.closest?.("select");
    if (select?.matches(":open")) event.stopImmediatePropagation();
  };
  const options = { capture: true, passive: true };
  const names = ["keydown", "wheel", "touchmove"];
  for (const name of names) view.addEventListener(name, isolate, options);
  return () => {
    for (const name of names) view.removeEventListener(name, isolate, options);
  };
}
