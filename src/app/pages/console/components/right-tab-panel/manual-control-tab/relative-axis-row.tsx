import { useState } from "react";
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
  const [offset, setOffset] = useState(0);
  const [draft, setDraft] = useState<string | null>(null);
  const length = unit !== undefined && isLengthFamilyUnit(unit);
  const precision = length ? resolveDisplayPrecision(AXIS_PRECISION, display) : AXIS_PRECISION;
  const displayOffset = length ? toDisplayLengthValue(offset, display) : offset;

  const commit = () => {
    const typed = draft === null ? displayOffset : parseNumericInput(draft);
    setDraft(null);
    if (disabled || readOnly || typed === null) return;
    const canonical = length ? toCanonicalLengthValue(typed, display) : typed;
    const next = roundToInputPrecision(canonical, AXIS_PRECISION);
    if (!Number.isFinite(next)) return;
    setOffset(next);
    if (next !== 0) onCommit(next);
  };

  return (
    <div role="group" aria-label={`${label} 相对控制`} className="flex items-center gap-2"
      onMouseDown={(event) => {
        // 微调时保留输入焦点，避免失焦提交增量草稿。
        const ElementType = event.currentTarget.ownerDocument.defaultView?.Element;
        if (event.button === 0 && ElementType && event.target instanceof ElementType && event.target.closest("button")) {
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
        value={draft ?? displayOffset.toFixed(precision)}
        disabled={disabled}
        readOnly={readOnly}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={() => {
          if (draft !== null) commit();
        }}
        onStep={(direction) => onCommit(direction * step)}
        onKeyDown={(event) => {
          const key = resolveFieldEditKey(event);
          if (key === "commit") {
            event.preventDefault();
            commit();
          } else if (key === "cancel") {
            setDraft(null);
          }
        }}
        className="font-mono text-mono-sm tabular-nums"
      />
    </div>
  );
}
