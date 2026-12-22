import type { KeyboardAnchor, SystemKeyboardMode } from "@shared/system-keyboard";

type Field = HTMLInputElement | HTMLTextAreaElement;
const unavailable = '[hidden],[inert],[aria-hidden="true"]';
const textTypes = ["text", "search", "email", "url", "tel", "password", "textarea"];

function visible(element: Element) {
  return !element.closest(unavailable) && (element.checkVisibility?.({ visibilityProperty: true }) ?? true);
}

function keyboardMode(field: Field): SystemKeyboardMode {
  if (!textTypes.includes(field.type) || !visible(field) ||
    field.matches(':disabled,[readonly],[aria-disabled="true"],[aria-readonly="true"],[data-numeric-precision]') ||
    ["decimal", "numeric", "none"].includes(field.inputMode)) return "hidden";
  // 登录页的「显示密码」会把 type 切换为 text。
  return field.type === "password" || /\b(current|new)-password\b/i.test(field.autocomplete) ? "password" : "text";
}

function keyboardAnchor(field: Field): KeyboardAnchor {
  const doc = field.ownerDocument;
  const height = Math.max(doc.defaultView!.innerHeight, 1);
  const ratio = (y: number) => Math.min(1, Math.max(0, y / height));
  const rect = field.getBoundingClientRect();
  const anchor: KeyboardAnchor = { top: ratio(rect.top), bottom: ratio(rect.bottom) };
  const dialog = field.closest('dialog,[role="dialog"],[role="alertdialog"]');
  const findStop = (root: ParentNode) => Array.from(root.querySelectorAll("[data-console-all-stop]")).find(visible);
  const stop = (dialog && findStop(dialog)) || findStop(doc);
  if (stop) {
    const bounds = stop.getBoundingClientRect();
    anchor.stopTop = ratio(bounds.top);
    anchor.stopBottom = ratio(bounds.bottom);
  }
  return anchor;
}

/** 三个窗口共享一套系统键盘。只向主窗口发送输入类别和位置，不读取输入值。 */
export function watchPanelSystemKeyboard(windows: Window[]) {
  const setKeyboard = window.toolAPI?.setSystemKeyboard;
  if (!setKeyboard) return;
  let field: Field | null = null;
  let mode: SystemKeyboardMode = "hidden";
  const observer = new MutationObserver(() => {
    if (field && field.ownerDocument.activeElement !== field) track(null);
    else refresh();
  });

  function refresh(force = false) {
    const next = field ? keyboardMode(field) : "hidden";
    if (next === mode && (!force || next === "hidden")) return;
    mode = next;
    if (field && mode !== "hidden") setKeyboard!(mode, keyboardAnchor(field));
    else setKeyboard!("hidden");
  }

  function track(next: Element | null) {
    observer.disconnect();
    field = next?.matches("input, textarea") ? next as Field : null;
    // 仅跟踪输入框及其祖先。移除正在编辑的字段时，浏览器不一定会派发失焦事件。
    for (let el: Element | null = field; el; el = el.parentElement) {
      observer.observe(el, {
        childList: true,
        attributeFilter: ["type", "autocomplete", "inputmode", "data-numeric-precision", "disabled", "readonly",
          "aria-disabled", "aria-readonly", "hidden", "inert", "aria-hidden", "class", "style"],
      });
    }
    refresh(true);
  }

  const removers = windows.filter(view => !view.closed).map(view => {
    const doc = view.document;
    const focus = () => {
      if (!doc.hidden && doc.hasFocus()) track(doc.activeElement);
    };
    const blur = () => {
      if (field?.ownerDocument === doc) track(null);
    };
    const visibility = () => doc.hidden ? blur() : focus();
    const click = (event: MouseEvent) => {
      // 用户手动收起系统键盘后，再点已聚焦的输入框不会再次触发 focusin。
      if (event.target === doc.activeElement) focus();
    };
    focus();
    doc.addEventListener("focusin", focus, true);
    doc.addEventListener("focusout", blur, true);
    doc.addEventListener("click", click, true);
    doc.addEventListener("visibilitychange", visibility);
    view.addEventListener("focus", focus);
    view.addEventListener("blur", blur);
    return () => {
      doc.removeEventListener("focusin", focus, true);
      doc.removeEventListener("focusout", blur, true);
      doc.removeEventListener("click", click, true);
      doc.removeEventListener("visibilitychange", visibility);
      view.removeEventListener("focus", focus);
      view.removeEventListener("blur", blur);
    };
  });
  return () => {
    removers.forEach(remove => remove());
    track(null);
  };
}
