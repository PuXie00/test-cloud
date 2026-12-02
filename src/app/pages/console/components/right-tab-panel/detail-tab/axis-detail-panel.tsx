import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Maximize2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/app/components/ui/dialog";
import { AxisDetailReadings } from "./axis-detail-readings";
import { AxisDetailTrend } from "./axis-detail-trend";
import type { DetailViewData, Group, MetricKey } from "./axis-detail-metrics";

const PALETTE = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--show)", "var(--chart-4)", "var(--chart-5)"];

// Keep existing axes in their color slots when another axis is added, removed or reordered.
function useAxisColors(axes: DetailViewData["axes"]) {
  const previous = useRef<ReadonlyMap<number, number>>(new Map());
  const slots = useMemo(() => {
    const next = new Map<number, number>();
    for (const axis of axes) {
      const slot = previous.current.get(axis.id);
      if (slot != null) next.set(axis.id, slot);
    }
    const occupied = new Set(next.values());
    let free = 0;
    for (const axis of axes) {
      if (next.has(axis.id)) continue;
      while (occupied.has(free)) free++;
      next.set(axis.id, free++);
    }
    return next;
  }, [axes]);
  useLayoutEffect(() => { previous.current = slots; }, [slots]);
  return (id: number) => {
    const slot = slots.get(id) ?? 0;
    return PALETTE[slot] ?? `oklch(from var(--chart-2) l c ${Math.round(slot * 137.5) % 360})`;
  };
}

export function AxisDetailPanel({ axes, samples, now, diagnosticIds }: DetailViewData) {
  const [metric, setMetric] = useState<MetricKey>("motorPhaseCurrent");
  const [group, setGroup] = useState<Group>("electrical");
  const [ioAxis, setIOAxis] = useState<number | null>(null);
  const colorOf = useAxisColors(axes);
  const shared = { axes, samples, now, diagnosticIds, colorOf, onMetricChange: setMetric };
  const count = `已选 ${axes.length} 台电机`;
  const body = (expanded: boolean) => <>
    <AxisDetailTrend {...shared} expanded={expanded} metric={metric} />
    <AxisDetailReadings {...shared} expanded={expanded} group={group} onGroupChange={setGroup}
      ioAxis={ioAxis} onIOAxisChange={setIOAxis} />
  </>;

  if (!axes.length) return null;
  return <Dialog>
    <section className="space-y-2 p-2">
      <header className="flex items-center justify-between gap-2 px-1 py-1">
        <div><h2 className="text-body-md font-semibold">监控详情</h2>
          <p className="text-body-sm text-muted-foreground">{count}</p></div>
        <DialogTrigger asChild>
          <button type="button" aria-label="在弹窗中查看监控详情" title="在弹窗中查看监控详情"
            className="grid size-8 place-items-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
            <Maximize2 className="size-4" aria-hidden />
          </button>
        </DialogTrigger>
      </header>
      {body(false)}
    </section>
    <DialogContent className="flex max-h-[calc(100dvh-2rem)] w-[min(68rem,calc(100vw-2rem))] flex-col gap-0 overflow-hidden border-0 bg-card p-0 sm:max-w-none">
      <DialogHeader className="shrink-0 gap-1 bg-muted px-4 py-3 text-left">
        <DialogTitle className="text-heading-lg">监控详情</DialogTitle>
        <DialogDescription className="text-body-sm">{count}</DialogDescription>
      </DialogHeader>
      <div className="custom-scrollbar min-h-0 space-y-3 overflow-auto bg-background p-3 sm:p-4">{body(true)}</div>
    </DialogContent>
  </Dialog>;
}
