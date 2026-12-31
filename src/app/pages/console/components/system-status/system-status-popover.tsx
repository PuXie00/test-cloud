import { X } from "lucide-react";
import { useState } from "react";
import { usePermissions } from "@/app/auth/permissions";
import { Popover, PopoverContent, PopoverTrigger } from "@/app/components/ui/popover";
import { Switch } from "@/app/components/ui/switch";
import { cn } from "@/app/components/ui/utils";
import { useHaWholePlcBlock } from "@/app/hot-standby/use-ha-whole-plc-block";
import { formatPlcDisplayName } from "@/app/pages/console/hooks/plc-display-name";
import { resolveSimulationSwitchState } from "@/app/pages/console/hooks/plc-master-runtime";
import { usePlcRuntime } from "@/app/pages/console/hooks/plc-runtime-provider";
import type { PlcSummary, PlcTone } from "@/app/pages/console/hooks/plc-status";
import { useProjectStore } from "@/app/pages/console/hooks/use-project-store";

const PILL_STYLES: Record<PlcSummary["tone"], string> = {
  none: "bg-muted text-muted-foreground hover:bg-muted/80",
  normal: "bg-show/10 text-show hover:bg-show/20",
  offline: "bg-warning/10 text-warning hover:bg-warning/20",
  warning: "bg-warning/10 text-warning hover:bg-warning/20",
  busy: "bg-primary/10 text-primary hover:bg-primary/20",
  failed: "bg-destructive/10 text-destructive hover:bg-destructive/20",
};

const DOT_STYLES: Record<PlcTone, string> = {
  normal: "bg-show",
  offline: "border-[1.5px] border-warning",
  warning: "bg-warning",
  busy: "bg-primary animate-pulse",
  failed: "bg-destructive",
};

const LABEL_STYLES: Record<PlcTone, string> = {
  normal: "text-show",
  offline: "text-warning",
  warning: "text-warning",
  busy: "text-primary",
  failed: "text-destructive",
};

/** 再多头部就排不下了，换成「正常的台数 / 总台数」 */
const MAX_DOTS = 8;

const SIMULATION_TEXT = { none: "", all: "仿真", some: "部分仿真" } as const;

const Dot = ({ tone }: { tone: PlcTone }) => (
  <span className={cn("size-2 shrink-0 rounded-full", DOT_STYLES[tone])} aria-hidden />
);

/** 一个圆点一台主控，再写明哪台有问题。各主控互不影响，不给一个总状态 */
export const SystemStatusPopover = () => {
  const [open, setOpen] = useState(false);
  const { plcs, motors } = useProjectStore();
  const { runtimes, summary, setSimulationAll, simulationSwitchPending } = usePlcRuntime();
  // 仿真开关属于「主控操作」：关掉仿真后 GO、点动会驱动真实设备
  const canOperateMaster = usePermissions().can("build.plc");
  const baseSwitchState = resolveSimulationSwitchState(runtimes, simulationSwitchPending, canOperateMaster);
  // 主备热备：仿真开关是整台 PLC 的操作，备机上不能切
  const haBlock = useHaWholePlcBlock();
  const switchState = haBlock ? { ...baseSwitchState, disabled: true, title: haBlock } : baseSwitchState;
  const simulation = SIMULATION_TEXT[summary.simulation];
  const modelCount = (plcId: number) => new Set(motors.flatMap((motor) =>
    motor.plcId === plcId && motor.controlledObjectId !== null ? [motor.controlledObjectId] : [])).size;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`主控：${[summary.label, simulation].filter(Boolean).join("，")}`}
          aria-expanded={open}
          className={cn(
            "inline-flex h-10 items-center gap-2 whitespace-nowrap rounded-md px-3 text-body-sm transition-colors",
            PILL_STYLES[summary.tone],
          )}
        >
          {summary.plcs.length > MAX_DOTS ? (
            <span className="font-mono tabular-nums">
              {summary.plcs.filter(({ tone }) => tone === "normal").length}/{summary.plcs.length}
            </span>
          ) : summary.plcs.length > 0 ? (
            <span className="flex items-center gap-1">
              {summary.plcs.map(({ plcId, tone }) => <Dot key={plcId} tone={tone} />)}
            </span>
          ) : null}
          <span>{summary.label}</span>
          {simulation ? <span>· {simulation}</span> : null}
        </button>
      </PopoverTrigger>

      <PopoverContent
        align="end"
        sideOffset={8}
        className="w-80 overflow-hidden rounded-lg border-0 bg-card p-0 shadow-[0_4px_24px_rgba(0,0,0,0.4)]"
      >
        <div className="flex items-center justify-between bg-muted px-4 py-2">
          <span className="text-body-md font-semibold text-foreground">主控</span>
          <button
            type="button"
            aria-label="关闭"
            onClick={() => setOpen(false)}
            className="rounded-sm p-1 text-muted-foreground transition-colors hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-col gap-2 bg-background p-2">
          {summary.plcs.length === 0 ? (
            <p className="px-2 py-2 text-body-sm text-muted-foreground">暂无主控，请先完成工程配置</p>
          ) : (
            <>
              <ul className="custom-scrollbar max-h-[min(31rem,60vh)] overflow-y-auto rounded-md bg-input-background">
                {summary.plcs.map(({ plcId, label, tone, simulation: simulating }) => (
                  <li key={plcId} className="flex min-h-10 items-center gap-2 px-3 text-body-sm">
                    <Dot tone={tone} />
                    <span className="text-foreground">{formatPlcDisplayName(plcs, plcId)}</span>
                    <span className="min-w-0 flex-1 truncate text-muted-foreground">{modelCount(plcId)} 台模型</span>
                    {simulating && tone !== "offline" ? <span className="shrink-0 text-secondary">仿真</span> : null}
                    <span className={cn("shrink-0", LABEL_STYLES[tone])}>{label}</span>
                  </li>
                ))}
              </ul>
              <div className="flex min-h-10 items-center justify-between gap-2 px-3" title={switchState.title}>
                <span className="text-body-sm text-foreground">仿真</span>
                <Switch
                  checked={switchState.checked}
                  disabled={switchState.disabled}
                  onCheckedChange={(checked) => {
                    void setSimulationAll(checked);
                  }}
                  aria-label="全部仿真"
                />
              </div>
            </>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
};
