import { X } from "lucide-react";
import { NumericInput } from "@/app/components/ics/numeric-input";
import { resolveLivePoseSelection } from "../../components/action-builder/live-pose-edit";
import { useActionBuilder } from "../../components/action-builder/use-action-builder";
import type { GoTiming } from "../../hooks/go-motion";
import { GO_REPREPARE_NOTICE, goTargetSummary, pendingGoEntries } from "../../hooks/go-ready";
import { useGoReady } from "../../hooks/go-ready-provider";
import { useConsoleNav } from "../../hooks/use-console-nav";
import { useProjectStore } from "../../hooks/use-project-store";
import { MoveRunStatus } from "../../components/move-run-status";

const TIMINGS: ReadonlyArray<{ id: GoTiming["kind"]; label: string }> = [
  { id: "default", label: "各自默认速度" },
  { id: "sync", label: "同时到达" },
  { id: "duration", label: "指定时长" },
];

const segmentClass = (pressed: boolean) =>
  `h-7 shrink-0 px-2 text-body-sm [@media(pointer:coarse)]:h-10 ${
    pressed ? "bg-accent font-semibold text-primary" : "text-foreground hover:bg-accent"
  }`;

/**
 * GO 条：设了目标就出现。显示要多久和最慢的是哪台（不列出每台）；
 * 走法三选一：各自默认速度、同时到达、指定时长。用时只在目标变化时算，按 GO 时按最新位置再算一次。
 * GO、回原走起来后换成进度，走完显示结果；没到位的结果留着，清除或再次设目标时收起。
 */
