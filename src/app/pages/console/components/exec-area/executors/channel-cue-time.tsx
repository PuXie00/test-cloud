import { isExecCardInTransition } from "../../../hooks/exec-card-run-status";
import type { ExecCard } from "../../../hooks/use-exec-cards";

export function cueClock(ms: number | undefined, tenths: boolean): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return "—";
  const ticks = tenths ? Math.round(ms / 100) : Math.floor(ms / 1000) * 10;
  const seconds = Math.floor(ticks / 10);
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return tenths ? `${clock}.${ticks % 10}` : clock;
}

type ChannelCueTimeProps = {
  durationMs: number;
  task?: ExecCard;
  detail?: boolean;
};

export function ChannelCueTime({ durationMs, task, detail = false }: ChannelCueTimeProps) {
  const total = task?.totalMs ?? durationMs;
  const frame = task?.run?.runTimeMs;
  const transitioning = task !== undefined && isExecCardInTransition(task);
  const tenths = detail || (total > 0 && total < 1000);
  const current = transitioning ? "回轨迹中" : cueClock(frame, tenths);
  const duration = cueClock(total, tenths);
  const progress = !transitioning && frame !== undefined && Number.isFinite(frame) && frame >= 0 && Number.isFinite(total) && total > 0
    ? Math.min(frame, total)
    : null;

  if (detail) {
    return <p className="mt-1 text-body-sm text-muted-foreground">
      {task ? "轨迹位置 / 时长" : "时长"} <span className="font-mono tabular-nums">{task ? `${current} / ${duration}` : duration}</span>
    </p>;
  }

  return (
    <div data-channel-time="" className="channel-cue-time" title={task ? "运行时间 / 序列时长" : "序列时长"}>
      <div className="channel-cue-clock">
        {task ? <><strong>{current}</strong><span> / {duration}</span></> : <><span>时长 </span><strong>{duration}</strong></>}
      </div>
      {progress === null ? <div className="channel-progress-track" aria-hidden /> : (
        <div className="channel-progress-track" role="progressbar" aria-label="当前动作进度"
          aria-valuemin={0} aria-valuenow={progress} aria-valuemax={total} aria-valuetext={`${current} / ${duration}`}>
          <div style={{ width: `${100 * progress / total}%` }} />
        </div>
      )}
    </div>
  );
}
