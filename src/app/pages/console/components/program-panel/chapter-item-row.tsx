import { formatDurationSeconds } from "../action-builder/timeline/timeline-data";
import type { ChapterItem } from "./program-data";
import { ProgramSequenceRow } from "./program-sequence-row";
import { isForcedTrajectory } from "../forced-trajectory-badge";
import type { ReadProgramNoteItem } from "./use-program-note-item";

type ChapterItemRowProps = {
  item: ChapterItem;
  entryId?: string;
  chapterName: string;
  itemIndex: number;
  queueIndex?: number;
  readNoteItem?: ReadProgramNoteItem;
  onSaveNote?: (text: string) => boolean;
  isActive?: boolean;
  hasWarning?: boolean;
  warningMessage?: string;
  draggable?: boolean;
  striped?: boolean;
  onClick?: () => void;
  onDoubleClick?: () => void;
  onPreviewHoldStart?: () => void;
  onPreviewHoldEnd?: () => void;
  onDragStart?: (event: React.DragEvent) => void;
};

export const ChapterItemRow = ({
  item,
  entryId,
  chapterName,
  itemIndex,
  queueIndex,
  readNoteItem,
  onSaveNote,
  isActive,
  hasWarning,
  warningMessage,
  draggable = true,
  striped = false,
  onClick,
  onDoubleClick,
  onPreviewHoldStart,
  onPreviewHoldEnd,
  onDragStart,
}: ChapterItemRowProps) => {
  const name = item.sequence.name;
  const durationMs = item.sequence.durationMs;
  const repairMessage = warningMessage ?? (hasWarning ? "待修复" : null);

  return (
    <ProgramSequenceRow
      role="treeitem"
      name={name}
      sequenceId={item.sequence.id}
      entryId={entryId}
      note={item.note}
      chapterName={chapterName}
      itemIndex={itemIndex}
      queueIndex={queueIndex}
      readNoteItem={readNoteItem}
      onSaveNote={onSaveNote}
      durationLabel={formatDurationSeconds(durationMs)}
      repairMessage={repairMessage}
      forced={isForcedTrajectory(item.sequence.trajectoryMode)}
      loop={item.sequence.loop === true}
      safeGroup={item.runOptions?.safeGroup === true}
      nearest={item.runOptions?.nearest === true}
      reverse={item.runOptions?.reverse === true}
      draggable={draggable}
      striped={striped}
      ariaSelected={isActive}
      onDragStart={onDragStart}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onPreviewHoldStart={onPreviewHoldStart}
      onPreviewHoldEnd={onPreviewHoldEnd}
    />
  );
};
