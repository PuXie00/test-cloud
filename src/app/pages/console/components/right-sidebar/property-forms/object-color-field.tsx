import { useEffect, useState } from "react";
import { Pipette } from "lucide-react";
import { useReadOnlyScope } from "@/app/components/ics/read-only-scope";
import { cn } from "@/app/components/ui/utils";
import { Switch } from "@/app/components/ui/switch";
import { Popover, PopoverContent, PopoverTrigger } from "@/app/components/ui/popover";
import { OBJECT_COLORS } from "../config-wizard/config-wizard-constants";
import { HEX_COLOR, ObjectColorPicker } from "./object-color-picker";

/** 取色器只认 #rrggbb；不合法时退回默认色 */
export const normalizeObjectColor = (color: string | null | undefined): string =>
  color && HEX_COLOR.test(color) ? color.toLowerCase() : OBJECT_COLORS[0];

const sameColor = (a: string | null, b: string): boolean =>
  a != null && a.toLowerCase() === b.toLowerCase();

export type ObjectColorFieldProps = {
  /** 当前颜色；多选不一致时传 null */
  value: string | null;
  onChange: (color: string) => void;
  onPreview?: (color: string | null) => void;
  /**
   * 有导入模型时才显示「模型染色」开关。
   * 传 null 表示多选里染色状态不一致（开关显示为关）。
   */
  tintModel?: boolean | null;
  onTintModelChange?: (tintModel: boolean) => void;
};

export const ObjectColorField = ({
  value,
  onChange,
  onPreview,
  tintModel,
  onTintModelChange,
}: ObjectColorFieldProps) => {
  const readOnly = useReadOnlyScope();
  const [open, setOpen] = useState(false);
  const showTint = tintModel !== undefined && onTintModelChange !== undefined;
  const isCustom = value != null && !OBJECT_COLORS.some((color) => sameColor(value, color));
  const color = normalizeObjectColor(value);
  useEffect(() => {
    if (readOnly) setOpen(false);
  }, [readOnly]);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {OBJECT_COLORS.map((color) => (
          <button
            key={color}
            type="button"
            aria-label={`颜色 ${color}`}
            aria-pressed={sameColor(value, color)}
            onClick={() => onChange(color)}
            className={cn(
              "h-8 w-8 rounded-sm border-2 transition-transform hover:scale-105",
              sameColor(value, color) ? "border-primary" : "border-transparent",
            )}
            style={{ backgroundColor: color }}
          />
        ))}
      </div>
      <Popover open={open && !readOnly} onOpenChange={setOpen}>
        <PopoverTrigger
          type="button"
          aria-label="自定义颜色"
          disabled={readOnly}
          className={cn(
            "inline-flex h-8 items-center gap-2 rounded-sm border border-border px-2 text-body-sm hover:bg-accent",
            "focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50",
            isCustom && "border-primary/70",
          )}
        >
          <Pipette className="size-4" aria-hidden="true" />
          <span>自定义颜色</span>
          {isCustom && (
            <>
              <span className="size-4 rounded-xs border border-border" style={{ backgroundColor: color }} aria-hidden="true" />
              <span className="font-mono text-muted-foreground">{color.toUpperCase()}</span>
            </>
          )}
        </PopoverTrigger>
        <PopoverContent
          align="start"
          collisionPadding={8}
          className="z-[100] max-w-[calc(100vw-2rem)] p-3"
          aria-label="自定义颜色"
        >
          {open && !readOnly && (
            <ObjectColorPicker
              initialColor={color}
              onPreview={onPreview}
              onCancel={() => setOpen(false)}
              onApply={(next) => {
                onChange(next);
                setOpen(false);
              }}
            />
          )}
        </PopoverContent>
      </Popover>
      {showTint ? (
        <label
          className="flex items-start gap-2"
          title="关闭时用模型自己的颜色和贴图；打开后没贴图的部分染成上面的颜色，带贴图的部分不变"
        >
          <Switch
            checked={tintModel === true}
            onCheckedChange={(checked) => onTintModelChange(checked)}
            aria-label="模型染色"
            className="mt-0.5"
          />
          <span className="space-y-0.5">
            <span className="block text-body-sm text-foreground">模型染色</span>
            <span className="block text-body-sm text-muted-foreground">带贴图的部分不变</span>
          </span>
        </label>
      ) : null}
    </div>
  );
};
