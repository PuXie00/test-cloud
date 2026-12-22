import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { allowsDecimal } from "@/app/components/ui/field-edit";
import { ClipboardPaste, Copy, Delete, Scissors } from "lucide-react";
import { useDisplayDocument } from "@/app/display/display-document";
import { editNumberPadField, getNumberPadField, runNumberPadClipboard } from "./panel-number-pad-edit";
import { suppressTouchSelectionMenu } from "./panel-touch-selection";
import "./panel-number-pad.css";

const digits = ["7", "8", "9", "4", "5", "6", "1", "2", "3"];
const clipboardKeys = [
  { command: "Cut", name: "剪切", icon: Scissors },
  { command: "Copy", name: "复制", icon: Copy },
  { command: "Paste", name: "粘贴", icon: ClipboardPaste },
] as const;
const keyClass = "flex h-full min-h-10 touch-manipulation items-center justify-center rounded-sm";
const digitClass = "bg-input-background font-mono text-base tabular-nums hover:bg-muted active:bg-muted";
const editClass = "bg-muted text-foreground hover:bg-card active:bg-card";
type NumberPadTarget = { field: HTMLInputElement; decimal: boolean; signed: boolean };

const getActiveField = (doc: Document) => getNumberPadField(doc.activeElement);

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

  const button = (name: string, className: string, content: ReactNode, run: () => void) => (
    <button
      key={name}
      type="button"
      tabIndex={-1}
      aria-label={name}
      title={typeof content === "string" ? undefined : name}
      className={`${keyClass} ${className}`}
      onClick={(event) => {
        event.stopPropagation();
        if (getActiveField(doc) === field) run();
      }}
    >
      {content}
    </button>
  );
  const keyButton = (key: string, className = digitClass, name = key, content: ReactNode = key) =>
    button(name, className, content, () => editNumberPadField(field, key));

  return createPortal(
    <div
      ref={ref}
      className="console-number-pad pointer-events-auto grid grid-cols-4 grid-rows-5 gap-1 rounded-md border-2 border-primary bg-accent p-1.5 text-foreground shadow-[0_4px_24px_rgba(0,0,0,0.4)]"
      role="group"
      aria-label="数字键盘"
      onPointerDown={keepFieldFocused}
      onMouseDown={keepFieldFocused}
    >
      {clipboardKeys.map(({ command, name, icon: Icon }) =>
        button(name, editClass, <Icon aria-hidden className="size-5" />, () => runNumberPadClipboard(field, command)))}
      {keyButton("⌫", editClass, "退格", <Delete aria-hidden className="size-5" />)}
      {digits.map((key, index) => keyButton(key, index % 3 ? digitClass : `col-start-1 ${digitClass}`))}
      {keyButton("0", `col-start-1 ${decimal ? "col-span-2" : "col-span-3"} ${digitClass}`)}
      {decimal && keyButton(".")}
      {signed && keyButton("±", `col-start-4 row-start-2 ${digitClass}`, "切换正负号")}
      {keyButton("确认", `col-start-4 row-end-6 bg-primary font-sans text-base font-semibold text-primary-foreground hover:bg-primary/90 active:bg-primary/90 ${signed ? "row-start-3" : "row-start-2"}`)}
    </div>,
    field.closest('dialog,[role="dialog"],[role="alertdialog"]') ?? doc.body,
  );
}

export function PanelNumberPad() {
  const doc = useDisplayDocument();
  const [target, setTarget] = useState<NumberPadTarget | null>(null);

  useEffect(() => {
    let tracked: Element | null = null;
    const observer = new MutationObserver(refresh);
    function refresh() {
      const field = getActiveField(doc);
      if (!field || field !== tracked) { setTarget(null); return; }
      const signed = field.min === "" || Number(field.min) < 0;
      const decimal = allowsDecimal(field);
      setTarget(previous => previous?.field === field && previous.signed === signed && previous.decimal === decimal
        ? previous : { field, signed, decimal });
    }
    const close = () => {
      observer.disconnect();
      tracked = null;
      setTarget(null);
    };
    // 输入框可能在只读或被弹层遮住时先拿到焦点。恢复可编辑后焦点没有变化，再点也不触发 focusin，
    // 所以跟踪它和祖先的状态，恢复后随即弹出。
    const track = () => {
      close();
      tracked = doc.activeElement?.matches("input") ? doc.activeElement : null;
      for (let el = tracked; el; el = el.parentElement) {
        observer.observe(el, {
          attributes: true,
          attributeFilter: ["min", "step", "data-numeric-precision", "inputmode", "type",
            "disabled", "readonly", "hidden", "inert", "aria-hidden"],
        });
      }
      refresh();
    };
    if (doc.hasFocus()) track();
    doc.addEventListener("focusin", track);
    doc.addEventListener("focusout", close);
    doc.defaultView?.addEventListener("focus", track);
    doc.defaultView?.addEventListener("blur", close);
    return () => {
      observer.disconnect();
      doc.removeEventListener("focusin", track);
      doc.removeEventListener("focusout", close);
      doc.defaultView?.removeEventListener("focus", track);
      doc.defaultView?.removeEventListener("blur", close);
    };
  }, [doc]);

  useEffect(() => suppressTouchSelectionMenu(doc), [doc]);

  return target && <NumberPad {...target} />;
}
