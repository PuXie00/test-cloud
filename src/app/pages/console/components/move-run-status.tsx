import { useEffect, useState } from "react";
import { cn } from "@/app/components/ui/utils";
import { Progress } from "@/app/components/ui/progress";
import { positionsToAxisValues } from "../hooks/go-ready";
import { useGoReady } from "../hooks/go-ready-provider";
import { summarizeMoveRuns, type MoveKind, type MoveRunSummary } from "../hooks/move-run";
import { useControlledObjects } from "../hooks/use-controlled-objects";

// 后面接中文，GO 带一个空格
const KIND_LABEL: Record<MoveKind, string> = { go: "GO ", home: "回原" };
const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

/** 结果一句话；几台里有没到位的写明台数 */
const outcomeText = ({ kind, count, phase, missed, ratio }: MoveRunSummary): string => {
  const label = KIND_LABEL[kind];
  if (phase === "arrived") return `${label}到位`;
  const where = count > 1 ? `${missed} 台未到位` : kind === "home" ? "未回到原位" : "未到位";
  switch (phase) {
    case "interrupted":
      return `${label}被点动打断，${where}（${Math.floor(ratio * 100)}%）`;
    case "fault":
      return `${label}因报警停止，${where}`;
    case "lost":
      return `${label}中连接断开，位置未确认`;
    default:
      return `${label}已停止，${where}（${Math.floor(ratio * 100)}%）`;
  }
};

/** GO、回原走到哪了：已用时间、按实际位置推算的剩余时间和进度；走完显示结果。没有时不占位置 */
export const MoveRunStatus = ({ objectIds, className }: {
  /** 只看这些物体；不传看全部 */
  objectIds?: readonly string[];
  className?: string;
}) => {
  const { runs } = useGoReady();
  const { getById } = useControlledObjects();
  const shown = objectIds ? runs.filter((run) => objectIds.includes(run.objectId)) : runs;
  const moving = shown.some((run) => run.phase === "moving");
  // 遥测停了用时也要接着走
  const [, tick] = useState(0);
  useEffect(() => {
    if (!moving) return;
    const timer = setInterval(() => tick((value) => value + 1), 200);
    return () => clearInterval(timer);
  }, [moving]);

  const summary = summarizeMoveRuns(
    shown,
    (objectId) => positionsToAxisValues(getById(Number(objectId))?.positions ?? null),
    Date.now(),
  );
  if (!summary) return null;

  if (summary.phase !== "moving") {
    return (
      <p
        role="status"
        className={cn(
          "flex items-baseline justify-between gap-2 text-body-sm",
          summary.phase === "arrived" ? "text-show" : summary.phase === "fault" ? "text-destructive" : "text-warning",
          className,
        )}
      >
        <span>{outcomeText(summary)}</span>
        <span className="shrink-0 font-mono tabular-nums">{seconds(summary.elapsedMs)}</span>
      </p>
    );
  }

  const percent = Math.floor(summary.ratio * 100);
  const label = KIND_LABEL[summary.kind];
  return (
    <div className={cn("space-y-1 text-body-sm", className)}>
      <div className="flex items-baseline gap-2">
        <span>{label.trim()}{summary.count > 1 ? ` · ${summary.count} 台` : ""}</span>
        <span className="font-mono tabular-nums">{seconds(summary.elapsedMs)}</span>
        {summary.overdueMs !== null ? (
          <span className="min-w-0 truncate text-warning">超时未到位，比预计多 {seconds(summary.overdueMs)}</span>
        ) : (
          <span className="min-w-0 truncate text-muted-foreground">
            {summary.remainingMs === null ? "剩余时间算不出" : `剩约 ${seconds(summary.remainingMs)}`}
          </span>
        )}
        <span className="ml-auto shrink-0 font-mono tabular-nums">{percent}%</span>
      </div>
      <Progress
        value={percent}
        aria-label={`${label}进度`}
        aria-valuenow={percent}
        aria-valuetext={`${percent}%`}
        className={cn("h-1.5", summary.overdueMs !== null
          ? "bg-warning/20 [&>[data-slot=progress-indicator]]:bg-warning"
          : "bg-show/20 [&>[data-slot=progress-indicator]]:bg-show")}
      />
      {summary.missed > 0 ? <p role="status" className="text-warning">{summary.missed} 台未到位</p> : null}
    </div>
  );
};
