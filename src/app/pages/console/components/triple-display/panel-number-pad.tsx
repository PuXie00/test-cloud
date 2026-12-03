import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { Delete } from "lucide-react";
import { useDisplayDocument } from "@/app/display/display-document";
import { editNumberPadField } from "./panel-number-pad-edit";
import "./panel-number-pad.css";

const digits = ["7", "8", "9", "4", "5", "6", "1", "2", "3"];
const numericField = 'input[type="number"],input[inputmode="numeric"],input[inputmode="decimal"]';
const unavailable = ':disabled,[readonly],[hidden],[inert],[aria-hidden="true"]';
type NumberPadTarget = { field: HTMLInputElement; decimal: boolean; signed: boolean };

function getActiveField(doc: Document) {
  const input = doc.activeElement;
  return input?.matches(numericField) && !input.closest(unavailable) ? input as HTMLInputElement : null;
}

function allowsDecimal(field: HTMLInputElement) {
  if (field.dataset.numericPrecision !== undefined) return Number(field.dataset.numericPrecision) > 0;
  if (field.type === "number") {
    return field.step === "any" || [field.step, field.min].some(value => !Number.isInteger(Number(value)));
  }
  return field.inputMode === "decimal";
}

function keepFieldFocused(event: PointerEvent | MouseEvent) {
  event.preventDefault();
  event.stopPropagation();
}

function NumberPad({ field, signed, decimal }: NumberPadTarget) {
  const ref = useRef<HTMLDivElement>(null);
  const doc = field.ownerDocument;

  useLayoutEffect(() => {
    // Anchor the complete control (including its label/unit) when one is available.
    const anchor = field.closest('label,[data-history-interaction="numeric"]') ?? field;
    anchor.setAttribute("data-number-pad-anchor", "");
    const pad = ref.current!;
    if (typeof pad.showPopover === "function") {
      pad.popover = "manual";
      pad.showPopover();
    }
    return () => {
      anchor.removeAttribute("data-number-pad-anchor");
    };
  }, [field]);

  const keyButton = (key: string, className = "", name = key) => (
    <button
      key={key}
      type="button"
      tabIndex={-1}
      aria-label={name}
      className={`flex h-full min-h-10 touch-manipulation items-center justify-center rounded-sm bg-input-background font-mono text-base tabular-nums hover:bg-accent active:bg-accent ${className}`}
      onClick={(event) => {
        event.stopPropagation();
        if (getActiveField(doc) === field) editNumberPadField(field, key);
      }}
    >
      {key === "⌫" ? <Delete aria-hidden className="size-5" /> : key}
    </button>
  );

  return createPortal(
    <div
      ref={ref}
      className="console-number-pad pointer-events-auto grid grid-cols-4 grid-rows-4 gap-1 rounded-md bg-card p-1.5 text-foreground shadow-lg"
      role="group"
      aria-label="数字键盘"
      onPointerDown={keepFieldFocused}
      onMouseDown={keepFieldFocused}
    >
      {digits.map(key => keyButton(key))}
      {keyButton("0", decimal ? "col-span-2" : "col-span-3")}
      {decimal && keyButton(".")}
      {keyButton("⌫", "col-start-4 row-start-1", "退格")}
      {signed && keyButton("±", "col-start-4 row-start-2", "切换正负号")}
      {keyButton("确认", `col-start-4 row-end-5 font-sans font-semibold text-primary ${signed ? "row-start-3" : "row-start-2"}`)}
    </div>,
    field.closest('dialog,[role="dialog"],[role="alertdialog"]') ?? doc.body,
  );
}

export function PanelNumberPad() {
  const doc = useDisplayDocument();
  const [target, setTarget] = useState<NumberPadTarget | null>(null);

  useEffect(() => {
    const observer = new MutationObserver(sync);
    const close = () => {
      observer.disconnect();
      setTarget(null);
    };
    function sync() {
      const field = getActiveField(doc);
      if (!field) { close(); return; }
      observer.disconnect();
      observer.observe(field, {
        attributes: true,
        attributeFilter: ["min", "step", "data-numeric-precision", "inputmode", "type", "disabled", "readonly"],
      });
      setTarget({ field, signed: field.min === "" || Number(field.min) < 0, decimal: allowsDecimal(field) });
    }
    if (doc.hasFocus()) sync();
    doc.addEventListener("focusin", sync);
    doc.addEventListener("focusout", close);
    doc.defaultView?.addEventListener("focus", sync);
    doc.defaultView?.addEventListener("blur", close);
    return () => {
      observer.disconnect();
      doc.removeEventListener("focusin", sync);
      doc.removeEventListener("focusout", close);
      doc.defaultView?.removeEventListener("focus", sync);
      doc.defaultView?.removeEventListener("blur", close);
    };
  }, [doc]);

  return target && <NumberPad {...target} />;
}
