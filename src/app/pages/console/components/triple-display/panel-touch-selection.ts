import { getNumberPadField } from "./panel-number-pad-edit";

/** 原位重设选区或光标：脚本设置的选区不带触摸手柄。type=number 读写不了位置，只能借助 Selection。 */
function dropTouchHandles(field: HTMLInputElement) {
  if (field.selectionStart !== null) {
    field.setSelectionRange(field.selectionStart, field.selectionEnd);
    return;
  }
  const selection = field.ownerDocument.getSelection();
  if (!selection?.modify) return;
  if (selection.toString()) {
    field.select();
    return;
  }
  // 向一侧扩选一位再收回，光标停在原处；已在末尾时换另一侧。
  for (const [extend, back] of [["forward", "backward"], ["backward", "forward"]]) {
    selection.modify("extend", extend, "character");
    if (!selection.toString()) continue;
    selection.modify("move", back, "character");
    return;
  }
}

/**
 * Chromium 在触摸点中已选文字时弹出自带的「剪切 复制 粘贴」浮条，会盖住字段名和数字键；
 * 点选区或光标的手柄也会唤出它。数字键盘上已有这些操作，所以键盘服务的输入框不显示手柄和浮条。
 */
export function suppressTouchSelectionMenu(doc: Document): () => void {
  let touch = false;
  let focusedBefore: Element | null = null;
  const hasRange = () => !!doc.getSelection()?.toString();

  const pointerDown = (event: PointerEvent) => {
    touch = event.pointerType === "touch";
    focusedBefore = doc.activeElement;
  };
  const mouseDown = (event: MouseEvent) => {
    const field = touch ? getNumberPadField(event.target as Element) : null;
    if (!field) return;
    if (focusedBefore === field) {
      // 再点一次是要定位光标。先收起选区，浏览器才不会把这次点按当成点中选区。
      if (hasRange()) doc.getSelection()?.modify?.("move", "forward", "character");
      return;
    }
    // 这次点按让它获得焦点并全选。拦下默认动作，全选得以保留，也不会带出手柄。
    if (doc.activeElement !== field) field.focus({ preventScroll: true });
    if (hasRange()) event.preventDefault();
  };
  const contextMenu = (event: MouseEvent) => {
    const field = touch ? getNumberPadField(event.target as Element) : null;
    if (!field) return;
    event.preventDefault();
    dropTouchHandles(field);
  };
  const click = (event: MouseEvent) => {
    const field = touch ? getNumberPadField(event.target as Element) : null;
    if (field && field === doc.activeElement) dropTouchHandles(field);
  };

  doc.addEventListener("pointerdown", pointerDown, true);
  doc.addEventListener("mousedown", mouseDown, true);
  doc.addEventListener("contextmenu", contextMenu, true);
  doc.addEventListener("click", click, true);
  return () => {
    doc.removeEventListener("pointerdown", pointerDown, true);
    doc.removeEventListener("mousedown", mouseDown, true);
    doc.removeEventListener("contextmenu", contextMenu, true);
    doc.removeEventListener("click", click, true);
  };
}
