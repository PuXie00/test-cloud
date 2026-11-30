import { useState } from "react";
import { usePermissions } from "@/app/auth/permissions";
import { getMotionItemRepairIssue } from "@/app/project/project-motion-readiness";
import { useProject } from "@/app/project/use-project";
import { useConsoleMode } from "../../hooks/use-console-mode";
import type { ChapterItem } from "./program-data";
import { ChapterItemRow } from "./chapter-item-row";
import { ProgramPageHeader } from "./program-page-header";
import type { ReadProgramNoteItem } from "./use-program-note-item";

type PageSectionProps = {
  chapterId: string;
  chapterName: string;
  readNoteItem?: ReadProgramNoteItem;
  pageIndex: number;
  pageTotal: number;
  isCurrent: boolean;
  sequences: ChapterItem[];
  onSaveItemNote?: (index: number, sequenceId: number, text: string) => boolean;
  onClickHeader: () => void;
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
  itemIndexOffset: number;
};

export const PageSection = ({
  chapterId,
  chapterName,
  readNoteItem,
  pageIndex,
  pageTotal,
  isCurrent,
  sequences,
  onSaveItemNote,
  onClickHeader,
  onItemDragStart,
  onDoubleClickItem,
  onClickItem,
  onPreviewHoldStart,
  onPreviewHoldEnd,
  activeSequenceId,
  itemIndexOffset,
}: PageSectionProps) => {
  const { mode } = useConsoleMode();
  const canEdit = usePermissions().can("program.edit") && mode === "rehearsal";
  const { currentProject } = useProject();
  const document = currentProject?.document;
  const [expanded, setExpanded] = useState(isCurrent);

  const handleToggle = (event: React.MouseEvent) => {
    event.stopPropagation();
    setExpanded((current) => !current);
  };

  const resolveItemWarning = (item: ChapterItem) => {
    if (!document) return null;
    return getMotionItemRepairIssue(document, "sequence", item.sequence.id);
  };

  return (
    <div className="flex flex-col">
      <ProgramPageHeader
        pageIndex={pageIndex}
        pageTotal={pageTotal}
        isCurrent={isCurrent}
        expanded={expanded}
        onToggle={handleToggle}
        onSelect={() => {
          onClickHeader();
          setExpanded(true);
        }}
      />

      {expanded && (
        <div className="flex flex-col">
          {sequences.map((item, idx) => {
            const index = itemIndexOffset + idx;
            const issue = resolveItemWarning(item);
            return (
              <ChapterItemRow
                key={`${index}:${item.sequence.id}`}
                item={item}
                chapterName={chapterName}
                itemIndex={index}
                readNoteItem={readNoteItem}
                onSaveNote={canEdit && onSaveItemNote
                  ? (text) => onSaveItemNote(index, item.sequence.id, text)
                  : undefined}
                isActive={item.sequence.id === activeSequenceId}
                hasWarning={Boolean(issue)}
                warningMessage={issue?.message}
                draggable={canEdit}
                striped={idx % 2 !== 0}
                onDragStart={onItemDragStart(chapterId, item, index)}
                onClick={() => onClickItem?.(item)}
                onDoubleClick={() => onDoubleClickItem?.(item)}
                onPreviewHoldStart={
                  onPreviewHoldStart ? () => onPreviewHoldStart(item) : undefined
                }
                onPreviewHoldEnd={onPreviewHoldEnd}
              />
            );
          })}
        </div>
      )}
    </div>
  );
};
