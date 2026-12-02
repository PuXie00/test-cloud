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

const shortcuts = [
  { key: "resume", label: "继续", title: "继续", icon: Play, text: "继续", position: "row-start-1 col-start-1" },
  { key: "reverse", label: "反向回", title: "反向回", icon: Undo2, text: "反向回", position: "row-start-1 col-start-2" },
  { key: "prepareNext", label: "准备下一条", title: "准备下一条，等待 GO", icon: ArrowRightToLine, text: "准备", position: "row-start-2 col-start-1" },
  { key: "runNext", label: "执行下一条", title: "执行下一条，准备成功后直接 GO", icon: SkipForward, text: "执行", position: "row-start-2 col-start-2" },
] as const;
type ShortcutKey = typeof shortcuts[number]["key"];

function ShortcutGrid({ hasNext, primary, handlers }: {
  hasNext: boolean;
  primary?: ShortcutKey;
  handlers?: Partial<Record<ShortcutKey, () => void>>;
}) {
  return (
    <div className="grid h-full min-h-0 w-full grid-cols-2 grid-rows-2 gap-0.5">
      {shortcuts.map(({ key, icon: Icon, position, label, title, text }) => {
        const next = key === "prepareNext" || key === "runNext";
        if (key === primary || (next && !hasNext)) return null;
        const run = handlers?.[key];
        return (
          <button key={key} type="button" aria-label={label} title={title} disabled={!run} onClick={run}
            className={cn(
              "flex min-w-0 flex-col items-center justify-center gap-px rounded-sm bg-accent text-body-sm leading-[14px] text-foreground enabled:hover:bg-accent/75 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40",
              position,
            )}
          >
            <Icon className="hidden size-3 shrink-0 @min-[140px]:block" aria-hidden />
            <span className="whitespace-nowrap">{text}{next && <span className="block @min-[140px]:inline">下一条</span>}</span>
          </button>
        );
      })}
    </div>
  );
}

export function UnavailableChannelShortcuts({ hasNext }: { hasNext: boolean }) {
  return usePermissions().can("control.run") ? <ShortcutGrid hasNext={hasNext} /> : null;
}

export const ChannelTask = ({
  card, busy, hasNext, onStop, onClose, onContinue, onReverse, onNext, placement = "primary",
}: ChannelTaskProps & { placement?: "primary" | "shortcuts" | "menu" }) => {
  const canRun = usePermissions().can("control.run");
  const error = card.emergencyStopped || card.status === "error";
  const stopping = card.status === "stopping";
  const moving = !error && (card.status === "running" || stopping || (card.status === "paused" && card.plcActive));
  const atRest = isExecCardAtRest(card) && !card.plcActive;
  const stop = { label: stopping ? "停止中" : "停止", icon: Square, disabled: stopping, run: onStop };
  const close = { label: "关闭任务", icon: X, disabled: busy || !canCloseExecCard(card), run: onClose };
  const resume = { label: "继续", icon: Play, disabled: busy || !canRerunExecCard(card), run: onContinue };
  const prepareNext = { label: "准备下一条", icon: ArrowRightToLine, disabled: busy || !atRest, run: () => onNext(true) };

  if (!moving && !canRun) return null;
  const primary = moving ? stop
    : error ? close
    : card.status !== "completed" ? resume
    : hasNext ? prepareNext : close;

  if (placement === "menu") {
    if (moving || primary === close) return null;
    return (
      <PopoverClose asChild>
        <button
          type="button"
          disabled={close.disabled}
          onClick={close.run}
          className="flex h-10 w-full items-center gap-2 rounded-sm px-2 text-body-sm text-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"
        >
          <X className="size-4 shrink-0" aria-hidden />{close.label}
        </button>
      </PopoverClose>
    );
  }

  if (placement === "shortcuts") {
    if (!canRun) return null;
    const canRerun = !moving && !error && !resume.disabled;
    const canAdvance = !moving && !error && !prepareNext.disabled;
    return (
      <ShortcutGrid hasNext={hasNext} primary={primary === resume ? "resume" : primary === prepareNext ? "prepareNext" : undefined}
        handlers={{
          resume: canRerun && card.status !== "completed" ? onContinue : undefined,
          reverse: canRerun ? onReverse : undefined,
          prepareNext: canAdvance ? prepareNext.run : undefined,
          runNext: canAdvance ? () => onNext(false) : undefined,
        }}
      />
    );
  }

  const Icon = primary.icon;
  return (
    <button
      type="button"
      aria-label={primary.label}
      title={primary === prepareNext ? "准备下一条，等待 GO" : primary.label}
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
