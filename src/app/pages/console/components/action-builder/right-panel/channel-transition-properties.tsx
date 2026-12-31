import { useContext, useMemo } from "react";
import { AlertTriangle, ArrowRight, Check, Hourglass } from "lucide-react";
import { UnitAwareNumericInput } from "@/app/components/ics/unit-aware-numeric-input";
import { cn } from "@/app/components/ui/utils";
import type { ResolvedActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import type { ActionSequenceConfig, MotionSegmentSettings, TimelineBlock } from "@/app/project/action-sequence/types";
import { useSessionDisplayLengthUnit } from "@/app/project/display-length-unit-provider";
import { getDisplayLengthFamilyUnit } from "@/app/project/display-length-units";
import { SelectionContext } from "../../../hooks/selection-context";
import { defaultChannelInterval, type ChannelTransitionDraft } from "../channel-transition-draft";
import { formatQuantity, formatQuantityValue } from "../motion-profile/quantity-format";
import { formatDurationSeconds, msToSeconds, secondsToMs } from "../timeline/timeline-data";
import { useActionBuilder } from "../use-action-builder";
import { getVirtualAxisCanonicalUnit } from "../virtual-axis-display";
import { hasMotorlessMotion, transitionFastestPlan, transitionModelRows, type TransitionModelRow } from "./channel-transition-overview";
import { SegmentPanel } from "./segment-panel";
import { uniformDurationWrites } from "./segment-retime";
import { PropertiesShell } from "./sequence-properties-panel";

type ChannelTransitionPropertiesProps = {
  sequence: ActionSequenceConfig;
  resolved: ResolvedActionSequence;
  objectId?: number;
  onReplaceBlock: (block: TimelineBlock) => void;
  onUpdateSegment: (fromRef: string, toRef: string, settings: MotionSegmentSettings) => void;
};

const entryName = (entry: ChannelTransitionDraft["entries"][number] | undefined) =>
  entry ? (entry.reverse ? `${entry.source.name} · 反向` : entry.source.name) : "";

// 列宽：模型名自适应，行程、峰值 / 上限用等宽数字右对齐，最后是状态图标。
// 状态列依次显示超限、决定最短时长（沙漏）、正常，沙漏不占名称列，「升降摆动架-01」这类名字能完整显示。
// 字号和文字颜色不要一起交给 cn：tailwind-merge 会把自定义的 text-body-sm 当成颜色类合并掉。
const COLUMNS = "grid grid-cols-[minmax(0,1fr)_4rem_6.5rem_1rem] items-center gap-1";

/** ms 为 null 时按钮留着、不能点，title 说原因 */
const ReferenceButton = ({ label, ms, pressed = false, title, onClick }: {
  label: string; ms: number | null; pressed?: boolean; title?: string; onClick?: () => void;
}) => (
  <button type="button" aria-pressed={pressed} aria-label={`${label} ${ms === null ? "—" : formatDurationSeconds(ms)}`}
    title={title} disabled={ms === null} onClick={onClick}
    className={`h-8 min-w-0 truncate rounded-md px-2 text-body-sm disabled:opacity-50 [@media(pointer:coarse)]:h-10 ${
      pressed ? "bg-accent text-primary" : "bg-input-background text-foreground enabled:hover:bg-accent"}`}>
    {label} <span className="font-mono tabular-nums">{ms === null ? "—" : formatDurationSeconds(ms)}</span>
  </button>
);

/**
 * 通道里的一段过渡（序列库双选两条时只有这一段）：时长和参考时长作用于整段（所有模型同时到位），
 * 总览逐台列出行程、峰值速度和上限，标出决定最短时长的模型；点一行再看它的曲线。
 */
export const ChannelTransitionProperties = ({
  sequence, resolved, objectId, onReplaceBlock, onUpdateSegment,
}: ChannelTransitionPropertiesProps) => {
  const {
    getTimelineObject, channelTransitionDraft: channel, handleRetimeSegmentCurves, handleResetChannelTransition,
    handleSelectChannelTransition, handleObjectsFollow,
  } = useActionBuilder();
  const replaceSelection = useContext(SelectionContext)?.replaceSelection;
  const display = useSessionDisplayLengthUnit();
  const interval = channel?.intervals[channel.index];
  const entries = channel?.entries;
  const pair = channel?.pair;
  const index = channel?.index;
  const from = entries?.[index ?? 0];
  const to = entries?.[(index ?? 0) + 1];
  const objectIds = useMemo(
    () => interval?.objects.map((item) => item.objectId) ?? resolved.segments.map((segment) => segment.objectId),
    [interval, resolved],
  );
  const rows = useMemo(() => transitionModelRows(resolved, objectIds, getTimelineObject), [resolved, objectIds, getTimelineObject]);
  const fastest = useMemo(() => transitionFastestPlan(resolved, getTimelineObject), [resolved, getTimelineObject]);
  const motorless = useMemo(() => hasMotorlessMotion(resolved, getTimelineObject), [resolved, getTimelineObject]);
  // 与「恢复默认」一致（通道里也与按 C 运行时一致）：后一条设了默认过渡速度时用它，否则用搭建里的默认速度
  const defaultMs = useMemo(() => {
    if (!entries || index === undefined || !entries[index + 1]) return null;
    try {
      return defaultChannelInterval({ entries, pair, index }, getTimelineObject).durationMs;
    } catch {
      return null;
    }
  }, [entries, pair, index, getTimelineObject]);
  const durationMs = resolved.totalMs;
  const segment = resolved.segments.find((item) => item.objectId === objectId);
  const object = objectId !== undefined ? getTimelineObject(objectId) : undefined;

  const pick = (id: number) => {
    if (!channel) return;
    handleSelectChannelTransition(channel.index, id);
    handleObjectsFollow?.([id]);
    replaceSelection?.([id]);
  };
  const retime = (nextMs: number) => {
    if (!(nextMs > 0) || nextMs === durationMs) return;
    const writes = uniformDurationWrites(resolved.segments, getTimelineObject, nextMs);
    if (writes.length) handleRetimeSegmentCurves(writes);
  };

  const describeRow = (row: TransitionModelRow, name: string) => {
    if (!row.axis) return { travel: "同位", peak: "—", title: `${name} · 首尾同位，不运动` };
    const model = getTimelineObject(row.objectId);
    const unit = getVirtualAxisCanonicalUnit(row.axis, model?.controlType);
    const value = (amount: number | undefined, quantityUnit: string) =>
      amount === undefined ? "—" : formatQuantityValue(amount, quantityUnit, display);
    const travel = formatQuantity(row.distance, unit, display);
    const peak = `${value(row.peakVelocity, `${unit}/s`)}/${value(row.maxVelocity, `${unit}/s`)} ${getDisplayLengthFamilyUnit(`${unit}/s`, display)}`;
    const accel = `${value(row.acceleration, `${unit}/s²`)}/${value(row.maxAcceleration, `${unit}/s²`)} ${getDisplayLengthFamilyUnit(`${unit}/s²`, display)}`;
    return {
      travel, peak,
      title: [
        `${name} · ${row.axis.toUpperCase()} 行程 ${travel}`, `峰值 / 上限 ${peak}`, `加减速度 / 上限 ${accel}`,
        row.bottleneck ? "决定这段过渡的最短时长" : null,
      ].filter(Boolean).join(" · "),
    };
  };

  return (
    <PropertiesShell
      title={pair ? "过渡" : channel ? `过渡 ${channel.index + 1}/${channel.intervals.length}` : "通道过渡"}
      plain
    >
      <div className="flex flex-col gap-2">
        {from && to && (
          <p className="flex min-w-0 items-center gap-1 px-1 text-body-md">
            <span className="truncate" title={entryName(from)}>{entryName(from)}</span>
            <ArrowRight className="size-4 shrink-0 text-primary" aria-hidden />
            <span className="sr-only">到</span>
            <span className="truncate" title={entryName(to)}>{entryName(to)}</span>
          </p>
        )}

        {interval?.toSingleFrame ? (
          <p className="rounded-md bg-muted p-3 text-body-sm text-muted-foreground">
            无需过渡
          </p>
        ) : <section aria-label="整段时长" className="rounded-md bg-muted p-3">
          <div className="flex items-center gap-2">
            <span className="shrink-0 text-body-sm text-muted-foreground">时长</span>
            <UnitAwareNumericInput aria-label="过渡时长" value={msToSeconds(durationMs)} unit="s" step={0.1} precision={1}
              min={0.1} readOnly={durationMs === 0} onCommit={(seconds) => retime(secondsToMs(seconds))}
              className="w-24 border border-border" />
            <span className="min-w-0 truncate text-body-sm text-muted-foreground">
              {durationMs > 0 ? "全部同时到位" : "首尾同位，不运动"}
            </span>
          </div>
          {durationMs > 0 && (fastest || motorless || defaultMs !== null) && (
            <div role="group" aria-label="参考时长" className="mt-2 grid grid-cols-2 gap-2">
              {fastest && (
                <ReferenceButton label="最快" ms={fastest.durationMs} pressed={fastest.durationMs === durationMs}
                  onClick={() => handleRetimeSegmentCurves(fastest.writes)} />
              )}
              {motorless && <ReferenceButton label="最快" ms={null} title="有模型没绑电机" />}
              {defaultMs !== null && (
                <ReferenceButton label="默认" ms={defaultMs} pressed={!interval?.config} onClick={handleResetChannelTransition} />
              )}
            </div>
          )}
        </section>}

        {(rows.length > 0 || (interval?.onlyTo.length ?? 0) > 0) && (
          <section aria-label="模型总览" className="rounded-md bg-muted p-1.5">
            <div className={`${COLUMNS} px-1.5 pb-1 text-body-sm text-muted-foreground`}>
              <span>模型</span><span className="text-right">行程</span><span className="text-right">峰值/上限</span><span />
            </div>
            {rows.map((row) => {
              const name = getTimelineObject(row.objectId)?.name ?? `模型 ${row.objectId}`;
              const { travel, peak, title } = describeRow(row, name);
              const viewable = resolved.segments.some((item) => item.objectId === row.objectId);
              const selected = viewable && row.objectId === objectId;
              const status = row.axis ? (row.warning ? "，需检查" : "") : "，首尾同位";
              const cells = (
                <>
                  <span className="flex min-w-0 items-center gap-1">
                    <span className={`truncate text-body-sm ${selected ? "text-primary" : "text-foreground"}`}>{name}</span>
                    {row.axis && row.movingAxes.length > 1 && (
                      <span className="shrink-0 font-mono text-mono-sm text-muted-foreground">{row.axis.toUpperCase()}</span>
                    )}
                  </span>
                  <span className="truncate text-right font-mono text-mono-sm tabular-nums">{travel}</span>
                  <span className={`truncate text-right font-mono text-mono-sm tabular-nums ${row.warning ? "text-warning" : ""}`}>{peak}</span>
                  {!row.axis ? <span aria-hidden /> : row.warning
                    ? <AlertTriangle className="size-3.5 text-warning" aria-hidden />
                    : row.bottleneck
                      ? <Hourglass className="size-3.5 text-primary" aria-hidden />
                      : <Check className="size-3.5 text-show" aria-hidden />}
                </>
              );
              const rowClass = cn(COLUMNS, "w-full rounded-sm px-1.5 py-1 text-left [@media(pointer:coarse)]:min-h-10");
              return viewable ? (
                <button key={row.objectId} type="button" aria-pressed={selected} title={title}
                  aria-label={`看 ${name} 的曲线${status}${row.bottleneck ? "，决定最短时长" : ""}`} onClick={() => pick(row.objectId)}
                  className={cn(rowClass, selected ? "bg-accent" : "hover:bg-accent/60")}>
                  {cells}
                </button>
              ) : (
                <div key={row.objectId} title={title} className={rowClass}>{cells}</div>
              );
            })}
            {interval?.onlyTo.map((id) => {
              const name = getTimelineObject(id)?.name ?? `模型 ${id}`;
              return (
                <div key={`join-${id}`} title={`${name}：运行时从实位按默认速度接入，实际时长以现场位置为准`}
                  className={`${COLUMNS} px-1.5 py-1 text-body-sm text-muted-foreground`}>
                  <span className="truncate">{name}</span><span className="text-right">接入</span>
                  <span className="text-right">按实位</span><span aria-hidden />
                </div>
              );
            })}
          </section>
        )}

        {segment ? (
          // 状态已在总览这一行标出，这里只标明看的是哪一台
          <section aria-label={`${object?.name ?? `模型 ${segment.objectId}`} 的曲线`} className="flex flex-col gap-2">
            <h3 className="truncate px-1 text-label-caps text-muted-foreground">{object?.name ?? `模型 ${segment.objectId}`}</h3>
            <SegmentPanel key={segment.key} sequence={sequence} resolved={resolved} segment={segment}
              onReplaceBlock={onReplaceBlock} onUpdateSegment={onUpdateSegment} fixedEndpoints sharedDuration />
          </section>
        ) : !interval?.toSingleFrame && (interval?.issues[0] || durationMs > 0 || rows.length === 0) && (
          <p className={`rounded-md bg-muted p-3 text-body-sm ${interval?.issues[0] ? "text-warning" : "text-muted-foreground"}`}>
            {interval?.issues[0] ?? (durationMs > 0 ? "点选一台模型查看它的曲线" : "没有共同控制的模型")}
          </p>
        )}
      </div>
    </PropertiesShell>
  );
};
