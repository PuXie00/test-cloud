import { useState, type ReactNode } from "react";
import { Check, Ellipsis, Minus, Pencil, Plus } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/app/components/ui/popover";
import { cn } from "@/app/components/ui/utils";
import type { FaderSlotState, SlotRunOptions } from "../../../hooks/use-executor-slots";
import { speedTopPercent } from "../../../hooks/speed-cap";
import { ChannelCueTime } from "./channel-cue-time";
import { ChannelDepartures, type ChannelDeparture } from "./channel-departures";
import { problemText, type AbsentMember } from "../../../hooks/member-problems";
import type { ExecCard } from "../../../hooks/use-exec-cards";

type ChannelOptionsProps = {
  slot: FaderSlotState;
  hardwareGoTarget?: boolean;
  canSelectHardwareGo?: boolean;
  task?: ExecCard;
  status: string;
  canChangeOptions: boolean;
  speedDisabled: boolean;
  notice?: string | null;
  taskMenu?: ReactNode;
  onChange?: (patch: Partial<SlotRunOptions>) => void;
  onCancelReady?: () => void;
  onEdit?: () => void;
  onSpeedChange?: (percent: number) => void;
  /** 时长那一行：单帧准备前写末次出发 */
  time: { durationMs: number; label?: string };
  /** 单帧的出发表；有它时没有就近、反向和调速 */
  departures?: readonly ChannelDeparture[];
  objectName?: (objectId: number) => string | undefined;
  /** 这次不参加的模型和原因 */
  absent?: readonly AbsentMember[];
};

const options = [
  { key: "safeGroup", name: "安全组" },
  { key: "nearest", name: "就近" },
  { key: "reverse", name: "反向" },
] as const;

export function ChannelOptions({slot, task, status, canChangeOptions, speedDisabled, taskMenu, onChange, onCancelReady, onEdit, onSpeedChange, notice, hardwareGoTarget, canSelectHardwareGo, time, departures, objectName, absent = []}: ChannelOptionsProps) {
  const [open, setOpen] = useState(false);
  const singleFrame = slot.sequence?.singleFrame === true;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <div className="flex min-w-0">
        {hardwareGoTarget && (
          <button type="button" data-panel-go-target={slot.itemKey} disabled={!canSelectHardwareGo}
            aria-label={`选为执行键目标：${slot.label} ${slot.sequence?.name}`} title="选为实体执行键目标"
            className="channel-strip-number shrink-0 self-center rounded-sm px-1 focus:bg-primary focus:text-primary-foreground focus:ring-2 focus:ring-primary disabled:opacity-40">
            {slot.label}
          </button>
        )}
        <PopoverTrigger asChild>
          <button type="button" className="channel-strip-heading" aria-label={`${slot.label} 通道选项`} title={`${slot.label} 通道选项`}>
            {!hardwareGoTarget && <b className="channel-strip-number">{slot.label}</b>}
            <span className={cn("channel-state", notice && !task && "text-warning")} title={notice ? `${status} · ${notice}` : status}>
              <i aria-hidden />{notice && !task ? notice : status}
            </span>
            <Ellipsis className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          </button>
        </PopoverTrigger>
      </div>
      <PopoverContent side="top" align="start" collisionPadding={8} className="w-56 max-h-[var(--radix-popover-content-available-height)] overflow-y-auto bg-card p-2">
        <div className="px-2 pb-2">
          <div className="text-body-sm text-muted-foreground">{slot.label} {slot.channelNote}</div>
          <div className="break-words font-semibold">{slot.sequence?.name}</div>
          {slot.sequence && <ChannelCueTime detail task={task} {...time} />}
          {slot.itemNote && <div className="whitespace-pre-wrap break-words text-body-sm text-muted-foreground">{slot.itemNote}</div>}
          {slot.nextSequence && <div className="mt-1 break-words text-body-sm text-muted-foreground">下一条 · {slot.nextSequence.name}{slot.nextItemNote && ` · ${slot.nextItemNote}`}</div>}
          {notice && <div className="text-body-sm text-warning">{notice}</div>}
        </div>
        {absent.length > 0 && (
          <ul aria-label="这次不参加的模型" className="mb-2 max-h-40 overflow-y-auto rounded-sm bg-input-background px-2 py-1 text-body-sm">
            {absent.map((member) => (
              <li key={member.id} className="flex min-h-7 items-center justify-between gap-2">
                <span className="min-w-0 truncate">{objectName?.(member.id) ?? `模型 ${member.id}`}</span>
                <span className="shrink-0 text-warning">{problemText(member)}</span>
              </li>
            ))}
          </ul>
        )}
        {departures && departures.length > 0 && (
          <div className="mb-2 rounded-sm bg-input-background">
            <ChannelDepartures detail departures={departures} task={task} objectName={objectName} />
          </div>
        )}
        {onEdit && (
          <button type="button" className="channel-menu-row gap-2 !justify-start" onClick={() => { setOpen(false); onEdit(); }}>
            <Pencil className="size-4" aria-hidden />编辑动作
          </button>
        )}
        {taskMenu}
        {(slot.phase === "ready" || slot.hasHeldPreparation) && onCancelReady && (
          <button type="button" disabled={slot.isBusy} className="channel-menu-row text-warning" onClick={() => {setOpen(false); onCancelReady();}}>取消准备</button>
        )}
        {task && onSpeedChange && !singleFrame && (
          <div className="flex min-h-10 items-center justify-between gap-1 px-2">
            <span className="text-body-sm">速度</span>
            <button type="button" aria-label="降低速度" title="降低速度" disabled={speedDisabled || task.speedPercent <= 0} className="channel-step-button" onClick={() => onSpeedChange(Math.max(0, task.speedPercent - 10))}><Minus className="size-4" /></button>
            <span className="font-mono tabular-nums">{task.speedPercent}%</span>
            <button type="button" aria-label="提高速度" title="提高速度" disabled={speedDisabled || task.speedPercent >= speedTopPercent(task.maxSpeedPercent)} className="channel-step-button" onClick={() => onSpeedChange(Math.min(speedTopPercent(task.maxSpeedPercent), task.speedPercent + 10))}><Plus className="size-4" /></button>
          </div>
        )}
        <div className="rounded-sm bg-input-background">
          {options.filter(({key}) => !singleFrame || key === "safeGroup").map(({key, name}) => {
            const enabled = slot.runOptions[key];
            return (
              <button key={key} type="button" aria-pressed={enabled} aria-label={`${enabled ? "关闭" : "开启"}${name}`} disabled={!canChangeOptions}
                title={key === "reverse" ? "准备时使用反向启动" : undefined}
                className="channel-menu-row" onClick={() => onChange?.({[key]: !enabled})}>
                <span>{name}</span>
                <span className={cn("inline-flex items-center gap-1 text-body-sm", enabled ? "text-primary" : "text-muted-foreground")}>
                  {enabled && <Check className="size-3" />} {enabled ? "开" : "关"}
                </span>
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
