import { useImperativeHandle, useRef, useState, type Ref } from "react";
import { parseNumericInput } from "@/app/components/ics/numeric-input-utils";
import { useReadOnlyScope } from "@/app/components/ics/read-only-scope";
import { resolveFieldEditKey, setInputValueAsUser } from "@/app/components/ui/field-edit";
import { Input } from "@/app/components/ui/input";
import { roundToInputPrecision } from "@/app/components/ui/input-numeric";
import type { VirtualAxisId } from "@/app/project/project-document-types";
import { ROTARY_ADJUSTMENTS, virtualAxisAdjustments, virtualAxisLabel, virtualAxisStep } from "./action-builder/virtual-axis-edit";
import { RelativeAdjustmentButtons } from "./relative-adjustment-buttons";
import { useSessionDisplayLengthUnit } from "@/app/project/display-length-unit-provider";
import {
  getDisplayLengthFamilyUnit,
  isLengthFamilyUnit,
  resolveDisplayPrecision,
  toCanonicalLengthValue,
  toDisplayLengthValue,
} from "@/app/project/display-length-units";

const AXIS_PRECISION = 1;

const liftText = (delta: number): string => `${delta > 0 ? "↑" : "↓"} ${Math.abs(delta)}`;
const turnText = (delta: number): string => `${delta > 0 ? "↻" : "↺"} ${Math.abs(delta)}`;

/** 一行虚轴的相对输入：手动控制「维度控制」和动作页位姿编辑共用 */
export function RelativeAxisRow({
  axis, label = virtualAxisLabel(axis), unit, disabled, resetOnCommit = false, onCommit, lifts = false, turns = false,
  leaveOnEnter = false, editRef,
}: {
  axis: VirtualAxisId;
  /** 不写时叫虚轴几 */
  label?: string;
  unit?: string;
  disabled?: boolean;
  resetOnCommit?: boolean;
  onCommit: (offset: number) => void;
  /** 升降：正数是升高，按钮写上下箭头 */
  lifts?: boolean;
  /** 转动轴：正数是俯视顺时针，按钮写 ↺ ↻ */
  turns?: boolean;
  /** 回车后离开输入框，接着按撤销退的是刚才的修改，不是输入框里的字 */
  leaveOnEnter?: boolean;
  /** 给外面直接进入键入；改不了时返回 false */
  editRef?: Ref<() => boolean>;
}) {
  const step = virtualAxisStep(axis);
  const display = useSessionDisplayLengthUnit();
  const readOnly = useReadOnlyScope();
  const inputRef = useRef<HTMLInputElement>(null);
  // 回车已经提交过，离开时不再提交一次
  const settled = useRef(false);
  const [offset, setOffset] = useState(0);
  const [draft, setDraft] = useState<string | null>(null);
  const length = unit !== undefined && isLengthFamilyUnit(unit);
  const precision = length ? resolveDisplayPrecision(AXIS_PRECISION, display) : AXIS_PRECISION;
  const displayOffset = length ? toDisplayLengthValue(offset, display) : offset;
  const displayStep = length ? toDisplayLengthValue(step, display) : step;
  const toCanonical = (value: number) => length ? toCanonicalLengthValue(value, display) : value;

  useImperativeHandle(editRef, () => () => {
    inputRef.current?.focus();
    return !disabled && !readOnly;
  });

  const adjustDraft = (direction: number) => {
    const input = inputRef.current;
    if (!input) return;
    const current = draft === null ? displayOffset : parseNumericInput(draft) ?? 0;
    const next = roundToInputPrecision(current + direction * displayStep, precision);
    input.focus();
    setInputValueAsUser(input, String(next));
  };

  const unitText = length ? getDisplayLengthFamilyUnit(unit, display) : unit;
  const typing = (lifts || turns) && draft !== null ? parseNumericInput(draft) ?? 0 : 0;
  const [up, down] = turns ? ["↻", "↺"] : ["↑", "↓"];
  const adjustments = turns ? ROTARY_ADJUSTMENTS : virtualAxisAdjustments(axis);

  const commit = () => {
    const typed = draft === null ? displayOffset : parseNumericInput(draft);
    setDraft(null);
    if (disabled || readOnly || typed === null) return;
    const next = roundToInputPrecision(toCanonical(typed), AXIS_PRECISION);
    if (!Number.isFinite(next)) return;
    setOffset(resetOnCommit ? 0 : next);
    if (next !== 0) onCommit(next);
  };

  return (
    <div
      role="group"
      aria-label={`${label} 相对控制`}
      className="grid grid-cols-[3rem_minmax(0,1fr)] items-center gap-x-2 gap-y-1"
      onMouseDown={(event) => {
          // 点按钮时保留输入焦点，避免顺带提交手输的增量草稿。
        const ElementType = event.currentTarget.ownerDocument.defaultView?.Element;
        if (event.button === 0 && ElementType && event.target instanceof ElementType && event.target.closest("button")) {
          event.preventDefault();
        }
      }}
    >
      <span className="w-12 shrink-0 text-body-sm text-foreground">{label}</span>
      <Input
        ref={inputRef}
        type="number"
        showStepper
        aria-label={label}
        unit={typing === 0 ? unitText : `${typing > 0 ? up : down} ${unitText ?? ""}`}
        precision={precision}
        step={displayStep}
        value={draft ?? displayOffset.toFixed(precision)}
        disabled={disabled}
        readOnly={readOnly}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={() => {
          if (!settled.current && draft !== null) commit();
        }}
        onStep={adjustDraft}
        onKeyDown={(event) => {
          const key = resolveFieldEditKey(event);
          if (key === "commit") {
            event.preventDefault();
            commit();
            if (leaveOnEnter) {
              settled.current = true;
              event.currentTarget.blur();
              settled.current = false;
            }
          } else if (key === "cancel") {
            setDraft(null);
          }
        }}
        className="font-mono text-mono-sm tabular-nums"
      />
      <RelativeAdjustmentButtons
        deltas={lifts ? [...adjustments].reverse() : adjustments}
        formatDelta={lifts ? liftText : turns ? turnText : undefined}
        ariaLabelForDelta={lifts || turns
          ? (delta) => `${label} ${turns ? (delta > 0 ? "顺时针" : "逆时针") : delta > 0 ? "升高" : "降低"} ${Math.abs(delta)}`
          : undefined}
        label={`${label} 微调`}
        disabled={disabled || readOnly}
        onAdjust={(value) => onCommit(toCanonical(value))}
        className="col-span-2"
      />
    </div>
  );
}
