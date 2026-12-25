import { AlertTriangle, Spline } from "lucide-react";
import type { DragEvent } from "react";
import { cn } from "@/app/components/ui/utils";
import type { ChannelTransitionSummary } from "../action-builder/channel-transition-summary";
import { formatDurationSeconds } from "../action-builder/timeline/timeline-data";

type ChannelTransitionRowProps = {
  summary: ChannelTransitionSummary;
  /** 在本通道中的序号，从 0 开始；第 n 个过渡连接第 n+1 和 n+2 条 */
  position: number;
  fromName: string;
  toName: string;
  objectName?: (objectId: number) => string | undefined;
  /** 正在编辑这一段 */
  selected?: boolean;
  /** 拖入的条目将插在这一对之间 */
  dropActive?: boolean;
  /** 不传时只读 */
  onSelect?: () => void;
  onDragOver?: (event: DragEvent) => void;
  onDragLeave?: () => void;
  onDrop?: (event: DragEvent) => void;
  className?: string;
};

/** 状态文字只给需要区分的情况：默认只显示时长。 */
const stateLabel = ({ durationMs, custom, objectCount, onlyTo, issue, unavailable }: ChannelTransitionSummary) => {
  if (issue) return "待修复";
  if (unavailable) return null;
  if (durationMs > 0) return custom ? "自定义" : null;
  if (objectCount > 0) return "同位";
  return onlyTo.length ? null : "无需过渡";
};

export const describeChannelTransition = (
  summary: ChannelTransitionSummary,
  objectName?: (objectId: number) => string | undefined,
): string => {
  const { durationMs, custom, objectCount, onlyTo, issue, unavailable } = summary;
  if (issue) return issue;
  if (unavailable) return "来源动作不可用";
  const joined = onlyTo.map((id) => objectName?.(id) ?? `模型 ${id}`).join("、");
  return [
    durationMs > 0
      ? `${formatDurationSeconds(durationMs)} · ${custom ? "自定义" : "默认"}`
      : objectCount > 0 ? "首尾同位，不运动" : onlyTo.length ? null : "无需过渡",
    onlyTo.length ? `${joined}按实位接入，实际时长以现场位置为准` : null,
  ].filter(Boolean).join(" · ");
};

/** 相邻两条之间的过渡：按执行顺序夹在两行之间，点击进入编辑并定位到这一段。 */
export const ChannelTransitionRow = ({
  summary, position, fromName, toName, objectName, selected = false, dropActive = false,
  onSelect, onDragOver, onDragLeave, onDrop, className,
}: ChannelTransitionRowProps) => {
  const { durationMs, custom, onlyTo, issue } = summary;
  const label = stateLabel(summary);
  const description = `第 ${position + 1}→${position + 2} 条过渡：${fromName} → ${toName} · ${describeChannelTransition(summary, objectName)}`;
  const Icon = issue ? AlertTriangle : Spline;
  const tone = issue ? "text-warning" : custom && durationMs > 0 ? "text-primary" : "text-muted-foreground";
  // 字号和颜色不经过 cn：tailwind-merge 会把自定义的 text-body-sm 当成颜色类，与 tone 合并时丢掉字号
  const content = (
    <>
      <span aria-hidden className="w-px self-stretch bg-border" />
      <span className={`flex min-w-0 items-center gap-1.5 text-body-sm ${tone}`}>
        <Icon className="size-3.5 shrink-0" aria-hidden />
        <span className="font-mono text-mono-sm tabular-nums">{durationMs > 0 ? formatDurationSeconds(durationMs) : "—"}</span>
        {label && <span>{label}</span>}
        {onlyTo.length > 0 && !issue && <span className="text-muted-foreground">+接入</span>}
      </span>
    </>
  );
  const classes = cn(
    "mx-1 flex min-h-6 shrink-0 items-center gap-1.5 border-l-2 border-t-2 pl-2.5 pr-2 text-left",
    onSelect && !summary.toSingleFrame && "pointer-coarse:min-h-10",
    selected ? "border-l-primary bg-accent" : "border-l-transparent",
    dropActive ? "border-t-primary" : "border-t-transparent",
    className,
  );
  const drop = { onDragOver, onDragLeave, onDrop };
  if (!onSelect || summary.toSingleFrame) {
    return (
      <div title={description} className={classes} {...drop}>
        {content}
        <span className="sr-only">{description}</span>
      </div>
    );
  }
  return (
    <button type="button" aria-pressed={selected} aria-label={`编辑${description}`} title={description}
      onClick={onSelect} {...drop}
      className={cn(classes, "w-[calc(100%-0.5rem)] cursor-pointer hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring")}>
      {content}
    </button>
  );
};
