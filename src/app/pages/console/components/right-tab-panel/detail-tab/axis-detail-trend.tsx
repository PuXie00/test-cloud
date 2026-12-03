import { useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Radio } from "lucide-react";
import { cn } from "@/app/components/ui/utils";
import { useSessionDisplayLengthUnit } from "@/app/project/display-length-unit-provider";
import { formatClock, formatClockMs } from "../../operation-log/log-display";
import { AXIS_DETAIL_WINDOW_MS, axisDetailFreshnessMs, type AxisDetailSample } from "./axis-detail-series";
import { formatReading, METRICS, metricUnit, sampleAt, type DetailViewData, type MetricKey } from "./axis-detail-metrics";

type Point = { at: number; value: number; move: boolean };
const ticks = [0, .25, .5, .75, 1] as const;

function fieldPoints(
  samples: readonly AxisDetailSample[], metric: MetricKey, start: number, end: number, maxGap: number,
) {
  const points: Point[] = [];
  let lastAt = -Infinity;
  for (const sample of samples) {
    if (sample.at < start || sample.at > end || sample.source !== METRICS[metric].source) continue;
    if (sample.reset) {
      lastAt = -Infinity;
      continue;
    }
    const value = sample.values[metric];
    if (!Number.isFinite(value)) continue;
    points.push({ at: sample.at, value, move: sample.at - lastAt > maxGap });
    lastAt = sample.at;
  }
  return points;
}

type Props = DetailViewData & {
  metric: MetricKey;
  onMetricChange: (key: MetricKey) => void;
  colorOf: (id: number) => string;
  expanded: boolean;
};

