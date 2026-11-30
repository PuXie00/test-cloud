import { Fragment, useMemo, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/app/components/ui/dialog";
import { useSessionDisplayLengthUnit } from "@/app/project/display-length-unit-provider";
import { formatLengthFamily, type DisplayLengthUnit } from "@/app/project/display-length-units";
import type { ResolvedActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import type { MotionOccurrence } from "@/app/project/action-sequence/sequence-motion-extrema";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import type { ControlledObject } from "../timeline/timeline-data";
import { buildSequenceMotionReport, type ReportLocation, type ReportRow } from "./sequence-motion-report";

type Props = {
  sequence: ActionSequenceConfig;
  resolved: ResolvedActionSequence | null;
  error: string | null;
  objects: readonly ControlledObject[];
  selectedIds: readonly number[];
  onClose: () => void;
  onLocate: (location: ReportLocation) => void;
};

const seconds = (ms: number) => String(Number((ms / 1000).toFixed(6)));
const timeText = ({ startMs, endMs }: MotionOccurrence) =>
  startMs === endMs ? seconds(startMs) : seconds(startMs) + "～" + seconds(endMs);
const quantity = (value: number, row: ReportRow, display: DisplayLengthUnit) =>
  formatLengthFamily(value, row.unit, display, { canonicalPrecision: 2 });
const cell = "border-b border-border/50 px-3 py-1.5 text-left tabular-nums";
const timeButton = "rounded text-left font-mono text-primary hover:underline focus-visible:outline";
const scopeButton = "rounded px-3 py-1 text-body-sm hover:bg-accent aria-pressed:bg-primary aria-pressed:text-primary-foreground";

function Times({ times, whole, onTime }: {
  times: MotionOccurrence[]; whole: boolean; onTime: (when: MotionOccurrence) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!times.length) return <>—</>;
  return <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
    {(expanded ? times : times.slice(0, 1)).map((when, index) => (
      <button key={index} type="button" className={timeButton} onClick={() => onTime(when)}>
        {whole ? "全程 " : ""}{timeText(when)}
      </button>
    ))}
    {times.length > 1 && <button type="button" className="text-xs text-muted-foreground hover:underline"
      aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? "收起" : "另有 " + (times.length - 1) + " 处"}
    </button>}
  </div>;
}

export function SequenceMotionReportDialog({ sequence, resolved, error, objects, selectedIds, onClose, onLocate }: Props) {
  const [all, setAll] = useState(selectedIds.length === 0);
  const [collapsed, setCollapsed] = useState<Set<number>>(() => new Set());
  const display = useSessionDisplayLengthUnit();
  const report = useMemo(() => resolved && buildSequenceMotionReport(sequence, resolved, objects, all ? null : selectedIds),
    [sequence, resolved, objects, all, selectedIds]);
  const locate = (objectId: number, metricLabel: string, when: MotionOccurrence) => {
    onLocate({ objectId, metricLabel, atMs: when.startMs, sourceId: when.sourceId });
    onClose();
  };
  function toggle(id: number) {
    setCollapsed(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="flex max-h-[85vh] w-[min(94vw,58rem)] max-w-none flex-col gap-3 overflow-hidden sm:max-w-none">
      <DialogHeader>
        <DialogTitle>整体校验</DialogTitle>
        <DialogDescription>{sequence.name} · 编程速度 100%</DialogDescription>
      </DialogHeader>
      {selectedIds.length > 0 && <div className="flex gap-1" aria-label="查看范围">
        <button type="button" className={scopeButton} aria-pressed={!all} onClick={() => setAll(false)}>已选模型</button>
        <button type="button" className={scopeButton} aria-pressed={all} onClick={() => setAll(true)}>整个序列</button>
      </div>}
      {error && <p role="alert" className="text-warning">未完整校验 · {error}</p>}
      {report?.models.length === 0 && <p className="text-muted-foreground">{all ? "此序列没有参与模型" : "选中的模型未参与此序列"}</p>}
      {report && report.models.length > 1 && report.leaders.length > 0 && (
        <div className="flex flex-wrap gap-2" aria-label="各运动最大速度">
          {report.leaders.map(leader => <div key={leader.label} className="rounded border border-border px-2 py-1 text-body-sm">
            最快{leader.label}　{leader.incomplete ? <span className="text-warning">未完整校验</span> :
              <><strong>{quantity(leader.row.value!, leader.row, display)}</strong> · {leader.model} ·{" "}
                <button type="button" className={timeButton}
                  onClick={() => locate(leader.objectId, leader.label + "最大速度", leader.row.times[0]!)}>
                  {timeText(leader.row.times[0]!)} s
                </button></>}
          </div>)}
        </div>
      )}
      {report && report.models.length > 0 && <div className="custom-scrollbar min-h-0 overflow-auto rounded border border-border">
        <table className="w-full border-separate border-spacing-0 text-body-sm">
          <thead className="sticky top-0 z-20 bg-muted text-muted-foreground">
            <tr>{["运动", "指标", "最大值", "发生时间（s）", "对应限值"].map(label =>
              <th key={label} scope="col" className={cell + " h-9 whitespace-nowrap font-medium"}>{label}</th>)}</tr>
          </thead>
          {report.models.map(model => <tbody key={model.id}>
            <tr><th colSpan={5} scope="rowgroup" className="sticky top-9 z-10 bg-muted px-2 py-1 text-left">
              <button type="button" aria-expanded={!collapsed.has(model.id)} className="flex items-center gap-1 py-1"
                onClick={() => toggle(model.id)}>
                {collapsed.has(model.id) ? <ChevronRight size={15} /> : <ChevronDown size={15} />}{model.name}
              </button>
            </th></tr>
            {!collapsed.has(model.id) && <>
              {model.message && <tr><td colSpan={5} className={cell}>{model.message}</td></tr>}
              {model.axes.map(axis => <Fragment key={axis.axis}>
                {axis.status === "uncontrolled" ? <tr><th scope="row" className={cell}>{axis.label}</th>
                  <td colSpan={4} className={cell + " text-muted-foreground"}>未控制</td></tr> :
                  axis.rows.map((row, index) => <tr key={row.key} className={row.exceeded ? "bg-warning-surface text-warning" : ""}>
                    {index === 0 && <th rowSpan={axis.rows.length} className={cell + " align-top font-medium"}>{axis.label}</th>}
                    <th scope="row" className={cell + " font-normal"}>{row.label}</th>
                    <td className={cell}>{row.value === null ? "—" :
                      (axis.status === "incomplete" ? "已知 " : "") + quantity(row.value, row, display)}{row.exceeded && " · 超限"}</td>
                    <td className={cell}>
                      {axis.status === "single-pose" && row.value === null ? "无运动区间" :
                        <Times times={row.times} whole={row.value === 0 && row.key === "speed" && row.times.length === 1 &&
                          row.times[0]!.startMs === 0 && row.times[0]!.endMs === report.totalMs}
                          onTime={when => locate(model.id, axis.label + row.label, when)} />}
                    </td>
                    <td className={cell}>{row.limit === null ? "未配置" :
                      (row.key === "min" ? "≥ " : "≤ ") + quantity(row.limit, row, display)}</td>
                  </tr>)}
                {axis.status === "incomplete" && <tr><td colSpan={5} className={cell + " text-warning"}>
                  {axis.label} · 未完整校验　<Times times={axis.faults} whole={false}
                    onTime={when => locate(model.id, axis.label + "未完整校验", when)} />
                </td></tr>}
              </Fragment>)}
            </>}
          </tbody>)}
        </table>
      </div>}
    </DialogContent>
  </Dialog>;
}
