import { useContext, useMemo } from "react";
import { ArrowRight, ChevronDown, Link2, RotateCcw } from "lucide-react";
import { usePermissions } from "@/app/auth/permissions";
import { ProjectContext } from "@/app/project/project-provider";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/app/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/app/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from "@/app/components/ui/dropdown-menu";
import { sequenceValidationContextFromSetup } from "@/app/project/project-motion-readiness";
import {
  transitionEditPermission, validateChannelIntervals, type ChannelTransitionDraft,
} from "../channel-transition-draft";
import { useChannelTransitionSummaries, type ChannelTransitionSummary } from "../channel-transition-summary";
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

type Interval = ChannelTransitionDraft["intervals"][number];

/** 与节目列表的过渡行用同一套说法：默认只给时长，零时长分同位和无需过渡 */
const intervalState = ({ durationMs, objects }: Interval) =>
  durationMs > 0 ? formatDurationSeconds(durationMs) : objects.length ? "同位" : "无需过渡";

/**
 * 编辑中的区间按工程里的搭建和来源重新规划并校验（与列表、保存一致），
 * 改过的区间也能马上看到超限等问题。没有工程时（单独渲染）为 null。
 */
const useLiveSummaries = (channel: ChannelTransitionDraft | null) => {
  const document = useContext(ProjectContext)?.currentProject?.document;
  const intervals = channel?.intervals;
  const configs = useMemo(() => intervals?.flatMap(({ config }) => (config ? [config] : [])), [intervals]);
  return useChannelTransitionSummaries(document, channel?.channelIndex ?? 0,
    channel?.entries.map(({ entryId, source, reverse }) => ({ entryId, sequenceId: source.id, reverse })) ?? null, configs);
};

/**
 * 双选过渡没有节目列表，按生成时的同一套规划和校验核对，问题当场显示，生成随之停用。
 * 只依赖区间和来源，点选模型行不会重算。
 */
const usePairIssue = (channel: ChannelTransitionDraft | null) => {
  const document = useContext(ProjectContext)?.currentProject?.document;
  const { getTimelineObject } = useActionBuilder();
  const pair = channel?.pair;
  const entries = channel?.entries;
  const intervals = channel?.intervals;
  return useMemo(() => {
    if (!pair || !entries || !intervals || !document) return undefined;
    try {
      const checked = validateChannelIntervals(
        { pair, entries, intervals }, getTimelineObject, sequenceValidationContextFromSetup(document));
      return checked.configs ? undefined : checked.error;
    } catch {
      return "无法解析来源序列，请检查序列内容";
    }
  }, [pair, entries, intervals, document, getTimelineObject]);
};

/** 首尾同位、无共同轴时在标尺上没有可点的宽度，仍可按节目顺序选择。 */
const ChannelIntervalPicker = ({ channel, summaries }: {
  channel: ChannelTransitionDraft; summaries: readonly ChannelTransitionSummary[] | null;
}) => {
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
              <span className={`ml-auto shrink-0 pl-2 font-mono tabular-nums ${
                item.issues.length || summaries?.[i]?.issue ? "text-warning" : item.config && item.durationMs > 0 ? "text-primary" : ""}`}>
                {item.issues.length || summaries?.[i]?.issue ? "待修复" : intervalState(item)}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/** 切换序列、通道或双选引用会关闭草稿：有未保存（双选：未生成）的修改时先让操作员选择。 */
const ChannelTransitionLeaveDialog = ({ channel }: { channel: ChannelTransitionDraft }) => {
  const { transitionLeavePending, handleResolveTransitionLeave } = useActionBuilder();
  const { pair } = channel;
  return (
    <AlertDialog open={Boolean(transitionLeavePending)}
      onOpenChange={(open) => { if (!open) handleResolveTransitionLeave("stay"); }}>
      <AlertDialogContent className="bg-card">
        <AlertDialogHeader>
          <AlertDialogTitle>{pair ? "过渡动作还没生成" : "通道过渡还没保存"}</AlertDialogTitle>
          <AlertDialogDescription>
            {pair
              ? `「${pair.firstName}」到「${pair.secondName}」的过渡修改还没生成为动作序列。`
              : `${channel.chapterName} · F${channel.channelIndex + 1} 的过渡修改还没保存，节目和执行用的仍是上次保存的过渡。`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>继续编辑</AlertDialogCancel>
          <AlertDialogAction onClick={() => handleResolveTransitionLeave("discard")}
            className="border border-border bg-transparent text-foreground hover:bg-accent">
            放弃修改
          </AlertDialogAction>
          <AlertDialogAction onClick={() => handleResolveTransitionLeave("save")}>
            {pair ? "生成并继续" : "保存并继续"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};

export const TransitionFooter = () => {
  const {
    transitionDraft, channelTransitionDraft: channel, getTimelineObject, handleCancelTransition,
    handleGenerateTransition, handleSaveChannelTransitions, handleResetChannelTransition,
  } = useActionBuilder();
  const editable = usePermissions().can(transitionEditPermission(channel));
  // 双选只有一段，没有节目里的过渡行可对照，按生成时的校验核对
  const pairMode = Boolean(transitionDraft);
  const summaries = useLiveSummaries(pairMode ? null : channel);
  const pairIssue = usePairIssue(channel);
  const interval = channel?.intervals[channel.index];
  const issue = interval?.issues[0] ?? (pairMode ? pairIssue : channel ? summaries?.[channel.index]?.issue : undefined);
  return (
    <div role="group" aria-label={pairMode || !channel ? "过渡动作" : "通道过渡"} className="flex shrink-0 items-center gap-2 bg-muted px-2 py-1">
      <div className="flex min-w-0 flex-1 items-center gap-2 text-body-sm">
        <Link2 className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        {channel && !pairMode
          ? <ChannelIntervalPicker channel={channel} summaries={summaries} />
          : transitionDraft && <Pair {...transitionDraft} />}
        {interval && !issue && (
          <span className="shrink-0 text-muted-foreground">
            {interval.durationMs > 0 ? (
              <>
                {interval.config ? "自定义" : "默认"}
                <span className="ml-2 font-mono tabular-nums">{formatDurationSeconds(interval.durationMs)}</span>
              </>
            ) : intervalState(interval)}
          </span>
        )}
        {interval && interval.onlyTo.length > 0 && (
          <span className="shrink-0 text-muted-foreground"
            title={`${interval.onlyTo.map((id) => getTimelineObject(id)?.name ?? `模型 ${id}`).join("、")}按实位接入，实际时长以现场位置为准`}>
            +接入
          </span>
        )}
        {issue && <span role="alert" className="truncate text-warning" title={issue}>{issue}</span>}
      </div>
      {interval && editable && (
        <Button type="button" variant="ghost" size="sm" disabled={!interval.config || interval.toSingleFrame} onClick={handleResetChannelTransition}
          title="恢复所选过渡的默认速度" className="text-body-sm pointer-coarse:h-10">
          <RotateCcw aria-hidden />恢复默认
        </Button>
      )}
      <Button type="button" size="sm" variant="ghost" className="text-body-sm pointer-coarse:h-10" onClick={handleCancelTransition}>
        取消
      </Button>
      {editable && (
        <Button type="button" size="sm" className="text-xs pointer-coarse:h-10" disabled={Boolean(issue)}
          onClick={channel && !pairMode ? handleSaveChannelTransitions : handleGenerateTransition}>
          {channel && !pairMode ? "保存通道过渡" : "生成过渡动作"}
        </Button>
      )}
      {channel && <ChannelTransitionLeaveDialog channel={channel} />}
    </div>
  );
};