export const GoReadyOverlay = () => {
  const { state, go, cancel, clear, timing, setTiming, plan, goBlock, reprepare, runs, dismissRuns } = useGoReady();
  const { activeNav } = useConsoleNav();
  const { objects } = useProjectStore();
  const { sequence, selection, liveMode, handleSelectionChange } = useActionBuilder();
  // 动作页「当前位置」里 GO 目标是选中的位姿：清除时连选中的位姿一起清掉，和手动控制里的「清除」一样；
  // 没选位姿时影子跟着游标：清除就收起影子，拖游标再跟
  const liveShadow = activeNav === "sequences" && liveMode;
  const clearsPoses = liveShadow && resolveLivePoseSelection(sequence, selection).kind !== "none";

  const running = runs.length > 0 && activeNav !== "devices";
  if (state.phase === "idle" && !running) return null;

  const handleCancelAll = () => {
    dismissRuns();
    if (liveShadow && !clearsPoses) {
      clear();
      return;
    }
    cancel();
    if (clearsPoses) handleSelectionChange(null);
  };

  if (pendingGoEntries(state.entries).length === 0 && running) {
    const finished = runs.every((run) => run.phase !== "moving");
    return (
      <div className="pointer-events-auto absolute bottom-3 left-1/2 z-20 w-80 -translate-x-1/2">
        <div className="flex items-center gap-3 rounded-md bg-card px-3 py-2 shadow-[0_4px_24px_rgba(0,0,0,0.4)]">
          <MoveRunStatus className="min-w-0 flex-1" />
          {state.phase !== "idle" ? (
            <button
              type="button"
              aria-label="取消全部 GO"
              onClick={handleCancelAll}
              className="h-7 shrink-0 rounded-sm border border-primary px-3 text-body-sm text-primary hover:bg-primary/10 [@media(pointer:coarse)]:h-10"
            >
              清除
            </button>
          ) : finished ? (
            <button
              type="button"
              aria-label="收起结果"
              title="收起结果"
              onClick={() => dismissRuns()}
              className="grid size-7 shrink-0 place-items-center rounded-sm text-muted-foreground hover:bg-accent [@media(pointer:coarse)]:size-10"
            >
              <X className="size-4" aria-hidden />
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  const pending = pendingGoEntries(state.entries);
  const blockReason = goBlock();
  const needsReprepare = blockReason === GO_REPREPARE_NOTICE;
  // 没连主控时 GO 是灰的，不另写提示
  const notice = needsReprepare ? blockReason : plan.error;
  const pendingCount = pending.length;
  const canGoAll = pendingCount > 0;
  const nameOf = (objectId: string) =>
    objects.find((object) => String(object.id) === objectId)?.name ?? `物体 ${objectId}`;
  const slowestName =
    plan.slowestId !== undefined && plan.objects.length > 1 ? nameOf(plan.slowestId) : null;
  const handleGoAll = () => {
    void go();
  };
  const handleTimingChange = (kind: GoTiming["kind"]) => {
    if (kind !== "duration") {
      setTiming({ kind });
      return;
    }
    // 指定时长先填现在的用时，再让人改
    const start = timing.kind === "duration" ? timing.durationMs : Math.ceil((plan.totalSeconds ?? 10) * 10) * 100;
    setTiming({ kind: "duration", durationMs: Math.max(100, start) });
  };

  return (
    <div className="pointer-events-auto absolute bottom-3 left-1/2 z-20 -translate-x-1/2">
      <div className="flex flex-col gap-2 rounded-md bg-card px-3 py-2 shadow-[0_4px_24px_rgba(0,0,0,0.4)]">
        <div className="flex items-center gap-3">
          <span className="flex items-center gap-2 text-body-sm text-foreground">
            <span className="inline-block size-2 rounded-full bg-show" aria-hidden />
            {canGoAll ? `GO 准备 · ${goTargetSummary(pending)}` : "GO 执行中"}
          </span>
          {canGoAll ? (
            <span className="flex items-baseline gap-1.5 text-body-sm">
              <span className="font-mono tabular-nums text-foreground">
                {plan.totalSeconds === null ? "用时算不出" : `约 ${plan.totalSeconds.toFixed(1)} s`}
              </span>
              {slowestName && plan.totalSeconds !== null ? (
                <span className="max-w-32 truncate text-muted-foreground">{slowestName} 最慢</span>
              ) : null}
            </span>
          ) : null}
          {needsReprepare ? (
            <button
              type="button"
              onClick={() => reprepare()}
              className="h-7 shrink-0 rounded-sm border border-warning px-3 text-body-sm font-semibold text-warning hover:bg-warning-surface [@media(pointer:coarse)]:h-10"
            >
              重新准备
            </button>
          ) : (
            <button
              type="button"
              aria-label="全部物体 GO"
              disabled={!canGoAll || plan.error !== undefined || blockReason !== null}
              onClick={handleGoAll}
              className="h-7 rounded-sm bg-primary px-3 text-body-sm font-semibold text-primary-foreground disabled:pointer-events-none disabled:opacity-40 [@media(pointer:coarse)]:h-10"
            >
              GO
            </button>
          )}
          <button
            type="button"
            aria-label="取消全部 GO"
            onClick={handleCancelAll}
            className="h-7 rounded-sm border border-primary px-3 text-body-sm text-primary hover:bg-primary/10 [@media(pointer:coarse)]:h-10"
          >
            清除
          </button>
        </div>
        {canGoAll ? (
          <div className="flex items-center gap-2">
            <span role="group" aria-label="走法" className="flex overflow-hidden rounded-md bg-input-background">
              {TIMINGS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={timing.kind === item.id}
                  onClick={() => handleTimingChange(item.id)}
                  className={segmentClass(timing.kind === item.id)}
                >
                  {item.label}
                </button>
              ))}
            </span>
            {timing.kind === "duration" ? (
              <NumericInput
                aria-label="指定时长"
                value={timing.durationMs / 1000}
                unit="s"
                step={0.1}
                precision={1}
                min={0.1}
                onCommit={(value) =>
                  setTiming({ kind: "duration", durationMs: Math.max(100, Math.round(value * 10) * 100) })
                }
                className="w-24 border border-border"
              />
            ) : null}
          </div>
        ) : null}
        {canGoAll && notice ? <p className="text-body-sm text-warning">{notice}</p> : null}
        <MoveRunStatus />
      </div>
    </div>
  );
};
