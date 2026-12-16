import { RotateCcw } from "lucide-react";
import { UnitAwareNumericInput } from "@/app/components/ics/unit-aware-numeric-input";
import type { ResolvedActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import { useSessionDisplayLengthUnit } from "@/app/project/display-length-unit-provider";
import { formatQuantity } from "../motion-profile/quantity-format";
import { useActionBuilder } from "../use-action-builder";
import { getVirtualAxisCanonicalUnit } from "../virtual-axis-display";

const fields = [
  { key: "speed", label: "速度", suffix: "/s" },
  { key: "acceleration", label: "加减速度", suffix: "/s²" },
] as const;

/** 起始位姿可能来自预设或引用，参数始终属于当前序列的对应模型。 */
export const TransitionDefaultsFields = ({
  sequence,
  resolved,
  blockId,
}: {
  sequence: ActionSequenceConfig;
  resolved: ResolvedActionSequence;
  blockId: string;
}) => {
  const { getTimelineObject, getTransitionDefaults, handleTransitionDefaultsChange } = useActionBuilder();
  const display = useSessionDisplayLengthUnit();
  const rows = [...resolved.initialPoseByObject]
    .filter(([, point]) => point.sourceBlockId === blockId)
    .sort(([a], [b]) => a - b)
    .flatMap(([id]) => {
      const rates = getTransitionDefaults?.(resolved, id);
      return rates ? [{ id, ...rates }] : [];
    });
  if (!rows.length) return null;

  return (
    <section aria-label="默认过渡" className="mt-3 space-y-2">
      <h3 className="text-label-caps text-muted-foreground">默认过渡 · 虚轴 1</h3>
      {rows.map(({ id, defaults, limits }) => {
        const object = getTimelineObject(id);
        const name = object?.name ?? `模型 ${id}`;
        const unit = getVirtualAxisCanonicalUnit("v1", object?.controlType);
        const saved = sequence.transitionDefaultsByObject?.[id];
        const source = saved ?? defaults;
        const value = {
          speed: Math.min(source.speed, limits.speed),
          acceleration: Math.min(source.acceleration, limits.acceleration),
        };
        const unavailable = !(value.speed >= 0.1 && value.acceleration >= 0.1);
        const capped = source.speed > value.speed || source.acceleration > value.acceleration;
        return (
          <div key={id} role="group" aria-label={`${name} 默认过渡`} className="space-y-1.5">
            <div className="flex h-7 items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-body-sm text-foreground" title={name}>{name}</span>
              <span className={`text-body-sm ${unavailable || capped ? "text-warning" : saved ? "text-primary" : "text-muted-foreground"}`}>
                {unavailable ? "运动参数不完整" : capped ? "已按上限" : saved ? "自定义" : "未设置"}
              </span>
              {saved ? (
                <button
                  type="button"
                  aria-label={`${name} 清除自定义过渡参数`}
                  title="清除自定义过渡参数"
                  onClick={() => handleTransitionDefaultsChange(id, undefined)}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                </button>
              ) : (
                <button
                  type="button"
                  aria-label={`${name} 应用搭建默认值`}
                  title="采用当前搭建默认值"
                  disabled={unavailable}
                  onClick={() => handleTransitionDefaultsChange(id, value)}
                  className="h-7 shrink-0 rounded-sm bg-input-background px-2 text-body-sm text-primary hover:bg-accent disabled:pointer-events-none disabled:opacity-40"
                >
                  应用
                </button>
              )}
            </div>
            {fields.map(({ key, label, suffix }) => (
              <div key={key} className="flex items-center gap-2" title={`上限 ${formatQuantity(limits[key], unit + suffix, display)}`}>
                <span className="w-14 shrink-0 text-body-sm text-muted-foreground">{label}</span>
                <UnitAwareNumericInput
                  aria-label={`${name} 默认过渡${label}`}
                  value={value[key]}
                  unit={unit + suffix}
                  step={0.1}
                  precision={1}
                  min={0.1}
                  max={limits[key]}
                  disabled={unavailable}
                  className="min-w-0 flex-1 border border-border"
                  onCommit={(next) => {
                    if (next !== value[key]) handleTransitionDefaultsChange(id, { ...value, [key]: next });
                  }}
                />
              </div>
            ))}
          </div>
        );
      })}
    </section>
  );
};
