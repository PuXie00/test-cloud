import { useMemo, useState, type Dispatch, type DragEvent, type SetStateAction } from "react";
import { usePermissions } from "@/app/auth/permissions";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import { PanelHeader } from "@/app/components/ics/panel-header";
import { cn } from "@/app/components/ui/utils";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import { getProgramRepairIssues } from "@/app/project/project-motion-readiness";
import { useProject } from "@/app/project/use-project";
import { useSequencePreview } from "../../hooks/use-sequence-preview";
import type { ProgramItemInput } from "../action-builder/action-builder-context-types";
import {
  isLibraryDrag,
  isProgramItemDrag,
  readLibraryDrag,
  readProgramItemDrag,
  sequenceProgramItemFromLibrary,
  writeProgramItemDrag,
} from "../action-builder/content-library/library-dnd";
import { formatDurationSeconds, type ProgramNode } from "../action-builder/timeline/timeline-data";
import { useActionBuilder } from "../action-builder/use-action-builder";
import { isForcedTrajectory } from "../forced-trajectory-badge";
import { PROGRAM_SLOTS_PER_PAGE } from "./program-data";
import { ProgramPageHeader } from "./program-page-header";
import { ProgramSequenceRow } from "./program-sequence-row";
import { ChapterRenameButton } from "./chapter-rename-button";
import { programPageCount } from "./program-utils";
import { useProgramNoteItem, type ReadProgramNoteItem } from "./use-program-note-item";

type ItemMeta = {
  kind: "sequence";
  refId: number;
  name: string;
  durationMs: number | null;
  forced: boolean;
  loop: boolean;
};

type AuthoredChapterSectionProps = {
  programId: string;
  chapter: ProgramNode;
  onRename: (name: string) => boolean;
  onSaveItemNote: (index: number, sequenceId: number, text: string) => boolean;
  itemMetaById: Map<string, ItemMeta>;
  onInsert: (chapterId: string, item: ProgramItemInput, index?: number) => void;
  onRemove: (chapterId: string, index: number) => void;
  onMove: (chapterId: string, fromIndex: number, toIndex: number) => void;
  previewSequenceId: number | null;
  onPreview: (sequenceId: number) => void;
  onPreviewHoldStart: (sequenceId: number) => void;
  onPreviewHoldEnd: () => void;
};

const AuthoredPageSection = ({
  chapterId,
  chapterName,
  readNoteItem,
  pageIndex,
  pageTotal,
  items,
  itemIndexOffset,
  itemMetaById,
  dragOverIndex,
  acceptDrag,
  setDragOverIndex,
  handleDropAt,
  previewSequenceId,
  onPreview,
  onPreviewHoldStart,
  onPreviewHoldEnd,
  onSaveItemNote,
  onRemove,
}: {
  chapterId: string;
  chapterName: string;
  readNoteItem: ReadProgramNoteItem;
  pageIndex: number;
  pageTotal: number;
  items: ProgramNode[];
  itemIndexOffset: number;
  itemMetaById: Map<string, ItemMeta>;
  dragOverIndex: number | null;
  acceptDrag: (event: DragEvent) => boolean;
  setDragOverIndex: Dispatch<SetStateAction<number | null>>;
  handleDropAt: (index: number) => (event: DragEvent) => void;
  previewSequenceId: number | null;
  onPreview: (sequenceId: number) => void;
  onPreviewHoldStart: (sequenceId: number) => void;
  onPreviewHoldEnd: () => void;
  onSaveItemNote: AuthoredChapterSectionProps["onSaveItemNote"];
  onRemove: (chapterId: string, index: number) => void;
}) => {
  const [expanded, setExpanded] = useState(true);
  const canEdit = usePermissions().can("program.edit");

  return (
    <div className="flex flex-col">
      <ProgramPageHeader
        pageIndex={pageIndex}
        pageTotal={pageTotal}
        isCurrent={false}
        expanded={expanded}
        onToggle={(event) => {
          event.stopPropagation();
          setExpanded((current) => !current);
        }}
        onSelect={() => setExpanded(true)}
      />
      {expanded &&
        items.map((item, pageItemIndex) => {
          const index = itemIndexOffset + pageItemIndex;
          const sequenceId = Number(item.id);
          const meta = itemMetaById.get(`${item.type}:${item.id}`);
          const name = meta?.name ?? item.name;
          return (
            <ProgramSequenceRow
              key={`${chapterId}:${index}:${item.id}`}
              name={name}
              sequenceId={sequenceId}
              note={item.note}
              chapterName={chapterName}
              itemIndex={index}
              readNoteItem={readNoteItem}
              onSaveNote={canEdit ? (text) => onSaveItemNote(index, sequenceId, text) : undefined}
              durationLabel={
                meta && meta.durationMs !== null ? formatDurationSeconds(meta.durationMs) : null
              }
              forced={meta?.forced === true}
              loop={meta?.loop === true}
              safeGroup={item.runOptions?.safeGroup === true}
              nearest={item.runOptions?.nearest === true}
              reverse={item.runOptions?.reverse === true}
              draggable={canEdit}
              dropActive={dragOverIndex === index}
              striped={pageItemIndex % 2 !== 0}
              ariaSelected={meta?.refId === previewSequenceId}
              onDragStart={(event) =>
                writeProgramItemDrag(event.dataTransfer, { chapterId, index })
              }
              onDragOver={(event) => {
                if (acceptDrag(event)) setDragOverIndex(index);
              }}
              onDragLeave={() =>
                setDragOverIndex((current) => (current === index ? null : current))
              }
              onDrop={handleDropAt(index)}
              onClick={() => {
                if (meta) onPreview(meta.refId);
              }}
              onPreviewHoldStart={meta ? () => onPreviewHoldStart(meta.refId) : undefined}
              onPreviewHoldEnd={onPreviewHoldEnd}
              onRemove={canEdit ? () => onRemove(chapterId, index) : undefined}
            />
          );
        })}
    </div>
  );
};

