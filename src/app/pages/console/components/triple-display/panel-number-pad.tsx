import { useEffect, useState } from "react";
import { useDisplayDocument } from "@/app/display/display-document";

const keys = ["7", "8", "9", "⌫", "4", "5", "6", "−", "1", "2", "3", ".", "0", "确认"];

/** 编辑数值时保持原输入框的焦点，让表单沿用自己的校验、撤销和失焦提交。 */
export const PanelNumberPad = () => {
  const doc = useDisplayDocument();
  const [field, setField] = useState<HTMLInputElement | null>(null);
  useEffect(() => {
    const update = () => {
      const input = doc.activeElement;
      setField(input?.matches("input[inputmode=decimal],input[inputmode=numeric],input[type=number]")
        && !input.matches(":disabled,[readonly]") ? input as HTMLInputElement : null);
    };
    const onBlur = () => queueMicrotask(update);
    doc.addEventListener("focusin", update);
    doc.addEventListener("focusout", onBlur);
    return () => {
      doc.removeEventListener("focusin", update);
      doc.removeEventListener("focusout", onBlur);
    };
  }, [doc]);
  if (!field) return null;
  const enter = (key: string) => {
    if (!field.isConnected || doc.activeElement !== field || !doc.defaultView) return;
    if (key === "确认") { field.blur(); return; }
    const value = field.value;
    let from = field.selectionStart ?? value.length;
    const to = field.selectionEnd ?? value.length;
    let insertion = key;
    if (key === "⌫") {
      if (from === to) from = Math.max(0, from - 1);
      insertion = "";
    }
    const next = key === "−" ? (value.startsWith("-") ? value.slice(1) : "-" + value)
      : value.slice(0, from) + insertion + value.slice(to);
    if (!/^-?\d*\.?\d*$/.test(next)) return;
    const nativeValue = Object.getOwnPropertyDescriptor(doc.defaultView.HTMLInputElement.prototype, "value");
    nativeValue?.set?.call(field, next);
    const cursor = key === "−" ? next.length : from + insertion.length;
    if (field.type !== "number") field.setSelectionRange(cursor, cursor);
    field.dispatchEvent(new doc.defaultView.Event("input", { bubbles: true }));
  };
  return (
    <div className="grid shrink-0 grid-cols-4 gap-1 bg-muted p-1" role="group" aria-label="数字键盘">
      {keys.map((key) => <button key={key} type="button"
        className={`h-10 rounded-sm bg-input-background font-mono hover:bg-accent ${key === "确认" ? "col-span-3 text-primary" : ""}`}
        onPointerDown={(event) => event.preventDefault()}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => enter(key)}>{key}</button>)}
    </div>
  );
};
