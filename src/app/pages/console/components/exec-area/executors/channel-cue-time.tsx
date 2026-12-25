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
  /** 没有任务时 durationMs 是什么，缺省是时长。单帧准备前是末次出发，0 时只写文字 */
  label?: string;
  /** 进度条上标出的时刻（ms）：单帧里还没到的出发时刻 */
  marks?: readonly number[];
};

export function ChannelCueTime({ durationMs, task, detail = false, label, marks = [] }: ChannelCueTimeProps) {
  const total = task?.totalMs ?? durationMs;
  const frame = task?.run?.runTimeMs;
  const transitioning = task !== undefined && isExecCardInTransition(task);
  const tenths = detail || (total > 0 && total < 1000);
  const current = transitioning ? "回轨迹中" : cueClock(frame, tenths);
  const duration = cueClock(total, tenths);
  const progress = !transitioning && frame !== undefined && Number.isFinite(frame) && frame >= 0 && Number.isFinite(total) && total > 0
    ? Math.min(frame, total)
    : null;

  const caption = label ?? "时长";
  const captionOnly = label !== undefined && durationMs === 0;

  if (detail) {
    return <p className="mt-1 text-body-sm text-muted-foreground">
      {task ? "轨迹位置 / 时长" : caption} <span className="font-mono tabular-nums">{task ? `${current} / ${duration}` : captionOnly ? "" : duration}</span>
    </p>;
  }

  return (
    <div data-channel-time="" className="channel-cue-time" title={task ? "运行时间 / 序列时长" : label ?? "序列时长"}>
      <div className="channel-cue-clock">
        {task ? <><strong>{current}</strong><span> / {duration}</span></>
          : captionOnly ? <strong>{caption}</strong>
          : <><span>{caption} </span><strong>{duration}</strong></>}
      </div>
      {progress === null ? <div className="channel-progress-track" aria-hidden /> : (
        <div className="channel-progress-track" role="progressbar" aria-label="当前动作进度"
          aria-valuemin={0} aria-valuenow={progress} aria-valuemax={total} aria-valuetext={`${current} / ${duration}`}>
          <div style={{ width: `${100 * progress / total}%` }} />
          {/* 几台同一时刻出发只画一条：重复的 key 会让 React 留下清不掉的刻度 */}
          {[...new Set(marks)].map((ms) => ms > progress && ms < total && <i key={ms} aria-hidden style={{ left: `${100 * ms / total}%` }} />)}
        </div>
      )}
    </div>
  );
}