const AuthoredChapterSection = ({
  programId,
  chapter,
  onRename,
  onSaveItemNote,
  itemMetaById,
  onInsert,
  onRemove,
  onMove,
  previewSequenceId,
  onPreview,
  onPreviewHoldStart,
  onPreviewHoldEnd,
}: AuthoredChapterSectionProps) => {
  const [expanded, setExpanded] = useState(true);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  // 没有「节目编排」只能浏览、预览：不接收拖入，不显示移除
  const canEdit = usePermissions().can("program.edit");
  const readNoteItem = useProgramNoteItem(programId, chapter.id, "authoring");
  const items = chapter.children ?? [];
  const totalPages = programPageCount(items);
  const pages = Array.from({ length: totalPages }, (_, pageIndex) =>
    items.slice(pageIndex * PROGRAM_SLOTS_PER_PAGE, (pageIndex + 1) * PROGRAM_SLOTS_PER_PAGE),
  );

  const acceptDrag = (event: DragEvent) => {
    if (!canEdit) return false;
    if (!isLibraryDrag(event.dataTransfer) && !isProgramItemDrag(event.dataTransfer)) return false;
    event.preventDefault();
    return true;
  };

  const handleDropAt = (index: number) => (event: DragEvent) => {
    if (!canEdit) return;
    event.preventDefault();
    event.stopPropagation();
    setDragOverIndex(null);

    const libraryPayload = readLibraryDrag(event.dataTransfer);
    const programItem = libraryPayload ? sequenceProgramItemFromLibrary(libraryPayload) : null;
    if (programItem) {
      onInsert(chapter.id, programItem, index);
      return;
    }
    const programPayload = readProgramItemDrag(event.dataTransfer);
    if (programPayload && programPayload.chapterId === chapter.id) {
      onMove(chapter.id, programPayload.index, index);
    }
  };

  return (
    <div className="mb-1 rounded-md bg-muted/60">
      <div className="flex h-9 w-full items-center gap-1.5 pr-2 text-foreground transition-colors hover:bg-muted">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(true)}
          className="flex h-full min-w-0 flex-1 items-center gap-1.5 pl-2 text-left"
        >
          <span
            onClick={(event) => {
              event.stopPropagation();
              setExpanded((current) => !current);
            }}
            className="flex h-4 w-4 items-center justify-center"
          >
            {expanded ? (
              <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
            )}
          </span>
          <span className="min-w-0 flex-1 truncate text-body-md font-medium text-foreground">
            {chapter.name}
          </span>
        </button>
        {canEdit && <ChapterRenameButton name={chapter.name} onRename={onRename} />}
        <span className="shrink-0 font-mono text-mono-sm tabular-nums text-muted-foreground">
          {pages.length}页·{items.length}项
        </span>
      </div>

      {expanded && (
        <div className="flex flex-col pb-1">
          {pages.map((pageItems, pageIndex) => (
            <AuthoredPageSection
              key={pageIndex}
              chapterId={chapter.id}
              chapterName={chapter.name}
              readNoteItem={readNoteItem}
              pageIndex={pageIndex}
              pageTotal={pages.length}
              items={pageItems}
              itemIndexOffset={pageIndex * PROGRAM_SLOTS_PER_PAGE}
              itemMetaById={itemMetaById}
              dragOverIndex={dragOverIndex}
              acceptDrag={acceptDrag}
              setDragOverIndex={setDragOverIndex}
              handleDropAt={handleDropAt}
              previewSequenceId={previewSequenceId}
              onPreview={onPreview}
              onPreviewHoldStart={onPreviewHoldStart}
              onPreviewHoldEnd={onPreviewHoldEnd}
              onSaveItemNote={onSaveItemNote}
              onRemove={onRemove}
            />
          ))}

          {canEdit && (
          <div
            onDragOver={(event) => {
              if (acceptDrag(event)) setDragOverIndex(items.length);
            }}
            onDragLeave={() =>
              setDragOverIndex((current) => (current === items.length ? null : current))
            }
            onDrop={handleDropAt(items.length)}
            className={cn(
              "mx-1 mt-0.5 flex h-8 items-center justify-center rounded-sm border border-dashed text-body-sm text-muted-foreground transition-colors",
              dragOverIndex === items.length
                ? "border-primary bg-primary/10 text-primary"
                : "border-border/60",
            )}
          >
            拖入动作序列（可重复）
          </div>
          )}
        </div>
      )}
    </div>
  );
};

