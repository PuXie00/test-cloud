import { setInputValueAsUser } from "@/app/components/ui/field-edit";

const toggleSign = (value: string) => value.startsWith("-") ? value.slice(1) : "-" + value;

/** Chromium 的原生 number 编辑器持有实际选区和尚未完成的草稿（如 "1."、"-"），其 value 无法还原这些内容。 */
const editNativeNumber = (field: HTMLInputElement, key: string, changeSign: boolean) => {
  const doc = field.ownerDocument;
  let insertion = key;
  if (changeSign) {
    field.select();
    insertion = toggleSign(doc.getSelection()?.toString() || field.value);
  }
  if (key === "⌫" || insertion === "") {
    doc.execCommand("delete");
  } else {
    doc.execCommand("insertText", false, insertion);
  }
};

export function editNumberPadField(field: HTMLInputElement, key: string): void {
  if (field.ownerDocument.activeElement !== field || field.readOnly || field.matches(":disabled")) return;
  if (key === "确认") {
    field.blur();
    return;
  }
  const changeSign = key === "±" || key === "−";
  if (!changeSign && key !== "⌫" && !/^[0-9.]$/.test(key)) return;
  if (field.type === "number") {
    editNativeNumber(field, key, changeSign);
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
