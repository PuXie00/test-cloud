import { useReadOnlyScope } from "./read-only-scope";
import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type Ref,
} from "react";
import { flushSync } from "react-dom";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/app/components/ui/utils";
import { useFieldEdit } from "@/app/components/ui/field-edit";
import { sanitizeNumericDraft } from "@/app/components/ui/input-numeric";
import {
  applyScrubDelta,
  formatNumericDisplay,
  inferPrecision,
  normalizeNumeric,
  parseNumericInput,
} from "./numeric-input-utils";

const DRAG_THRESHOLD_PX = 3;
/** 手指点按时会滑动几像素；按鼠标的阈值会把点按当成拖动，改了数值又不弹出数字键盘 */
const TOUCH_DRAG_THRESHOLD_PX = 10;

export type NumericInputJoin = "single" | "first" | "middle" | "last";

export type NumericInputProps = {
  value?: number;
  onChange?: (value: number) => void;
  onCommit?: (value: number) => void;
  step?: number;
  min?: number;
  max?: number;
  /** 小数位数；未传时按 step 推断。0 为整数，键入时不接受小数点 */
  precision?: number;
  /** 拖动、− + 按 step 取整；键入的值只按 precision 四舍五入，不吸附到 step */
  snapToStep?: boolean;
  sensitivity?: number;
  fineFactor?: number;
  coarseFactor?: number;
  unit?: string;
  prefix?: string;
  /** CSS color value for prefix bar and label. Omit for default label color. */
  prefixColor?: string;
  join?: NumericInputJoin;
  /** 多选共同值不一致时，输入区显示 "--" */
  mixed?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  className?: string;
  /** 给外面直接进入键入，如选中位姿后直接敲数字；改不了时返回 false */
  editRef?: Ref<() => boolean>;
  "aria-label"?: string;
};

