import { editNativeNumber, setInputValueAsUser } from "@/app/components/ui/field-edit";
import { getPanelFieldCommand } from "@/app/panel/panel-keypad";

const numericField = 'input[type="number"],input[inputmode="numeric"],input[inputmode="decimal"]';
const unavailable = ':disabled,[readonly],[hidden],[inert],[aria-hidden="true"]';

/** 数字键盘服务的输入框：数字类型，且当前可编辑 */
export function getNumberPadField(element: Element | null): HTMLInputElement | null {
  return element?.matches(numericField) && !element.closest(unavailable) ? element as HTMLInputElement : null;
}

const toggleSign = (value: string) => value.startsWith("-") ? value.slice(1) : "-" + value;

export function editNumberPadField(field: HTMLInputElement, key: string): void {
  if (field.ownerDocument.activeElement !== field || field.readOnly || field.matches(":disabled")) return;
  if (key === "确认") {
    field.blur();
    return;
  }
  const changeSign = key === "±" || key === "−";
  if (!changeSign && key !== "⌫" && !/^[0-9.]$/.test(key)) return;
  if (field.type === "number") {
    editNativeNumber(field, changeSign ? "toggleSign" : key === "⌫" ? "delete" : "insertText", key);
    return;
  }

  const value = field.value;
  let start = field.selectionStart ?? value.length;
  const end = field.selectionEnd ?? start;
  const insertion = key === "⌫" ? "" : key;
  if (key === "⌫" && start === end) start = Math.max(0, start - 1);
  const next = changeSign ? toggleSign(value) : value.slice(0, start) + insertion + value.slice(end);
  if (!/^-?\d*\.?\d*$/.test(next) || (field.maxLength >= 0 && next.length > field.maxLength)) return;
  setInputValueAsUser(field, next);
  if (field.selectionStart !== null) {
    const caret = changeSign ? next.length : start + insertion.length;
    field.setSelectionRange(caret, caret);
  }
}

/** 与实体键盘的复制、粘贴共用同一套读写。只有光标、没有选区时，复制和剪切针对整个数值。 */
export function runNumberPadClipboard(field: HTMLInputElement, command: "Cut" | "Copy" | "Paste"): void {
  const doc = field.ownerDocument;
  if (command !== "Paste" && !doc.getSelection()?.toString()) field.select();
  getPanelFieldCommand(command, doc, () => getNumberPadField(doc.activeElement) === field)?.run();
}
