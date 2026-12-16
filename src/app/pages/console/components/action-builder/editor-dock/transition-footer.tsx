import { ArrowRight, ChevronDown, Link2, RotateCcw } from "lucide-react";
import { usePermissions } from "@/app/auth/permissions";
import { Button, buttonVariants } from "@/app/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from "@/app/components/ui/dropdown-menu";
import type { ChannelTransitionDraft } from "../channel-transition-draft";
import { formatDurationSeconds } from "../timeline/timeline-data";
import { useActionBuilder } from "../use-action-builder";

const Pair = ({ firstName, secondName }: { firstName: string; secondName: string }) => (
  <>
    <span className="truncate" title={firstName}>{firstName}</span>
    <ArrowRight className="size-4 shrink-0 text-primary" aria-hidden />
    <span className="sr-only">到</span>
    <span className="truncate" title={secondName}>{secondName}</span>
  </>
);

const entryName = ({ source, reverse }: ChannelTransitionDraft["entries"][number]) =>
  reverse ? `${source.name} · 反向` : source.name;

/** 首尾同位、无共同轴时在标尺上没有可点的宽度，仍可按节目顺序选择。 */
const ChannelIntervalPicker = ({ channel }: { channel: ChannelTransitionDraft }) => {
  const { handleSelectChannelTransition } = useActionBuilder();
  const { entries, intervals, index } = channel;
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger aria-label="选择过渡区间"
        className={buttonVariants({ variant: "ghost", size: "sm", className: "min-w-0 text-body-sm" })}>
        <span className="font-mono tabular-nums text-muted-foreground">{index + 1}/{intervals.length}</span>
        <Pair firstName={entryName(entries[index]!)} secondName={entryName(entries[index + 1]!)} />
        <ChevronDown className="size-4 shrink-0" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="max-h-64 max-w-[80vw] overflow-y-auto">
        <DropdownMenuRadioGroup value={String(index)}
          onValueChange={(value) => handleSelectChannelTransition(Number(value), channel.objectId)}>
          {intervals.map((item, i) => (
            <DropdownMenuRadioItem key={entries[i]!.entryId} value={String(i)} className="gap-2 text-body-sm">
              <span className="font-mono tabular-nums text-muted-foreground">{i + 1}</span>
              <Pair firstName={entryName(entries[i]!)} secondName={entryName(entries[i + 1]!)} />
              <span className="ml-auto shrink-0 pl-2 font-mono tabular-nums">
                {item.issues.length ? "需检查" : formatDurationSeconds(item.durationMs)}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export const TransitionFooter = () => {
  const {
    transitionDraft, channelTransitionDraft: channel, getTimelineObject, handleCancelTransition,
    handleGenerateTransition, handleSaveChannelTransitions, handleResetChannelTransition,
  } = useActionBuilder();
  const editable = usePermissions().can(channel ? "program.edit" : "action.edit");
  const interval = channel?.intervals[channel.index];
  const issue = interval?.issues[0];
  return (
    <div role="group" aria-label={channel ? "通道过渡" : "过渡动作"} className="flex shrink-0 items-center gap-2 bg-muted px-2 py-1">
      <div className="flex min-w-0 flex-1 items-center gap-2 text-body-sm">
        <Link2 className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        {channel ? <ChannelIntervalPicker channel={channel} /> : transitionDraft && <Pair {...transitionDraft} />}
        {interval && !issue && (
          <span className="shrink-0 text-muted-foreground">
            {interval.durationMs ? (interval.config ? "自定义" : "默认") : interval.objects.length ? "速度 0" : "无共同轴"}
            <span className="ml-2 font-mono tabular-nums">{formatDurationSeconds(interval.durationMs)}</span>
          </span>
        )}
        {interval && interval.onlyTo.length > 0 && (
          <span className="truncate text-muted-foreground" title={interval.onlyTo.map((id) => getTimelineObject(id)?.name).join("、")}>
            新增轴按实位接入
          </span>
        )}
        {issue && <span role="alert" className="truncate text-warning" title={issue}>{issue}</span>}
      </div>
      {interval && editable && (
        <Button type="button" variant="ghost" size="sm" disabled={!interval.config} onClick={handleResetChannelTransition}
          title="恢复所选过渡的默认速度" className="text-body-sm pointer-coarse:h-10">
          <RotateCcw aria-hidden />恢复默认
        </Button>
      )}
      <Button type="button" size="sm" variant="ghost" className="text-body-sm pointer-coarse:h-10" onClick={handleCancelTransition}>
        取消
      </Button>
      {editable && (
        <Button type="button" size="sm" className="text-xs pointer-coarse:h-10" disabled={Boolean(issue)}
          onClick={channel ? handleSaveChannelTransitions : handleGenerateTransition}>
          {channel ? "保存通道过渡" : "生成过渡动作"}
        </Button>
      )}
    </div>
  );
};
