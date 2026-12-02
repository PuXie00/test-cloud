import { cn } from "@/app/components/ui/utils";
import {
  FADER_MAX,
  FADER_MIN,
  faderValueFromClientY,
  stepFaderValue,
} from "./vertical-fader-math";

export type VerticalFaderProps = {
  value: number;
  onChange: (value: number) => void;
  disabled?: boolean;
  "aria-label": string;
  valueText?: string;
  className?: string;
};

export const VerticalFader = ({
  value,
  onChange,
  disabled = false,
  "aria-label": ariaLabel,
  valueText,
  className,
}: VerticalFaderProps) => {
  const fillPercent = `${(value / FADER_MAX) * 100}%`;

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    onChange(faderValueFromClientY(event.clientY, event.currentTarget.getBoundingClientRect()));
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    onChange(faderValueFromClientY(event.clientY, event.currentTarget.getBoundingClientRect()));
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const next = stepFaderValue(value, event.key, event.shiftKey);
    if (next === null) return;
    event.preventDefault();
    onChange(next);
  };

  return (
    <div
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={ariaLabel}
      aria-valuemin={FADER_MIN}
      aria-valuemax={FADER_MAX}
      aria-valuenow={value}
      aria-orientation="vertical"
      aria-valuetext={valueText}
      aria-disabled={disabled || undefined}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onKeyDown={handleKeyDown}
      className={cn(
        "channel-fader touch-none outline-none focus-visible:ring-2 focus-visible:ring-primary",
        className,
      )}
    >
      <div className="channel-fader-rail" />
      <div
        className="channel-fader-fill"
        style={{ height: fillPercent }}
      />
      {/* 中点 100 = 编程速度；硬件推子没有卡位，屏幕上画一道刻线 */}
      <div
        data-testid="fader-programmed-mark"
        className="channel-fader-mark"
      />
      <div
        className="channel-fader-cap"
        style={{ bottom: fillPercent }}
      />
    </div>
  );
};
