import { ArrowRightToLine, Play, SkipForward, Square, Undo2, X } from "lucide-react";
import { usePermissions } from "@/app/auth/permissions";
import { canCloseExecCard, canRerunExecCard, isExecCardAtRest } from "../../../hooks/exec-card-run-status";
import type { ExecCard } from "../../../hooks/use-exec-cards";

type Props = {
  card: ExecCard;
  busy: boolean;
  hasNext: boolean;
  onStop: () => void;
  onClose: () => void;
  onContinue: () => void;
  onReverse: () => void;
  onNext: (prepareOnly: boolean) => void;
};

export const ChannelTask = ({ card, busy, hasNext, onStop, onClose, onContinue, onReverse, onNext }: Props) => {
  const canRun = usePermissions().can("control.run");
  const error = card.emergencyStopped || card.status === "error";
  const moving = card.status === "running" || card.status === "stopping" || (card.status === "paused" && card.plcActive);
  const canGoNext = hasNext && !busy && !error && isExecCardAtRest(card) && !card.plcActive;
  const canRerun = !busy && canRerunExecCard(card);
  const buttonStyle = "inline-flex min-h-7 min-w-0 flex-1 items-center justify-center gap-1 rounded-sm bg-muted text-body-sm text-foreground hover:bg-accent disabled:opacity-35";
  return (
    <div className="relative z-10 flex shrink-0 flex-col gap-1">
      {moving && !error ? (
        <button type="button" onClick={onStop} className={buttonStyle}>
          <Square className="size-3.5" /> {card.status === "stopping" ? "停止中" : "停止"}
        </button>
      ) : canRun && (
        <>
          <div className="flex gap-1">
            {!error && card.status !== "completed" && (
              <button type="button" aria-label="继续" title="继续" disabled={!canRerun} onClick={onContinue} className={buttonStyle}><Play className="size-3.5" /></button>
            )}
            {!error && (
              <button type="button" aria-label="反向回" title="反向回" disabled={!canRerun} onClick={onReverse} className={buttonStyle}><Undo2 className="size-3.5" /></button>
            )}
            <button type="button" aria-label="关闭任务" title="关闭任务" disabled={busy || !canCloseExecCard(card)} onClick={onClose} className={buttonStyle}><X className="size-3.5" /></button>
          </div>
          {!error && hasNext && (
            <div className="flex gap-1">
              <button type="button" aria-label="准备下一条" title="准备下一条，等候 GO" disabled={!canGoNext} onClick={() => onNext(true)} className={buttonStyle}><ArrowRightToLine className="size-3.5" /></button>
              <button type="button" aria-label="执行下一条" title="准备并执行下一条" disabled={!canGoNext} onClick={() => onNext(false)} className={buttonStyle}><SkipForward className="size-3.5" /></button>
            </div>
          )}
        </>
      )}
    </div>
  );
};