export const NumericInput = ({
  value = 0,
  onChange = () => {},
  onCommit,
  step = 1,
  min,
  max,
  precision,
  snapToStep = true,
  sensitivity = 1,
  fineFactor = 0.1,
  coarseFactor = 10,
  unit,
  prefix,
  prefixColor,
  join = "single",
  mixed = false,
  disabled = false,
  readOnly = false,
  className,
  editRef,
  "aria-label": ariaLabel,
}: NumericInputProps) => {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const resolvedPrecision = precision ?? inferPrecision(step);
  const isGrouped = join !== "single";
  const scrubRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startValue: number;
    currentValue: number;
    moved: boolean;
  } | null>(null);

  const [editing, setEditing] = useState(false);
  const [draftText, setDraftText] = useState("");
  // 拖动中的值放在 state 里：只在松手时提交的父组件不会重画，放 ref 里显示会停在第一下
  const [scrubValue, setScrubValue] = useState<number | null>(null);

  // 权限只读范围里也不能拖动 / 步进（自绘控件不受 fieldset disabled 影响）
  const inReadOnlyScope = useReadOnlyScope();
  const isInteractive = !disabled && !readOnly && !inReadOnlyScope;
  const normalize = useCallback(
    (raw: number, snap = snapToStep) =>
      normalizeNumeric(raw, { min, max, step, precision: resolvedPrecision, snapToStep: snap }),
    [max, min, resolvedPrecision, snapToStep, step],
  );
  const commitValue = useCallback(
    (raw: number, emitCommit = true, snap = snapToStep) => {
      const next = normalize(raw, snap);
      onChange(next);
      if (emitCommit) {
        onCommit?.(next);
      }
      return next;
    },
    [normalize, onChange, onCommit, snapToStep],
  );

  useEffect(() => {
    if (!editing) {
      return;
    }
    const input = inputRef.current;
    if (!input) {
      return;
    }
    input.focus();
    input.select();
  }, [editing]);

  const startEditing = () => {
    if (!isInteractive) {
      return;
    }
    setDraftText(mixed ? "" : formatNumericDisplay(value, resolvedPrecision));
    setEditing(true);
  };
  useImperativeHandle(editRef, () => () => {
    // 马上换成输入框、拿到焦点，正在按的这个键才落得进去
    flushSync(startEditing);
    return isInteractive;
  });

  const finishEditing = (submit: boolean) => {
    if (!editing) {
      return;
    }
    if (submit) {
      const parsed = parseNumericInput(draftText);
      // 清空 / 只剩 "-"、"." 等不完整内容：不提交，回到原值
      if (parsed != null) {
        // 键入的值按精度取整即可：step=1、precision=1 的字段要能输入 12.5，不能吸成 13
        commitValue(parsed, true, false);
      }
    }
    setEditing(false);
  };

  const fieldEdit = useFieldEdit({
    onCommitKey: (event: KeyboardEvent<HTMLInputElement>) => {
      event.preventDefault();
      finishEditing(true);
    },
    onCancelKey: (event: KeyboardEvent<HTMLInputElement>) => {
      event.preventDefault();
      finishEditing(false);
    },
  });

  const handleDraftChange = (text: string) => {
    // 整数字段不收小数点，小数位超出 precision 截掉；"1."、".5"、"-"、"-0." 等中间态照常保留
    const next = sanitizeNumericDraft(text, resolvedPrecision);
    if (next != null) {
      setDraftText(next);
    }
  };

  const handleStep = (direction: -1 | 1, event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    event.preventDefault();
    if (!isInteractive) {
      return;
    }
    const base = mixed ? 0 : value;
    commitValue(base + direction * step);
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!isInteractive || editing || scrubRef.current || event.button !== 0) {
      return;
    }
    event.stopPropagation();
    scrubRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startValue: mixed ? 0 : value,
      currentValue: mixed ? 0 : value,
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const scrub = scrubRef.current;
    if (!isInteractive || !scrub || scrub.pointerId !== event.pointerId) {
      return;
    }

    const deltaPx = event.clientX - scrub.startX;
    if (event.pointerType === "touch" && !scrub.moved &&
        Math.abs(deltaPx) <= Math.abs(event.clientY - scrub.startY)) return;
    const threshold = event.pointerType === "touch" ? TOUCH_DRAG_THRESHOLD_PX : DRAG_THRESHOLD_PX;
    if (Math.abs(deltaPx) < threshold && !scrub.moved) {
      return;
    }

    scrub.moved = true;
    const raw = applyScrubDelta(scrub.startValue, {
      deltaPx,
      step,
      sensitivity,
      fineFactor,
      coarseFactor,
      shiftKey: event.shiftKey,
      ctrlKey: event.ctrlKey,
    });
    // 触屏竖向手势可能被列表接管；抬指前只预览，系统取消时无须回写一个旧值。
    scrub.currentValue = event.pointerType === "touch" ? normalize(raw) : commitValue(raw, false);
    setScrubValue(scrub.currentValue);
  };

  // 触摸抬指即进入键入，浏览器随后才在原位置补发 mousedown。落在输入框旁的空白或单位上时，
  // 默认动作会移走焦点，键入随即结束，数字键盘也跟着关闭。
  const keepEditingFocus = (event: MouseEvent<HTMLDivElement>) => {
    if (editing && event.target !== inputRef.current) event.preventDefault();
  };

  const finishScrub = (event: PointerEvent<HTMLDivElement>, submit: boolean) => {
    const scrub = scrubRef.current;
    if (!scrub || scrub.pointerId !== event.pointerId) {
      return;
    }

    scrubRef.current = null;
    setScrubValue(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!submit || !isInteractive) return;
    if (scrub.moved) {
      if (event.pointerType === "touch") onChange(scrub.currentValue);
      onCommit?.(scrub.currentValue);
    } else {
      startEditing();
    }
  };

  const displayValue = mixed && scrubValue === null
    ? "--"
    : formatNumericDisplay(scrubValue ?? value, resolvedPrecision);
  const stepButtonClass = cn(
    "absolute top-0 z-10 flex h-full w-5 items-center justify-center bg-transparent text-muted-foreground",
    "transition-[opacity,colors] duration-100",
    "opacity-0 group-hover/value:opacity-100 focus-visible:opacity-100 any-pointer-coarse:opacity-100 hover:bg-muted/60 hover:text-foreground",
    "disabled:pointer-events-none",
  );

  return (
    <div
      data-history-interaction="numeric"
      data-history-field={ariaLabel ?? inputId}
      className={cn(
        "flex h-8 min-w-0 items-stretch overflow-hidden any-pointer-coarse:min-h-10",
        isGrouped && join !== "last" && "mb-[2px]",
        (disabled || readOnly) && "opacity-50",
        className,
      )}
    >
      {prefix ? (
        <div className="flex w-7 shrink-0 items-stretch">
          <span
            className={cn(
              "flex flex-1 items-center justify-center font-mono text-mono-sm font-semibold tabular-nums",
              !prefixColor && " text-foreground",
            )}
            style={prefixColor ? { color: prefixColor } : undefined}
            aria-hidden
          >
            {prefix}
          </span>
        </div>
      ) : null}
      <div className={cn("group/value relative flex min-w-0 flex-1 items-stretch overflow-hidden", join === "single" && "rounded-md",
        join === "first" && "rounded-t-md",
        join === "last" && "rounded-b-md")}>
        {isInteractive && !editing ? (
          <>
            <button
              type="button"
              className={cn(stepButtonClass, "left-0")}
              aria-label="减少"
              disabled={disabled || readOnly}
              onMouseDown={(event) => handleStep(-1, event)}
              onPointerDown={(event) => event.stopPropagation()}
            >
              <ChevronLeft className="h-3 w-3" />
            </button>
            <button
              type="button"
              className={cn(stepButtonClass, "right-0")}
              aria-label="增加"
              disabled={disabled || readOnly}
              onMouseDown={(event) => handleStep(1, event)}
              onPointerDown={(event) => event.stopPropagation()}
            >
              <ChevronRight className="h-3 w-3" />
            </button>
          </>
        ) : null}

        <div
          className={cn(
            "numeric-input-value relative flex min-w-0 flex-1 items-center justify-center",
            isInteractive && !editing && "cursor-ew-resize touch-pan-y select-none",
          )}
          data-scrubbing={scrubValue !== null ? "true" : undefined}
          data-editing={editing ? "true" : undefined}
          onMouseDown={keepEditingFocus}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(event) => finishScrub(event, true)}
          onPointerCancel={(event) => finishScrub(event, false)}
          onLostPointerCapture={(event) => finishScrub(event, false)}
        >
          {editing ? (
            <div className="flex items-center justify-center gap-1 px-2">
              <input
                ref={inputRef}
                id={inputId}
                type="text"
                inputMode={resolvedPrecision > 0 ? "decimal" : "numeric"}
                data-numeric-precision={resolvedPrecision}
                min={min}
                max={max}
                disabled={disabled}
                readOnly={readOnly}
                aria-label={ariaLabel}
                value={draftText}
                onChange={(event) => handleDraftChange(event.target.value)}
                onFocus={fieldEdit.onFocus}
                onMouseDown={fieldEdit.onMouseDown}
                onMouseUp={fieldEdit.onMouseUp}
                onBlur={() => finishEditing(true)}
                onKeyDown={fieldEdit.onKeyDown}
                onPointerDown={(event) => event.stopPropagation()}
                className="numeric-input-edit w-16 bg-transparent text-center font-mono text-mono-sm tabular-nums text-foreground outline-none"
              />
              {unit ? (
                <span className="font-mono text-mono-sm tabular-nums text-muted-foreground">{unit}</span>
              ) : null}
            </div>
          ) : (
            <span
              className="flex items-center justify-center gap-1 px-2 font-mono text-mono-sm tabular-nums text-foreground"
              aria-label={ariaLabel}
            >
              <span>{displayValue}</span>
              {unit ? <span className="text-muted-foreground">{unit}</span> : null}
            </span>
          )}
        </div>
      </div>
    </div>
  );
};
