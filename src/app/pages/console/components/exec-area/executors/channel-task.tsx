import { Close as PopoverClose } from "@radix-ui/react-popover";
import { ArrowRightToLine, Play, SkipForward, Square, Undo2, X } from "lucide-react";
import { usePermissions } from "@/app/auth/permissions";
import { cn } from "@/app/components/ui/utils";
import { canCloseExecCard, canRerunExecCard, isExecCardAtRest } from "../../../hooks/exec-card-run-status";
import type { ExecCard } from "../../../hooks/use-exec-cards";

export type ChannelTaskProps = {
  card: ExecCard;
  busy: boolean;
  hasNext: boolean;
  onStop: () => void;
  onClose: () => void;
  onContinue: () => void;
  onReverse: () => void;
  onNext: (prepareOnly: boolean) => void;
};

export const ChannelTask = ({
  card, busy, hasNext, onStop, onClose, onContinue, onReverse, onNext, menu = false,
}: ChannelTaskProps & { menu?: boolean }) => {
  const canRun = usePermissions().can("control.run");
  const error = card.emergencyStopped || card.status === "error";
  const stopping = card.status === "stopping";
  const moving = !error && (card.status === "running" || stopping || (card.status === "paused" && card.plcActive));
  const atRest = isExecCardAtRest(card) && !card.plcActive;
  const stop = { label: stopping ? "停止中" : "停止", icon: Square, disabled: stopping, run: onStop };
  const close = { label: "关闭任务", icon: X, disabled: busy || !canCloseExecCard(card), run: onClose };
  const resume = { label: "继续", icon: Play, disabled: busy || !canRerunExecCard(card), run: onContinue };
  const reverse = { label: "反向回", icon: Undo2, disabled: resume.disabled, run: onReverse };
  const prepareNext = { label: "准备下一条", icon: ArrowRightToLine, disabled: busy || !atRest, run: () => onNext(true) };
  const runNext = { label: "执行下一条", icon: SkipForward, disabled: prepareNext.disabled, run: () => onNext(false) };

  if (!moving && !canRun) return null;
  const primary = moving ? stop
    : error ? close
    : card.status !== "completed" ? resume
    : hasNext ? prepareNext : close;

  if (menu) {
    if (moving || error) return null;
    const choices = hasNext ? [prepareNext, runNext, reverse, close] : [reverse, close];
    return choices.filter((action) => action !== primary).map(({ label, icon: Icon, disabled, run }) => (
      <PopoverClose key={label} asChild>
        <button
          type="button"
          disabled={disabled}
          onClick={run}
          className="flex h-10 w-full items-center gap-2 rounded-sm px-2 text-body-sm text-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"
        >
          <Icon className="size-4 shrink-0" aria-hidden />{label}
        </button>
      </PopoverClose>
    ));
  }

  const Icon = primary.icon;
  return (
    <button
      type="button"
      disabled={primary.disabled}
      onClick={primary.run}
      className={cn(
        "@container relative z-10 inline-flex h-10 min-h-10 w-full shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-sm text-body-sm font-semibold focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-45",
        primary === stop ? "bg-warning text-warning-muted hover:bg-warning/90"
          : primary === close ? "bg-muted text-foreground hover:bg-accent"
          : "bg-primary text-primary-foreground hover:bg-primary/90",
      )}
    >
      <Icon className="hidden size-3.5 shrink-0 @min-[84px]:block" aria-hidden />{primary.label}
    </button>
  );
};
