import { useRef } from "react";
import { parseNumericInput } from "@/app/components/ics/numeric-input-utils";
import { useReadOnlyScope } from "@/app/components/ics/read-only-scope";
import { resolveFieldEditKey } from "@/app/components/ui/field-edit";
import { Input } from "@/app/components/ui/input";
import { roundToInputPrecision } from "@/app/components/ui/input-numeric";
import { useSessionDisplayLengthUnit } from "@/app/project/display-length-unit-provider";
import {
  getDisplayLengthFamilyUnit,
  isLengthFamilyUnit,
  resolveDisplayPrecision,
  toCanonicalLengthValue,
  toDisplayLengthValue,
} from "@/app/project/display-length-units";

const AXIS_PRECISION = 1;

export function RelativeAxisRow({ label, unit, step, disabled, onCommit }: {
  label: string;
  unit?: string;
  step: number;
  disabled: boolean;
  onCommit: (offset: number) => void;
}) {
  const display = useSessionDisplayLengthUnit();
  const readOnly = useReadOnlyScope();
  const draft = useRef<string | null>(null);
  const length = unit !== undefined && isLengthFamilyUnit(unit);
  const precision = length ? resolveDisplayPrecision(AXIS_PRECISION, display) : AXIS_PRECISION;
  const toCanonical = (value: number) => length ? toCanonicalLengthValue(value, display) : value;

  const commit = (direction = 0) => {
    const typed = draft.current === null ? null : parseNumericInput(draft.current);
    draft.current = null;
    if (disabled || readOnly || (typed === null && direction === 0)) return;
    const offset = roundToInputPrecision(toCanonical(typed ?? 0) + direction * step, AXIS_PRECISION);
    if (Number.isFinite(offset) && offset !== 0) onCommit(offset);
  };

  return (
    <div role="group" aria-label={`${label} 相对控制`} className="flex items-center gap-2"
      onMouseDown={(event) => {
        // 步进时保留输入焦点，让草稿和步长合成一次提交。
        if (event.button === 0 && event.target instanceof Element && event.target.closest("button")) {
          event.preventDefault();
        }
      }}
    >
      <span className="w-12 shrink-0 text-body-sm text-foreground">{label}</span>
      <Input
        type="number"
        showStepper
        aria-label={label}
        unit={length ? getDisplayLengthFamilyUnit(unit, display) : unit}
        precision={precision}
        step={length ? toDisplayLengthValue(step, display) : step}
        value={(0).toFixed(precision)}
        disabled={disabled}
        readOnly={readOnly}
        onChange={(event) => { draft.current = event.currentTarget.value; }}
        onBlur={() => commit()}
        onStep={commit}
        onKeyDown={(event) => {
          const key = resolveFieldEditKey(event);
          if (key === "commit") {
            event.preventDefault();
            commit();
          } else if (key === "cancel") {
            draft.current = null;
          }
        }}
        className="font-mono text-mono-sm tabular-nums"
      />
    </div>
  );
}
