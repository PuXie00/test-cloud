import { ChevronDown, ChevronRight } from "lucide-react";
import { usePermissions } from "@/app/auth/permissions";
import { Fragment, useState } from "react";
import { cn } from "@/app/components/ui/utils";
import type { Chapter, ChapterItem } from "./program-data";
import { getMotionItemRepairIssue } from "@/app/project/project-motion-readiness";
import { useProject } from "@/app/project/use-project";
import { useChannelTransitionSummaries } from "../action-builder/channel-transition-summary";
import { ChannelTransitionRow } from "./channel-transition-row";
import { ChapterItemRow } from "./chapter-item-row";
import { ProgramChannelSelector } from "./program-channel-selector";
import { groupProgramIndices } from "./program-utils";
import { ChapterRenameButton } from "./chapter-rename-button";
import { useConsoleMode } from "../../hooks/use-console-mode";
import { useProgramNoteItem } from "./use-program-note-item";

type ChapterSectionProps = {
  programId: string;
  chapter: Chapter;
  /** 已加载的章节：推子槽里是它的内容 */
  isCurrent: boolean;
  /** 点「加载」才选中章节；点章节名只展开 / 收起 */
  onLoadChapter: () => void;
  onRename: (name: string) => boolean;
  onSaveItemNote: (index: number, sequenceId: number, text: string, entryId: string) => boolean;
  onItemDragStart: (
    chapterId: string,
    item: ChapterItem,
    index: number,
  ) => (event: React.DragEvent) => void;
  onDoubleClickItem?: (item: ChapterItem) => void;
  onClickItem?: (item: ChapterItem) => void;
  onPreviewHoldStart?: (item: ChapterItem) => void;
  onPreviewHoldEnd?: () => void;
  activeSequenceId?: number | null;
};

export const ChapterSection = ({
  programId,
  chapter,
  isCurrent,
  onLoadChapter,
  onRename,
  onSaveItemNote,
  onItemDragStart,
  onDoubleClickItem,
  onClickItem,
  onPreviewHoldStart,
  onPreviewHoldEnd,
  activeSequenceId,
}: ChapterSectionProps) => {
  const [expanded, setExpanded] = useState(isCurrent);
  const readNoteItem = useProgramNoteItem(programId, chapter.id, "control");
  // 加载章节会换掉推子上的序列，属于「运行动作」
  const { can } = usePermissions();
  const canLoad = can("control.run");
  const canRename = useConsoleMode().mode === "rehearsal" && can("program.edit");
  const [channel, setChannel] = useState(0);
  const document = useProject().currentProject?.document;
  const channels = groupProgramIndices(chapter.items);
  const queue = channels[channel]!;
  const note = chapter.channelNotes?.[channel];
  // 只读：让操作员事先知道按 C 过渡要走多久、哪一段待修复
  const summaries = useChannelTransitionSummaries(document, channel, queue.map((index) => {
    const item = chapter.items[index]!;
    return { entryId: item.entryId, sequenceId: item.sequence.id, reverse: item.runOptions?.reverse };
  }), chapter.channelTransitions);
  const entryName = (item: ChapterItem) => item.runOptions?.reverse ? `${item.sequence.name} · 反向` : item.sequence.name;
  const objectName = (objectId: number) => document?.setup.controlledObjects.find((item) => item.id === objectId)?.name;

  return (
    <div className="mb-1 rounded-md bg-muted/60">
      <div
        className={cn(
          "flex h-9 w-full items-center gap-1.5 pr-2 transition-colors hover:bg-muted",
          isCurrent ? "bg-muted text-foreground" : "text-foreground/80",
        )}
      >
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
          className="flex h-full min-w-0 flex-1 items-center gap-1.5 pl-2 text-left"
        >
          <span className="flex h-4 w-4 shrink-0 items-center justify-center">
            {expanded ? (
              <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
            )}
          </span>
          <span className="min-w-0 flex-1 truncate text-body-md font-medium">{chapter.name}</span>
        </button>
        {canRename && <ChapterRenameButton name={chapter.name} onRename={onRename} />}
        {isCurrent ? (
          <span className="shrink-0 rounded-sm bg-primary/20 px-1.5 py-0.5 text-label-caps text-primary">
            当前
          </span>
        ) : !canLoad ? null : (
          <button
            type="button"
            aria-label={`加载章节 ${chapter.name}`}
            onClick={() => {
              onLoadChapter();
              setExpanded(true);
            }}
            className="shrink-0 rounded-sm border border-primary/60 px-1.5 py-0.5 text-label-caps text-primary transition-colors hover:bg-primary/10"
          >
            加载
          </button>
        )}
        <span className="shrink-0 font-mono text-mono-sm text-muted-foreground">
          {chapter.items.length} 项
        </span>
      </div>

      {expanded && chapter.note && (
        <p className="mx-2 my-2 rounded-sm bg-muted/30 px-2 py-1 text-body-sm text-muted-foreground">
          {chapter.note}
        </p>
      )}

      {expanded && (
        <div className="flex flex-col pb-1">
          <ProgramChannelSelector channels={channels} notes={chapter.channelNotes} selected={channel} onSelect={setChannel} />
          <div className="mx-2 flex min-h-7 items-center gap-2 text-body-sm">
            <b className="font-mono text-mono-sm">F{channel + 1}</b>
            {note && <span className="whitespace-pre-wrap break-words text-muted-foreground">{note}</span>}
            {queue.length === 0 && <span className="text-muted-foreground">空</span>}
          </div>
          {queue.map((index, position) => {
            const item = chapter.items[index]!;
            const issue = document && getMotionItemRepairIssue(document, "sequence", item.sequence.id);
            const entryId = item.entryId;
            const summary = position > 0 ? summaries?.[position - 1] : undefined;
            return (
              <Fragment key={entryId}>
                {summary && (
                  <ChannelTransitionRow summary={summary} position={position - 1} objectName={objectName}
                    fromName={entryName(chapter.items[queue[position - 1]!]!)} toName={entryName(item)} />
                )}
                <ChapterItemRow item={item} entryId={entryId}
                  chapterName={`${chapter.name} · F${channel + 1}`} itemIndex={index} queueIndex={position}
                  readNoteItem={readNoteItem} onSaveNote={canRename ? (text) => onSaveItemNote(index, item.sequence.id, text, entryId) : undefined}
                  isActive={item.sequence.id === activeSequenceId} hasWarning={Boolean(issue)} warningMessage={issue?.message}
                  draggable={canRename} striped={position % 2 !== 0} onDragStart={onItemDragStart(chapter.id, item, index)}
                  onClick={() => onClickItem?.(item)} onDoubleClick={() => onDoubleClickItem?.(item)}
                  onPreviewHoldStart={onPreviewHoldStart && (() => onPreviewHoldStart(item))}
                  onPreviewHoldEnd={onPreviewHoldEnd} />
              </Fragment>
            );
          })}
        </div>
      )}
    </div>
  );
};