export function AxisDetailTrend({ axes, samples, now, diagnosticIds, metric, onMetricChange, colorOf, expanded }: Props) {
  const display = useSessionDisplayLengthUnit();
  const [cursor, setCursor] = useState<number | null>(null);
  const touchStartCursor = useRef<number | null>(null);
  const touchCursor = useRef(false);
  const start = now - AXIS_DETAIL_WINDOW_MS;
  const at = cursor != null && cursor >= start && cursor <= now ? cursor : now;
  const activeCursor = at !== now;
  const { series, low, high, hasPoints } = useMemo(() => {
    const maxGap = axisDetailFreshnessMs(METRICS[metric].source, axes.length);
    let min = Infinity;
    let max = -Infinity;
    const series = axes.map(axis => {
      const points = fieldPoints(samples.get(axis.id) ?? [], metric, start, now, maxGap);
      for (const point of points) {
        min = Math.min(min, point.value);
        max = Math.max(max, point.value);
      }
      return { axis, points };
    });
    const hasPoints = min !== Infinity;
    if (!hasPoints) return { series, low: 0, high: 1, hasPoints };
    const pad = Math.max((max - min) * .08, 10 ** -METRICS[metric].precision);
    return { series, low: min - pad, high: max + pad, hasPoints };
  }, [axes, samples, metric, start, now]);

  const x = (t: number) => 100 * (t - start) / AXIS_DETAIL_WINDOW_MS;
  const plotPaths = useMemo(() => series.map(({axis, points}) => ({
    id: axis.id,
    // A zero-length round-capped segment makes the first sample visible before the next packet.
    path: points.map(p => {
      const xx = (100 * (p.at - start) / AXIS_DETAIL_WINDOW_MS).toFixed(3);
      const yy = (100 * (high - p.value) / (high - low)).toFixed(3);
      return p.move ? `M${xx},${yy}l0,0` : `L${xx},${yy}`;
    }).join(""),
  })), [series, start, high, low]);
  const unit = metricUnit(metric, display);
  const source = METRICS[metric].source;
  const unsupported = source === "diagnostic" && diagnosticIds && axes.every(axis => !diagnosticIds.has(axis.id));
  const cursorSamples = axes.map(axis => sampleAt(samples.get(axis.id), metric, source, at, axes.length));
  const setPointer = (event: PointerEvent<SVGSVGElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    if (bounds.width <= 0) return;
    touchCursor.current = event.pointerType === "touch";
    const fraction = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
    setCursor(start + Math.round(fraction * AXIS_DETAIL_WINDOW_MS));
  };
  const setKey = (event: KeyboardEvent<SVGSVGElement>) => {
    const keys: Partial<Record<string, number>> = { ArrowLeft: at - 500, ArrowRight: at + 500, Home: start, End: now };
    const target = keys[event.key];
    if (target == null) return;
    touchCursor.current = false;
    event.preventDefault();
    setCursor(Math.max(start, Math.min(now, target)));
  };

  return (
    <section className="min-w-0 space-y-2 rounded-md bg-muted p-2.5">
      <div className="flex min-h-7 items-center justify-between gap-2 any-pointer-coarse:min-h-10">
        <h3 className="text-body-md font-semibold">趋势对比</h3>
        <div className="flex items-center gap-2">
          {activeCursor && <button type="button" title="返回实时读数" aria-label="返回实时读数"
            className="inline-flex min-h-7 items-center gap-1 rounded-sm bg-input-background px-2 text-body-sm hover:bg-accent any-pointer-coarse:min-h-10"
            onClick={() => setCursor(null)}><Radio className="size-3.5" aria-hidden />实时</button>}
          <span className="text-body-sm text-muted-foreground">近 30 秒</span>
        </div>
      </div>
      <select aria-label="趋势指标" value={metric} onChange={event => onMetricChange(event.target.value as MetricKey)}
        className="max-w-full rounded-sm border border-border bg-input-background px-2 py-1 text-body-sm focus-visible:outline-ring">
        {(Object.keys(METRICS) as MetricKey[]).map(key => {
          const labelUnit = metricUnit(key, display);
          return <option key={key} value={key}>{METRICS[key].label}{labelUnit && ` (${labelUnit})`}</option>;
        })}
      </select>
      <div className={cn(expanded && "sm:grid sm:grid-cols-[minmax(0,1fr)_11rem] sm:items-start sm:gap-3")}>
        <div className="rounded-sm bg-input-background p-2">
          <div className="flex min-w-0 gap-1">
            {hasPoints && <div className="flex shrink-0 flex-col justify-between text-right font-mono text-[10px] tabular-nums text-muted-foreground">
              {[high, (high + low) / 2, low].map((value, i) => <span key={i}>{formatReading(metric, value, display)}</span>)}
            </div>}
            <div className={cn("relative min-w-0 flex-1", expanded ? "h-52" : "h-28")}>
              <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="slider" tabIndex={0}
                aria-label="趋势时间游标" aria-valuemin={0} aria-valuemax={30}
                aria-valuenow={Math.round((at - start) / 1000)} aria-valuetext={formatClockMs(at)}
                onPointerMove={event => {
                  if (event.pointerType !== "touch" || event.isPrimary) setPointer(event);
                }}
                onPointerDown={event => {
                  if (event.pointerType === "touch") {
                    if (!event.isPrimary) return;
                    touchStartCursor.current = cursor;
                    event.currentTarget.setPointerCapture?.(event.pointerId);
                  }
                  setPointer(event);
                }}
                onPointerCancel={event => {
                  if (event.pointerType === "touch" && event.isPrimary) setCursor(touchStartCursor.current);
                }}
                onPointerLeave={event => { if (event.pointerType !== "touch") setCursor(null); }}
                onKeyDown={setKey}
                onBlur={() => { if (!touchCursor.current) setCursor(null); }}
                className="h-full w-full cursor-crosshair touch-pan-y rounded-xs outline-none focus-visible:ring-1 focus-visible:ring-ring">
                {ticks.map(tick => <g key={tick} stroke="var(--border)" strokeOpacity={.65}>
                  <line x1={tick * 100} x2={tick * 100} y1={0} y2={100} strokeDasharray="2 4" vectorEffect="non-scaling-stroke" />
                  <line x1={0} x2={100} y1={tick * 100} y2={tick * 100} vectorEffect="non-scaling-stroke" />
                </g>)}
                {plotPaths.map(({id, path}) => path && <path key={id} aria-label={`${METRICS[metric].label} · 电机 ${id}`}
                  d={path} fill="none" stroke={colorOf(id)} strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />)}
                {activeCursor && <line x1={x(at)} x2={x(at)} y1={0} y2={100} stroke="var(--foreground)" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />}
                {activeCursor && cursorSamples.map((sample, i) => {
                  if (!sample || sample.at < start) return null;
                  const pointY = 100 * (high - sample.values[metric]) / (high - low);
                  return <line key={axes[i].id} x1={x(sample.at)} x2={x(sample.at)} y1={pointY} y2={pointY}
                    stroke={colorOf(axes[i].id)} strokeWidth={5} strokeLinecap="round" vectorEffect="non-scaling-stroke" />;
                })}
              </svg>
              {!hasPoints && <span className="pointer-events-none absolute inset-0 grid place-items-center text-body-sm text-muted-foreground">
                {unsupported ? "所选电机不支持单轴诊断" : "暂无采样"}
              </span>}
            </div>
          </div>
          <div className="mt-1 flex justify-between gap-1 font-mono text-[10px] tabular-nums text-muted-foreground">
            {[start, now - AXIS_DETAIL_WINDOW_MS / 2, now].map(t => <span key={t}>{formatClock(t)}</span>)}
          </div>
        </div>
        <div className={cn("mt-2", expanded && "rounded-sm bg-input-background px-2 py-2 sm:mt-0")}>
          {(expanded || activeCursor) && <div className="mb-1.5 flex justify-between text-body-sm text-muted-foreground">
            <span title="取游标时刻及之前最近的有效采样">{activeCursor ? "游标读数" : "当前读数"}</span><span className="font-mono text-mono-sm">{formatClockMs(at)}</span>
          </div>}
          <ul className={cn("m-0 grid list-none gap-x-2 gap-y-1 p-0", expanded || activeCursor ? "grid-cols-1" : "grid-cols-2")}>
            {axes.map((axis, index) => {
              const sample = cursorSamples[index];
              return <li key={axis.id} className="flex min-w-0 items-center gap-1 text-body-sm">
                <span className="h-0.5 w-3 shrink-0" style={{ background: colorOf(axis.id) }} />
                <span className="shrink-0 font-mono text-mono-sm">#{axis.id}</span>
                <span className="truncate" title={axis.name}>{axis.name}</span>
                {(expanded || activeCursor) && <span className="ml-auto whitespace-nowrap font-mono text-mono-sm tabular-nums"
                  title={sample ? `采样时间 ${formatClockMs(sample.at)}` : "无有效采样"}>
                  {sample == null ? "—" : `${formatReading(metric, sample.values[metric], display)} ${unit}`}
                </span>}
              </li>;
            })}
          </ul>
        </div>
      </div>
    </section>
  );
}
