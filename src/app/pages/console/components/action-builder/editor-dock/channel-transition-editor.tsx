import { Fragment, memo, useEffect, useMemo, useRef } from "react";
import { ArrowRight, Link2, Pause, Play, Redo2, RotateCcw, Undo2 } from "lucide-react";
import { Button } from "@/app/components/ui/button";
import { cn } from "@/app/components/ui/utils";
import { sequenceObjectIds } from "@/app/project/action-sequence/sequence-object-ids";
import type { ChannelTransitionDraft } from "../channel-transition-draft";
import { blocksSpanMs } from "../sequence-ops";
import { formatDurationSeconds, VIRTUAL_AXIS_IDS, type ControlledObject } from "../timeline/timeline-data";
import { useTimelinePlayback } from "../timeline/use-timeline-playback";
import { useActionBuilder } from "../use-action-builder";

/** 一列只读来源、一列可选区间。单帧来源和 0 秒的交界也保留点击宽度。 */
const ChannelTracks = memo(function ChannelTracks({ channel, models, onSelect }: {
  channel: ChannelTransitionDraft;
  models: ControlledObject[];
  onSelect: (index: number, objectId?: number) => void;
}) {
  const { entries, intervals, index, objectId } = channel;
  const selected = useRef<HTMLButtonElement>(null);
  const sources = useMemo(() => entries.map(({ source }) => ({
    ids: sequenceObjectIds(source),
    durationMs: blocksSpanMs(source, source.blocks.map((block) => block.id))?.endMs ?? 0,
  })), [entries]);
  const rows = models.filter(({ id }) => sources.some(({ ids }) => ids.has(id)));
  const columns: string[] = ["112px"];
  let startMs = 0;
  const starts = sources.map(({ durationMs }, i) => {
    const start = startMs;
    const interval = intervals[i];
    columns.push(`${Math.min(320, 112 + durationMs * 0.016)}px`);
    if (interval) columns.push(`${Math.min(280, 88 + interval.durationMs * 0.016)}px`);
    startMs += durationMs + (interval?.durationMs ?? 0);
    return start;
  });
  useEffect(() => {
    selected.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [index, objectId]);

  return (
    <div className="custom-scrollbar min-h-0 flex-1 overflow-auto bg-background">
      <div className="grid w-max gap-px text-body-sm" style={{ gridTemplateColumns: columns.join(" ") }}>
        <div className="sticky top-0 left-0 z-20 flex items-center bg-muted px-3 text-muted-foreground">模型</div>
        {entries.map(({ entryId, source, reverse }, i) => {
          const interval = intervals[i];
          const title = `${source.name}${reverse ? " · 反向" : ""}`;
          return (
            <Fragment key={entryId}>
              <div className="sticky top-0 z-10 min-w-0 bg-muted px-2 py-1.5" title={title}>
                <div className="flex items-center gap-1">
                  <Link2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="truncate">{source.name}</span>
                  {reverse && <span className="shrink-0 text-primary">反向</span>}
                </div>
                <div className="font-mono text-muted-foreground tabular-nums">{formatDurationSeconds(starts[i]!)}</div>
              </div>
              {interval && (
                <button
                  ref={index === i ? selected : undefined}
                  type="button"
                  aria-label={`过渡 ${i + 1} · ${source.name} 到 ${entries[i + 1]!.source.name}`}
                  aria-pressed={index === i}
                  className={cn("sticky top-0 z-10 scroll-ml-28 bg-muted hover:bg-accent",
                    index === i && "bg-accent text-primary", interval.issues.length && "text-warning")}
                  onClick={() => onSelect(i)}
                >
                  {interval.issues.length ? "需检查" : interval.config ? "自定义" : "默认"}
                  <div className="font-mono tabular-nums">{formatDurationSeconds(interval.durationMs)}</div>
                </button>
              )}
            </Fragment>
          );
        })}
        {rows.map((model) => (
          <Fragment key={model.id}>
            <div className="sticky left-0 z-10 truncate bg-card px-3 leading-9" title={model.name}>
              {model.name}
            </div>
            {entries.map(({ entryId, source }, i) => {
              const interval = intervals[i];
              const row = interval?.objects.find((item) => item.objectId === model.id);
              const active = index === i && objectId === model.id;
              const still = row && VIRTUAL_AXIS_IDS.every((axis) => row.from[axis] === row.to[axis]);
              return (
                <Fragment key={entryId}>
                  <div className="flex items-center">
                    {sources[i]!.ids.has(model.id) && (
                      <div className="w-full truncate rounded-sm border border-dashed border-border bg-muted px-2 leading-7 text-muted-foreground">
                        {source.name}
                      </div>
                    )}
                  </div>
                  {interval && (row ? (
                    <button type="button"
                      aria-label={`${model.name} · 过渡 ${i + 1}`}
                      aria-pressed={active}
                      className={cn("my-0.5 flex items-center justify-center gap-1 rounded-sm bg-primary/10 text-primary hover:bg-primary/20",
                        active && "bg-primary text-primary-foreground hover:bg-primary")}
                      onClick={() => onSelect(i, model.id)}
                    >
                      {!still && <ArrowRight className="size-3.5" aria-hidden />}
                      {still ? "速度 0" : formatDurationSeconds(interval.durationMs)}
                    </button>
                  ) : (
                    <div className="text-center leading-9 text-muted-foreground">
                      {interval.onlyTo.includes(model.id) ? "实位接入" : "—"}
                    </div>
                  ))}
                </Fragment>
              );
            })}
          </Fragment>
        ))}
      </div>
    </div>
  );
});

export function ChannelTransitionEditor({ channel }: { channel: ChannelTransitionDraft }) {
  const {
    cursorMs, timelineObjects, getTimelineObject, handlePlaybackCursorChange, handleTimelinePlayingChange,
    handleCancelTransition, handleSelectChannelTransition, handleResetChannelTransition,
    handleSaveChannelTransitions, handleUndoEdit, handleRedoEdit, canUndoEdit, canRedoEdit,
    liveMode, setLiveMode,
  } = useActionBuilder();
  const { entries, intervals, index } = channel;
  const interval = intervals[index]!;
  const { durationMs, onlyTo } = interval;
  const { isPlaying, pause, toggle } = useTimelinePlayback({
    cursorMs, totalMs: durationMs, onCursorMs: handlePlaybackCursorChange, pauseKey: interval.sequence,
  });
  useEffect(() => { handleTimelinePlayingChange(isPlaying); }, [isPlaying, handleTimelinePlayingChange]);
  useEffect(() => () => handleTimelinePlayingChange(false), [handleTimelinePlayingChange]);
  useEffect(() => { if (liveMode) pause(); }, [liveMode, pause]);
  useEffect(() => {
    if (cursorMs > durationMs) handlePlaybackCursorChange(durationMs);
  }, [cursorMs, durationMs, handlePlaybackCursorChange]);
  const issue = interval.issues[0];
  return (
    <div role="group" aria-label="通道过渡" className="flex min-h-0 flex-1 flex-col text-body-sm">
      <div className="flex shrink-0 items-center gap-2 px-2 py-1">
        <span className="truncate font-semibold">{channel.chapterName} · F{channel.channelIndex + 1}</span>
        <Button type="button" variant="ghost" size="sm" aria-label="撤销" disabled={!canUndoEdit} onClick={handleUndoEdit}>
          <Undo2 aria-hidden />
        </Button>
        <Button type="button" variant="ghost" size="sm" aria-label="重做" disabled={!canRedoEdit} onClick={handleRedoEdit}>
          <Redo2 aria-hidden />
        </Button>
        <Button type="button" variant="ghost" size="sm" aria-label={isPlaying ? "暂停预览" : "预览所选过渡"}
          disabled={!durationMs || Boolean(issue)} onClick={() => { if (liveMode) setLiveMode(false); toggle(); }}>
          {isPlaying ? <Pause aria-hidden /> : <Play aria-hidden />}
        </Button>
        <input type="range" aria-label="过渡预览进度" className="min-w-12 flex-1 accent-primary" min={0} max={durationMs}
          step={1} value={Math.min(cursorMs, durationMs)} disabled={!durationMs}
          onChange={(event) => {
            pause();
            if (liveMode) setLiveMode(false);
            handlePlaybackCursorChange(Number(event.target.value));
          }} />
        <span className="shrink-0 font-mono tabular-nums">{formatDurationSeconds(cursorMs)} / {formatDurationSeconds(durationMs)}</span>
        <Button type="button" variant="ghost" size="sm" disabled={!interval.config}
          title="恢复所选过渡的默认速度" onClick={handleResetChannelTransition}>
          <RotateCcw aria-hidden />恢复默认
        </Button>
      </div>
      <ChannelTracks channel={channel} models={timelineObjects} onSelect={handleSelectChannelTransition} />
      <div className="flex shrink-0 items-center gap-2 bg-muted px-2 py-1">
        <span className="truncate">{entries[index]!.source.name}</span>
        <ArrowRight className="size-4 shrink-0 text-primary" aria-hidden />
        <span className="truncate">{entries[index + 1]!.source.name}</span>
        {onlyTo.length > 0 && (
          <span className="shrink-0 text-muted-foreground" title={onlyTo.map((id) => getTimelineObject(id)?.name).join("、")}>
            新增轴按实位接入
          </span>
        )}
        {issue && <span role="alert" className="truncate text-warning" title={issue}>{issue}</span>}
        <Button type="button" size="sm" variant="ghost" className="ml-auto" onClick={handleCancelTransition}>取消</Button>
        <Button type="button" size="sm" disabled={Boolean(issue)} onClick={handleSaveChannelTransitions}>保存通道过渡</Button>
      </div>
    </div>
  );
}