type AuthoringProgramPanelProps = { className?: string };

export const AuthoringProgramPanel = ({ className }: AuthoringProgramPanelProps) => {
  const {
    programs,
    sequences,
    handleProgramItemNoteChange,
    handleChapterAdd,
    handleChapterRename,
    handleProgramItemInsert,
    handleProgramItemRemove,
    handleProgramItemMove,
  } = useActionBuilder();
  const { sequenceId: previewSequenceId, togglePreview, startPreview, stopPreview } =
    useSequencePreview();
  const { currentProject } = useProject();
  const document = currentProject?.document;
  const canEdit = usePermissions().can("program.edit");

  const itemMetaById = useMemo(() => {
    const map = new Map<string, ItemMeta>();
    for (const sequence of sequences) {
      let durationMs = 0;
      try {
        durationMs = resolveActionSequence(sequence).totalMs;
      } catch {
        durationMs = 0;
      }
      map.set(`sequence:${sequence.id}`, {
        kind: "sequence",
        refId: sequence.id,
        name: sequence.name,
        durationMs,
        forced: isForcedTrajectory(sequence.trajectoryMode),
        loop: sequence.loop === true,
      });
    }
    return map;
  }, [sequences]);

  return (
    <div
      key={currentProject?.id}
      data-guide="console-authoring-program"
      className={cn("flex min-h-0 flex-1 flex-col", className)}
    >
      <PanelHeader
        title="节目管理"
        extra={
          canEdit ? (
            <button
              data-guide="console-chapter-create"
              type="button"
              aria-label="新建章节"
              onClick={handleChapterAdd}
              className="inline-flex h-7 items-center gap-1 rounded-sm border border-border px-2 text-body-sm text-foreground hover:bg-accent"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden />
              章节
            </button>
          ) : undefined
        }
      />
      <div data-guide="console-action-drop-zone" className="custom-scrollbar min-h-0 flex-1 overflow-y-auto p-2">
        {programs.length === 0 && (
          <div className="flex flex-col items-center gap-3 px-4 py-8 text-center">
            <p className="text-body-sm text-muted-foreground">
              {canEdit ? "暂无节目。新建章节后，把动作序列库的动作序列拖入章节即可编排。" : "暂无节目。"}
            </p>
            {canEdit && <button
              data-guide="console-chapter-create"
              type="button"
              onClick={handleChapterAdd}
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3 text-body-sm font-semibold text-primary-foreground hover:bg-primary/90"
            >
              <Plus className="h-4 w-4" aria-hidden />
              新建章节
            </button>}
          </div>
        )}

        {programs.map((program) => {
          const programIssues = document ? getProgramRepairIssues(document, program.id) : [];
          return (
            <div key={program.id} className="mb-2">
              <div className="flex items-center gap-2 px-1 pb-1 text-label-caps text-muted-foreground">
                <span className="min-w-0 truncate">{program.name}</span>
                {programIssues.length > 0 ? (
                  <span
                    className="shrink-0 text-body-sm text-warning"
                    title={programIssues.map((issue) => issue.message).join("；")}
                    aria-label={programIssues.map((issue) => issue.message).join("；")}
                  >
                    待修复
                  </span>
                ) : null}
              </div>
              {program.note && (
                <p className="whitespace-pre-wrap break-words px-1 pb-2 text-body-sm text-muted-foreground">
                  {program.note}
                </p>
              )}
              {(program.children ?? [])
                .filter((node) => node.type === "chapter")
                .map((chapter) => (
                  <AuthoredChapterSection
                    key={chapter.id}
                    programId={program.id}
                    chapter={chapter}
                    onRename={(name) => handleChapterRename(program.id, chapter.id, name)}
                    onSaveItemNote={(index, sequenceId, text) =>
                      handleProgramItemNoteChange(program.id, chapter.id, index, sequenceId, text)
                    }
                    itemMetaById={itemMetaById}
                    onInsert={handleProgramItemInsert}
                    onRemove={handleProgramItemRemove}
                    onMove={handleProgramItemMove}
                    previewSequenceId={previewSequenceId}
                    onPreview={togglePreview}
                    onPreviewHoldStart={(sequenceId) =>
                      startPreview(sequenceId, { autoplay: true, holdMode: true })
                    }
                    onPreviewHoldEnd={stopPreview}
                  />
                ))}
            </div>
          );
        })}
      </div>
    </div>
  );
};
