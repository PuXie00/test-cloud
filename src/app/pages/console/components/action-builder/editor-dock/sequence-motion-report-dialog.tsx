import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/app/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/app/components/ui/dialog";
import { cn } from "@/app/components/ui/utils";
import type { ResolvedActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import { useSessionDisplayLengthUnit } from "@/app/project/display-length-unit-provider";
import { formatLengthFamily, type DisplayLengthUnit } from "@/app/project/display-length-units";
import type { ControlledObject } from "../timeline/timeline-data";
import { virtualAxisLabel } from "../virtual-axis-edit";
import { buildSequenceMotionReport, type ReportAxis, type ReportLocation, type ReportRow } from "./sequence-motion-report";

type Props = {
  sequence: ActionSequenceConfig;
  resolved: ResolvedActionSequence | null;
  error: string | null;
  objects: readonly ControlledObject[];
  selectedIds: readonly number[];
  onClose: () => void;
  onLocate: (location: ReportLocation) => void;
};

const quantity = (value: number, row: ReportRow, display: DisplayLengthUnit) =>
  formatLengthFamily(value, row.unit, display, { canonicalPrecision: 2 });
const cell = "border-b border-border/60 px-3 py-1.5 text-left whitespace-nowrap";
const scopeButton = "rounded px-2.5 py-1 text-body-sm text-muted-foreground hover:bg-accent aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-sm";

function TimeLink({ location, onLocate }: { location: ReportLocation; onLocate: Props["onLocate"] }) {
  return (
    <button type="button" className="rounded-sm font-mono text-primary hover:underline focus-visible:outline"
      onClick={() => onLocate(location)}>
      {Number((location.atMs / 1000).toFixed(6))}
    </button>
  );
}

function MetricTable({ axes, overview, onLocate }: {
  axes: ReportAxis[]; overview: boolean; onLocate: Props["onLocate"];
}) {
  const display = useSessionDisplayLengthUnit();
  const columns = ["校验项目", "发生时间（s）", "计算值", "对应限值"];
  if (overview) columns.push("来源模型");

  return (
    <table className="w-full border-separate border-spacing-0 text-body-sm tabular-nums">
      <thead className="sticky top-0 z-10 bg-muted text-muted-foreground">
        <tr>{columns.map(label => <th key={label} scope="col" className={cn(cell, "h-9 font-medium")}>{label}</th>)}</tr>
      </thead>
      {axes.map(axis => (
        <tbody key={axis.axis + axis.label}>
          <tr>
            <th scope="rowgroup" colSpan={columns.length} className="border-b border-border bg-muted/55 px-3 py-1.5 text-left font-semibold">
              {virtualAxisLabel(axis.axis)} · {axis.label}
            </th>
          </tr>
          {axis.status === "uncontrolled" || axis.status === "no-data" ? (
            <tr><td className={cn(cell, "text-muted-foreground")} colSpan={columns.length}>
              {axis.status === "uncontrolled" ? "未控制" : "无运动数据"}
            </td></tr>
          ) : axis.rows.map(row => (
            <tr key={row.key} className={cn("hover:bg-muted/30", row.exceeded && "bg-warning-surface text-warning")}>
              <th scope="row" className={cn(cell, "font-normal")}>{row.label}</th>
              <td className={cell}>{row.location ? <TimeLink location={row.location} onLocate={onLocate} /> :
                axis.status === "single-pose" && row.value === null ? "无运动区间" : "—"}</td>
              <td className={cell}>
                {row.value === null ? "—" :
                  (axis.status === "incomplete" ? "已知 " : "") + quantity(row.value, row, display)}
                {row.exceeded && <span className="ml-2 font-medium">超限</span>}
              </td>
              <td className={cell}>{overview && row.value === null ? "—" : row.limit === null ? "未配置" :
                (row.key === "min" ? "≥ " : "≤ ") + quantity(row.limit, row, display)}</td>
              {overview && <td className={cn(cell, "max-w-48 truncate")} title={row.value !== null ? row.modelName : undefined}>
                {row.value !== null ? row.modelName : "—"}
              </td>}
            </tr>
          ))}
          {axis.status === "incomplete" && <tr><td colSpan={columns.length} className={cn(cell, "text-warning")}>
            此轴未完整校验{axis.fault && <> · <TimeLink location={axis.fault} onLocate={onLocate} /></>}
          </td></tr>}
        </tbody>
      ))}
    </table>
  );
}

export function SequenceMotionReportDialog({ sequence, resolved, error, objects, selectedIds, onClose, onLocate }: Props) {
  const [all, setAll] = useState(selectedIds.length === 0);
  const [modelId, setModelId] = useState<number | null>(null);
  const navRef = useRef<HTMLElement>(null);
  const report = useMemo(
    () => resolved && buildSequenceMotionReport(sequence, resolved, objects, all ? null : selectedIds),
    [sequence, resolved, objects, all, selectedIds],
  );
  const models = report?.models ?? [];
  const modelIndex = models.findIndex(model => model.id === modelId);
  const model = models[modelIndex];
  const axes = model?.axes ?? report?.overview ?? [];
  const notices = model ? (model.message ? [model] : []) : models.filter(item => item.message);
  const pageIndex = modelIndex + 1;
  const pageCount = models.length + 1;
  const exceededCount = model?.exceededCount ?? report?.exceededCount;
  const incomplete = model?.incomplete ?? report?.incomplete;
  const pages = [{ id: null, name: "总览", exceededCount: 0 }, ...models];

  useEffect(() => {
    navRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: "nearest" });
  }, [pageIndex]);

  function changeScope(nextAll: boolean) {
    setAll(nextAll);
    setModelId(null);
  }
  function locate(location: ReportLocation) {
    onLocate(location);
    onClose();
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="flex h-[min(86vh,44rem)] w-[min(96vw,64rem)] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none">
        <DialogHeader className="flex-row flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border bg-muted/50 py-3 pr-12 pl-4 text-left">
          <div className="min-w-0">
            <DialogTitle>整体校验</DialogTitle>
            <DialogDescription className="mt-1 truncate text-body-sm">{sequence.name} · 编程速度 100%</DialogDescription>
          </div>
          {selectedIds.length > 0 && <div role="group" aria-label="查看范围" className="flex shrink-0 rounded-md border border-border bg-muted p-0.5">
            <button type="button" className={scopeButton} aria-pressed={!all} onClick={() => changeScope(false)}>已选模型</button>
            <button type="button" className={scopeButton} aria-pressed={all} onClick={() => changeScope(true)}>整个序列</button>
          </div>}
        </DialogHeader>

        <div className="flex min-h-0 flex-1 gap-2 p-2 sm:gap-4 sm:p-4">
          <nav ref={navRef} aria-label="校验视图" className="custom-scrollbar flex w-[clamp(6rem,23%,13rem)] shrink-0 flex-col gap-1 overflow-y-auto rounded-md border border-border bg-muted/25 p-1.5">
            {pages.map((page, index) => (
              <button key={page.id ?? "overview"} type="button" aria-current={index === pageIndex ? "page" : undefined}
                aria-label={page.name} aria-description={page.exceededCount > 0 ? page.exceededCount + " 项超限" : undefined}
                title={page.name} onClick={() => setModelId(page.id)}
                className="flex w-full shrink-0 items-center justify-between gap-1 rounded px-2 py-2 text-left text-body-sm hover:bg-accent aria-[current=page]:bg-primary aria-[current=page]:font-medium aria-[current=page]:text-primary-foreground sm:px-3">
                <span className="truncate">{page.name}</span>
                {page.exceededCount > 0 && <span aria-hidden="true" className="shrink-0 rounded bg-warning-surface px-1.5 font-mono text-xs"
                  title={page.exceededCount + " 项超限"}>{page.exceededCount}</span>}
              </button>
            ))}
          </nav>

          <section aria-label="校验明细" className="flex min-h-0 min-w-0 flex-1 flex-col rounded-md border border-border bg-card">
            <h3 className="shrink-0 truncate border-b border-border px-3 py-2 font-semibold" title={model?.name}>{model?.name ?? "总览"}</h3>
            <div key={model?.id ?? "overview"} className="custom-scrollbar min-h-0 flex-1 overflow-auto">
              {error && <p role="alert" className="px-3 py-2 text-warning">未完整校验 · {error}</p>}
              {report && models.length === 0 && <p className="px-3 py-4 text-body-sm text-muted-foreground">
                {all ? "此序列没有参与模型" : "选中的模型未参与此序列"}
              </p>}
              {notices.map(item => <p key={item.id} className="px-3 py-2 text-body-sm text-muted-foreground">
                {model ? item.message : item.name + " · " + item.message}
              </p>)}
              {axes.length > 0 && <MetricTable axes={axes} overview={!model} onLocate={locate} />}
            </div>
          </section>
        </div>

        <footer className="grid min-h-12 shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-2 border-t border-border bg-muted/40 px-3 py-1.5 sm:px-4">
          <span className={cn("text-body-sm tabular-nums", exceededCount ? "text-warning" : "text-muted-foreground")}>
            异常数量：{exceededCount ?? "—"}{incomplete && <span className="text-warning"> · 未完整校验</span>}
          </span>
          <div className="flex items-center gap-2">
            <Button type="button" variant="ghost" size="icon" aria-label="上一页" className="size-7" disabled={pageIndex === 0}
              onClick={() => setModelId(pages[pageIndex - 1]!.id)}><ChevronLeft /></Button>
            <span aria-live="polite" className="min-w-10 text-center font-mono text-body-sm tabular-nums">{pageIndex + 1} / {pageCount}</span>
            <Button type="button" variant="ghost" size="icon" aria-label="下一页" className="size-7" disabled={pageIndex + 1 >= pageCount}
              onClick={() => setModelId(pages[pageIndex + 1]!.id)}><ChevronRight /></Button>
          </div>
        </footer>
      </DialogContent>
    </Dialog>
  );
}
