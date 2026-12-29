import { useImperativeHandle, useRef, useState, type Ref } from "react";
import { parseNumericInput } from "@/app/components/ics/numeric-input-utils";
import { useReadOnlyScope } from "@/app/components/ics/read-only-scope";
import { resolveFieldEditKey, selectAllText } from "@/app/components/ui/field-edit";

/** 读数处直接改：点一下填目标值，回车或离开时生效 */
export const ReadoutInput = ({ label, value, unit, digits, disabled = false, onCommit, editRef }: {
  label: string;
  value: number;
  unit: string;
  digits: number;
  disabled?: boolean;
  onCommit: (value: number) => void;
  /** 给外面直接进入键入；改不了时返回 false */
  editRef?: Ref<() => boolean>;
}) => {
  const readOnly = useReadOnlyScope();
  const inputRef = useRef<HTMLInputElement>(null);
  useImperativeHandle(editRef, () => () => {
    inputRef.current?.focus();
    return !disabled && !readOnly;
  });
  const [draft, setDraft] = useState<string | null>(null);
  // 回车已经算过，离开输入框时不再算一次
  const settled = useRef(false);
  const shown = value.toFixed(digits);
  const commit = () => {
    const next = draft === null ? null : parseNumericInput(draft);
    setDraft(null);
    if (next !== null && next !== Number(shown)) onCommit(next);
  };
  return (
    <label className="inline-flex items-center gap-1 font-mono text-mono-sm tabular-nums text-muted-foreground">
      <input
        ref={inputRef}
        aria-label={label}
        inputMode="decimal"
        value={draft ?? shown}
        disabled={disabled}
        readOnly={readOnly}
        onFocus={(event) => selectAllText(event.currentTarget)}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onKeyDown={(event) => {
          const key = resolveFieldEditKey(event);
          if (key === null) return;
          event.preventDefault();
          if (key === "commit") commit();
          else setDraft(null);
          settled.current = true;
          event.currentTarget.blur();
          settled.current = false;
        }}
        onBlur={() => {
          if (!settled.current) commit();
        }}
        className="h-6 w-14 rounded-sm bg-input-background px-1 text-right text-foreground focus-visible:outline-ring disabled:opacity-40 any-pointer-coarse:h-10"
      />
      {unit}
    </label>
  );
};
