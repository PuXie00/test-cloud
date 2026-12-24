import { Fragment } from "react";
import { ChevronDown, ChevronRight, CircleMinus, Clock3, TimerOff, Unplug } from "lucide-react";
import { TabBar } from "@/app/components/ics/tab-bar";
import { cn } from "@/app/components/ui/utils";
import { useSessionDisplayLengthUnit } from "@/app/project/display-length-unit-provider";
import { getCachedMotorModelConfig } from "../../../hooks/motor-config";
import { formatClockMs } from "../../operation-log/log-display";
import { AXIS_DETAIL_STALE_MS, type AxisDetailSample } from "./axis-detail-series";
import { formatReading, GROUP_METRICS, METRICS, metricUnit, readingAt, readIOSignals, TABS, type DetailViewData, type Group, type MetricKey } from "./axis-detail-metrics";

const SIGNAL_FIELDS = [
  { key: "ioInputState", label: "输入状态" }, { key: "ioOutputState", label: "输出状态" },
] as const;
const STATUS_FIELDS = [
  { key: "driveStatusWord", label: "驱动状态字" }, { key: "ethercatNetworkLinkState", label: "EtherCAT 状态" },
] as const;

function hexWord(value: number | undefined) {
  return value == null ? "—" : `0x${(value >>> 0).toString(16).toUpperCase().padStart(4, "0")}`;
}

function SourceStatus({ history, source, now, supported }: {
  history?: readonly AxisDetailSample[]; source: AxisDetailSample["source"]; now: number; supported: boolean;
}) {
  if (!supported) return <span title="该型号不支持单轴诊断" aria-label="该型号不支持单轴诊断" role="img" className="shrink-0 text-muted-foreground">
    <CircleMinus aria-hidden className="size-3" />
  </span>;
  const sample = history?.findLast(frame => frame.source === source);
  if (sample && !sample.reset && now - sample.at <= AXIS_DETAIL_STALE_MS) return null;
  const label = source === "base" ? "基础数据" : "诊断数据";
  const status = !sample ? `等待${label}` : sample.reset ? `${label}已中断` : `${label}已过期`;
  const Icon = !sample ? Clock3 : sample.reset ? Unplug : TimerOff;
  return <span title={status} aria-label={status} role="img" className={cn("shrink-0", sample ? "text-warning" : "text-muted-foreground")}>
    <Icon aria-hidden className="size-3" />
  </span>;
}

function SignalStates({ label, states }: { label: string; states: ReturnType<typeof readIOSignals>["states"] }) {
  return <div className="space-y-1">
    <div className="text-body-sm text-muted-foreground">{label}</div>
    <div className="flex flex-wrap gap-1">
      {states.map(({ name, active }) => {
        const status = active == null ? "暂无数据" : active ? "有信号" : "无信号";
        return <span key={name} title={status} aria-label={`${name} ${status}`}
          className={cn("inline-flex items-center gap-1 rounded-xs px-1.5 py-1",
            active ? "bg-primary/15 text-primary" : "bg-input-background text-muted-foreground")}>
          {active == null ? <span aria-hidden>—</span> :
            <span aria-hidden className={cn("size-1.5 rounded-full", active ? "bg-primary" : "border border-current")} />}
          {name}
        </span>;
      })}
    </div>
  </div>;
}

type Props = DetailViewData & {
  group: Group;
  onGroupChange: (group: Group) => void;
  onMetricChange: (key: MetricKey) => void;
  colorOf: (id: number) => string;
  expanded: boolean;
  ioAxis: number | null;
  onIOAxisChange: (id: number | null) => void;
};

