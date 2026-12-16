import { Fragment, useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/app/components/ui/popover";
import { cn } from "@/app/components/ui/utils";
import type { FaderSlotState } from "../../../hooks/use-executor-slots";
import type { ChannelTransitionSummary } from "../../action-builder/channel-transition-summary";
import { ChannelTransitionRow } from "../../program-panel/channel-transition-row";
import { cueClock } from "./channel-cue-time";

type ChannelQueuePickerProps = {
  slot: FaderSlotState;
  disabled: boolean;
  onSelect: (itemKey: string) => void;
  /** 相邻条目之间的过渡，与队列一一对应 */
  transitions?: readonly ChannelTransitionSummary[] | null;
  objectName?: (objectId: number) => string | undefined;
};

const queueName = ({ sequence, runOptions }: NonNullable<FaderSlotState["queue"]>[number]["item"]) =>
  runOptions?.reverse ? `${sequence.name} · 反向` : sequence.name;

export function ChannelQueuePicker({ slot, disabled, onSelect, transitions, objectName }: ChannelQueuePickerProps) {
  const [open, setOpen] = useState(false);
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (disabled || !slot.queue) setOpen(false);
  }, [disabled, slot.queue]);
  const position = `${slot.queuePosition + 1}/${slot.queueLength}`;
  const label = `当前第 ${slot.queuePosition + 1} 条，共 ${slot.queueLength} 条`;
  if (!slot.queue) return <span aria-label={label}>{position}</span>;

  return (
    <Popover open={open && !disabled} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" disabled={disabled} title={`切换序列 · ${position}`} aria-label={`${slot.label} 切换序列，${label}`}
          className="channel-queue-trigger rounded-sm enabled:bg-primary/15 enabled:text-primary enabled:hover:bg-primary/25">
          <span className="truncate">{position}</span><ChevronDown className="size-3 shrink-0" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="end" collisionPadding={8} aria-label={`${slot.label} 动作队列`}
        onOpenAutoFocus={(event) => { event.preventDefault(); current.current?.focus(); }}
        className="flex max-h-[min(24rem,var(--radix-popover-content-available-height))] w-72 flex-col gap-1 bg-card p-1">
        <div className="truncate px-2 py-1 text-body-sm text-muted-foreground">{slot.label} {slot.channelNote}</div>
        <div className="custom-scrollbar min-h-0 overflow-y-auto overscroll-contain rounded-sm bg-input-background">
          {open && slot.queue.map(({ key, item }, index, queue) => {
            const selected = key === slot.itemKey;
            const transition = index > 0 ? transitions?.[index - 1] : undefined;
            return (
              <Fragment key={key}>
                {transition && (
                  <ChannelTransitionRow summary={transition} position={index - 1} objectName={objectName}
                    fromName={queueName(queue[index - 1]!.item)} toName={queueName(item)} className="mx-0" />
                )}
                <button type="button" aria-current={selected} ref={selected ? current : undefined}
                  onClick={() => {
                    setOpen(false);
                    if (!selected) onSelect(key);
                  }}
                  className={cn("flex min-h-10 w-full items-center gap-2 rounded-sm px-2 py-1 text-left text-body-md focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                    selected ? "bg-primary/15 text-primary" : "hover:bg-accent")}>
                  <span className="min-w-[2ch] font-mono tabular-nums">{String(index + 1).padStart(2, "0")}</span>
                  <span className="min-w-0 flex-1 break-words">
                    {item.sequence.name}
                    {item.note && <span className="block text-body-sm text-muted-foreground">{item.note}</span>}
                  </span>
                  {selected && <Check className="size-4 shrink-0" aria-hidden />}
                  <span className="font-mono text-mono-sm tabular-nums">{cueClock(item.sequence.durationMs, true)}</span>
                </button>
              </Fragment>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
