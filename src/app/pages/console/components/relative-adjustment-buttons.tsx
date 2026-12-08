import { cn } from "@/app/components/ui/utils";

const signedLabel = (delta: number) => `${delta > 0 ? "+" : "−"}${Math.abs(delta)}`;

export const RelativeAdjustmentButtons = ({
  deltas,
  label,
  onAdjust,
  disabled,
  formatDelta = signedLabel,
  ariaLabelForDelta,
  className,
}: {
  deltas: readonly number[];
  label: string;
  onAdjust: (delta: number) => void;
  disabled?: boolean;
  formatDelta?: (delta: number) => string;
  ariaLabelForDelta?: (delta: number) => string;
  className?: string;
}) => (
  <div role="group" aria-label={label} className={cn("grid grid-cols-6 gap-1", className)}>
    {deltas.map((delta) => (
      <button
        key={delta}
        type="button"
        aria-label={ariaLabelForDelta?.(delta)}
        disabled={disabled}
        onClick={() => onAdjust(delta)}
        className="h-7 rounded-sm bg-input-background font-mono text-mono-sm tabular-nums hover:bg-accent focus-visible:outline-ring disabled:opacity-40 pointer-coarse:h-10"
      >
        {formatDelta(delta)}
      </button>
    ))}
  </div>
);