export function AxisDetailReadings({ axes, samples, now, diagnosticIds, expanded, group, onGroupChange, onMetricChange, colorOf, ioAxis, onIOAxisChange }: Props) {
  const display = useSessionDisplayLengthUnit();
  const ioFields = expanded ? [...SIGNAL_FIELDS, ...STATUS_FIELDS] : SIGNAL_FIELDS;
  const metrics = group === "io" ? [] : GROUP_METRICS[group];
  const sources = group === "io" ? ["diagnostic" as const] : [...new Set(metrics.map(key => METRICS[key].source))];
  const header = "whitespace-nowrap px-1 py-1.5 text-right align-bottom font-medium";
  const cell = "whitespace-nowrap px-1 py-1.5 text-right font-mono text-mono-sm tabular-nums";
  const latest = axes.reduce((last, axis) => Math.max(last, samples.get(axis.id)?.at(-1)?.at ?? 0), 0);

  return <section className="min-w-0 rounded-md bg-muted p-2.5">
    <div className="mb-1 flex items-center justify-between gap-1">
      <h3 className="text-body-md font-semibold">实时读数</h3>
      {latest > 0 && <time title="最近收包时间" className="font-mono text-mono-sm tabular-nums text-muted-foreground">{formatClockMs(latest)}</time>}
    </div>
    <TabBar className={cn("mb-1 bg-card", expanded && "max-w-sm")} tabs={TABS} active={group} onChange={onGroupChange} />
    <div className="custom-scrollbar overflow-x-auto">
      <table aria-label={`${TABS.find(tab => tab.id === group)?.label}实时读数`} className="w-full border-separate border-spacing-0 text-body-sm">
        <thead className="text-muted-foreground"><tr><th className="px-1 py-1.5 text-left align-bottom font-medium">电机</th>
          {group === "io" ? ioFields.map(field => <th key={field.key} className={header}>{field.label}</th>) :
            metrics.map(key => <th key={key} className={header}>
              <button type="button" title={`查看${METRICS[key].label}趋势`} onClick={() => onMetricChange(key)}
                className="cursor-pointer rounded-xs hover:text-primary focus-visible:outline-ring">
                {expanded ? METRICS[key].label : METRICS[key].short}
                <small className="block font-mono text-[10px]">{metricUnit(key, display)}</small>
              </button>
            </th>)}
        </tr></thead>
        <tbody>
          {axes.map((axis, index) => {
            const history = samples.get(axis.id);
            const diagnostic = (key: string) => readingAt(history, key, "diagnostic", now);
            const showBits = group === "io" && axis.id === ioAxis;
            const attributes = group === "io" && axis.productModel
              ? getCachedMotorModelConfig(axis.productModel)?.stateAttributes : undefined;
            const signals = group === "io" ? SIGNAL_FIELDS.map(({ key, label }) => ({
              key, label, ...readIOSignals(key, diagnostic(key), attributes?.find(attr => attr.id === key)?.values),
            })) : [];
            const name = <><span className="inline-block size-1.5 shrink-0 rounded-full" style={{ backgroundColor: colorOf(axis.id) }} />
              <span className="shrink-0 font-mono text-mono-sm" title={axis.name}>#{axis.id}</span>
              {expanded && <span className="truncate max-w-60" title={axis.name}>{axis.name}</span>}
              {sources.map(source => <SourceStatus key={source} source={source} history={history} now={now}
                supported={source === "base" || diagnosticIds == null || diagnosticIds.has(axis.id)} />)}</>;
            return <Fragment key={axis.id}>
              <tr className={index % 2 ? "bg-card" : "bg-input-background"}>
                <th scope="row" className="px-1 py-1.5 text-left font-medium">
                  {group === "io" ? <button type="button" aria-label={`${showBits ? "收起" : "展开"}${axis.name} #${axis.id} 的 I/O 位状态`}
                    aria-expanded={showBits} onClick={() => onIOAxisChange(showBits ? null : axis.id)}
                    className="inline-flex max-w-full cursor-pointer items-center gap-1 text-left hover:text-primary">
                    {showBits ? <ChevronDown className="size-3 shrink-0" /> : <ChevronRight className="size-3 shrink-0" />}{name}
                  </button> : <span className="inline-flex items-center gap-1">{name}</span>}
                </th>
                {group === "io" ? <>
                  {signals.map(({ key, active, missing }) => <td key={key} className="px-1 py-1.5 text-right">
                    {active.length ? <div className="flex flex-wrap justify-end gap-y-0.5 text-primary">
                      {active.map((name, i) => <span key={name} className="whitespace-nowrap">
                        <span>{name}</span>{i < active.length - 1 && "、"}
                      </span>)}
                    </div> : <span className="text-muted-foreground">{missing ? "—" : "无"}</span>}
                  </td>)}
                  {expanded && STATUS_FIELDS.map(field =>
                    <td key={field.key} className={cell}>{hexWord(diagnostic(field.key))}</td>)}
                </> : metrics.map(key => {
                  const value = readingAt(history, key, METRICS[key].source, now);
                  return <td key={key} className={cell}>{value == null ? "—" : formatReading(key, value, display)}</td>;
                })}
              </tr>
              {showBits && <tr><td colSpan={ioFields.length + 1} className="bg-background px-2 py-2">
                <div className="space-y-2">
                  {!expanded && <dl className="grid grid-cols-[1fr_auto] gap-x-2 text-body-sm">{STATUS_FIELDS.map(field =>
                    <Fragment key={field.key}><dt className="text-muted-foreground">{field.label}</dt>
                      <dd className="font-mono text-mono-sm">{hexWord(diagnostic(field.key))}</dd></Fragment>)}</dl>}
                  {signals.map(({ key, label, states }) => <SignalStates key={key} label={label} states={states} />)}
                </div>
              </td></tr>}
            </Fragment>;
          })}
        </tbody>
      </table>
    </div>
  </section>;
}
