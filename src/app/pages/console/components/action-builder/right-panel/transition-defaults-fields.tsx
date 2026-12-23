import { ChevronRight, RotateCcw } from "lucide-react";
import { UnitAwareNumericInput } from "@/app/components/ics/unit-aware-numeric-input";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/app/components/ui/collapsible";
import { cn } from "@/app/components/ui/utils";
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

/** 能不能设见 canSetTransitionDefaults：这条序列里这个模型只用虚轴 1 */
const CONDITION_HINT = "仅开启虚轴1时启用";

/**
 * 起点的默认过渡（按 C 过渡到这条、双选生成过渡时用）默认展开；收起后也标出自定义、按上限。
 * 起始位姿可能来自预设或引用，参数始终属于当前序列的对应模型：起点只有一个模型时不写名字（选中的就是它），
 * 预设、引用的起点有几个模型时才用名字区分。
 */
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
  const starts = [...resolved.initialPoseByObject]
    .filter(([, point]) => point.sourceBlockId === blockId)
    .map(([id]) => id)
    .sort((a, b) => a - b);
  if (!starts.length) return null;
  const named = starts.length > 1;
  const rows = starts.flatMap((id) => {
    const rates = getTransitionDefaults?.(resolved, id);
    if (!rates) return [];
    const saved = sequence.transitionDefaultsByObject?.[id];
    const source = saved ?? rates.defaults;
    const value = {
      speed: Math.min(source.speed, rates.limits.speed),
      acceleration: Math.min(source.acceleration, rates.limits.acceleration),
    };
    return [{
      id,
      limits: rates.limits,
      saved,
      value,
      unavailable: !(value.speed >= 0.1 && value.acceleration >= 0.1),
      capped: source.speed > value.speed || source.acceleration > value.acceleration,
    }];
  });

  const title = (
    <>
      <span className="shrink-0 text-foreground">默认过渡</span>
      <span className="min-w-0 truncate">{CONDITION_HINT}</span>
    </>
  );
  if (!rows.length) {
    return (
      <section aria-label="默认过渡" className="mt-3">
        <p className="flex min-h-8 items-center gap-2 text-body-sm text-muted-foreground opacity-60">
          <ChevronRight className="size-3.5 shrink-0" aria-hidden />
          {title}
        </p>
      </section>
    );
  }
  const anyCapped = rows.some((row) => row.saved && row.capped);
  const anySaved = rows.some((row) => row.saved);

  return (
    <section aria-label="默认过渡" className="mt-3">
      <Collapsible defaultOpen className="min-w-0">
        {/* 不用原生 button：只读时（fieldset disabled）也要能展开查看 */}
        <CollapsibleTrigger asChild>
          <div
            role="button"
            tabIndex={0}
            className="group flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-sm text-body-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            onKeyDown={(event) => {
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              event.currentTarget.click();
            }}
          >
            <ChevronRight className="size-3.5 shrink-0 transition-transform group-data-[state=open]:rotate-90" aria-hidden />
            {title}
            {anySaved ? (
              <span className={cn("ml-auto shrink-0", anyCapped ? "text-warning" : "text-primary")}>
                {anyCapped ? "已按上限" : "自定义"}
              </span>
            ) : null}
          </div>
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-3 pt-1 data-[state=closed]:hidden">
          {rows.map(({ id, limits, saved, value, unavailable, capped }) => {
            const object = getTimelineObject(id);
            const name = object?.name ?? `模型 ${id}`;
            const prefix = named ? `${name} ` : "";
            const unit = getVirtualAxisCanonicalUnit("v1", object?.controlType);
            return (
              <div key={id} role="group" aria-label={`${prefix}默认过渡参数`} className="space-y-1.5">
                <div className="flex h-7 items-center gap-2">
                  {named ? (
                    <span className="min-w-0 flex-1 truncate text-body-sm text-foreground" title={name}>{name}</span>
                  ) : null}
                  <span className={cn(
                    "text-body-sm",
                    !named && "flex-1",
                    unavailable || capped ? "text-warning" : saved ? "text-primary" : "text-muted-foreground",
                  )}>
                    {unavailable ? "运动参数不完整" : capped ? "已按上限" : saved ? "自定义" : "未设置"}
                  </span>
                  {saved ? (
                    <button
                      type="button"
                      aria-label={`${prefix}清除自定义过渡参数`}
                      title="清除自定义过渡参数"
                      onClick={() => handleTransitionDefaultsChange(id, undefined)}
                      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                    </button>
                  ) : (
                    <button
                      type="button"
                      aria-label={`${prefix}应用搭建默认值`}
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
                      aria-label={`${prefix}默认过渡${label}`}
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
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
};
