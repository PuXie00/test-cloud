import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { Button } from "@/app/components/ui/button";

export const HEX_COLOR = /^#[0-9a-f]{6}$/i;

type Hsv = { hue: number; saturation: number; brightness: number };

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

const fromHex = (hex: string): Hsv => {
  const channels = [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255);
  const [red, green, blue] = channels;
  const brightest = Math.max(red, green, blue);
  const delta = brightest - Math.min(red, green, blue);
  let hue = 0;
  if (delta > 0) {
    if (brightest === red) hue = (green - blue) / delta;
    else if (brightest === green) hue = (blue - red) / delta + 2;
    else hue = (red - green) / delta + 4;
  }
  return {
    hue: (hue * 60 + 360) % 360,
    saturation: brightest === 0 ? 0 : delta / brightest,
    brightness: brightest,
  };
};

const toHex = ({ hue, saturation, brightness }: Hsv): string => {
  const rgb = [5, 3, 1].map((offset) => {
    const sector = (offset + hue / 60) % 6;
    const channel = brightness * (1 - saturation * clamp(Math.min(sector, 4 - sector), 0, 1));
    return Math.round(channel * 255).toString(16).padStart(2, "0");
  });
  return `#${rgb.join("")}`;
};

export function ObjectColorPicker({
  initialColor,
  onPreview,
  onApply,
  onCancel,
}: {
  initialColor: string;
  onPreview?: (color: string | null) => void;
  onApply: (color: string) => void;
  onCancel: () => void;
}) {
  const [hsv, setHsv] = useState(() => fromHex(initialColor));
  const [hex, setHex] = useState(initialColor);
  // 在同一取色会话中保持预览目标，取消或退出时按原目标清除。
  const preview = useRef(onPreview);
  const previewed = useRef(false);
  const frame = useRef<number | null>(null);
  const pending = useRef(initialColor);

  useLayoutEffect(() => () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    if (previewed.current) preview.current?.(null);
  }, []);

  const schedulePreview = (next: string) => {
    pending.current = next;
    if (frame.current !== null || !preview.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      previewed.current = true;
      preview.current?.(pending.current);
    });
  };

  const updateHsv = (next: Hsv) => {
    setHsv(next);
    const color = toHex(next);
    setHex(color);
    schedulePreview(color);
  };

  const pick = (event: PointerEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    updateHsv({
      ...hsv,
      saturation: clamp((event.clientX - rect.left) / rect.width, 0, 1),
      brightness: clamp(1 - (event.clientY - rect.top) / rect.height, 0, 1),
    });
  };

  const isValid = HEX_COLOR.test(hex);
  return (
    <div className="space-y-3">
      <button
        type="button"
        aria-label="饱和度和明度，用方向键调整"
        className="relative block h-36 w-full touch-none rounded-sm border border-border focus-visible:outline-2 focus-visible:outline-ring"
        style={{
          backgroundImage: `linear-gradient(to top, black, transparent), linear-gradient(to right, white, hsl(${hsv.hue} 100% 50%))`,
        }}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          pick(event);
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) pick(event);
        }}
        onKeyDown={(event) => {
          const offset = event.shiftKey ? 0.1 : 0.01;
          const saturation = event.key === "ArrowRight" ? offset : event.key === "ArrowLeft" ? -offset : 0;
          const brightness = event.key === "ArrowUp" ? offset : event.key === "ArrowDown" ? -offset : 0;
          if (!saturation && !brightness) return;
          event.preventDefault();
          event.stopPropagation();
          updateHsv({
            ...hsv,
            saturation: clamp(hsv.saturation + saturation, 0, 1),
            brightness: clamp(hsv.brightness + brightness, 0, 1),
          });
        }}
      >
        <span
          aria-hidden="true"
          className="pointer-events-none absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_#000]"
          style={{ left: `${hsv.saturation * 100}%`, top: `${(1 - hsv.brightness) * 100}%` }}
        />
      </button>
      <input
        type="range"
        aria-label="色相"
        data-history-draft
        min={0}
        max={360}
        value={Math.round(hsv.hue)}
        onChange={(event) => updateHsv({ ...hsv, hue: event.currentTarget.valueAsNumber })}
        className="block h-3 w-full cursor-pointer appearance-none rounded-full accent-foreground"
        style={{ backgroundImage: "linear-gradient(to right, red, yellow, lime, cyan, blue, magenta, red)" }}
      />
      <div className="flex items-center gap-2">
        <span aria-hidden="true" className="size-7 shrink-0 rounded-sm border border-border" style={{ backgroundColor: toHex(hsv) }} />
        <input
          type="text"
          aria-label="颜色十六进制值"
          data-history-draft
          aria-invalid={!isValid}
          value={hex}
          placeholder="#RRGGBB"
          maxLength={7}
          spellCheck={false}
          className="h-7 min-w-0 flex-1 rounded-sm border border-input bg-background px-2 font-mono text-body-sm aria-invalid:border-destructive"
          onChange={(event) => {
            const next = event.currentTarget.value;
            setHex(next);
            if (!HEX_COLOR.test(next)) return;
            setHsv(fromHex(next));
            schedulePreview(next.toLowerCase());
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || !isValid) return;
            event.preventDefault();
            event.stopPropagation();
            onApply(hex.toLowerCase());
          }}
        />
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>取消</Button>
        <Button type="button" size="sm" disabled={!isValid} onClick={() => onApply(hex.toLowerCase())}>应用</Button>
      </div>
    </div>
  );
}
