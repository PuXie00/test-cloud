import { useMemo, useRef, useState, type DragEvent } from "react";
import { usePermissions } from "@/app/auth/permissions";
import { ChevronDown, ChevronRight, NotebookPen, Plus, Spline } from "lucide-react";
import { PanelHeader } from "@/app/components/ics/panel-header";
import { Button } from "@/app/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/app/components/ui/dialog";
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
import { ProgramChannelSelector } from "./program-channel-selector";
import { groupProgramIndices } from "./program-utils";
import { ProgramItemNoteDialog } from "./program-item-note-dialog";
import { ProgramSequenceRow } from "./program-sequence-row";
import { ChapterRenameButton } from "./chapter-rename-button";
import { useProgramNoteItem } from "./use-program-note-item";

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
  onSaveChannelNote: (channel: number, text: string) => boolean;
  onEditChannelTransitions: (channel: number) => void;
  onSaveItemNote: (index: number, sequenceId: number, text: string, entryId: string) => boolean;
  itemMetaById: Map<string, ItemMeta>;
  onInsert: (chapterId: string, item: ProgramItemInput, index?: number, programId?: string) => void;
  onRemove: (chapterId: string, index: number, programId?: string, entryId?: string) => void;
  onMove: (chapterId: string, fromIndex: number, toIndex: number, channelIndex?: number, programId?: string, entryId?: string) => void;
  previewSequenceId: number | null;
  onPreview: (sequenceId: number) => void;
  onPreviewHoldStart: (sequenceId: number) => void;
  onPreviewHoldEnd: () => void;
};

const AuthoredChapterSection = ({
  programId, chapter, onRename, onSaveChannelNote, onEditChannelTransitions, onSaveItemNote, itemMetaById,
  onInsert, onRemove, onMove, previewSequenceId, onPreview, onPreviewHoldStart, onPreviewHoldEnd,
}: AuthoredChapterSectionProps) => {
  const [expanded, setExpanded] = useState(true);
  const [channel, setChannel] = useState(0);
  const [dropTarget, setDropTarget] = useState<{ channel: number; index?: number } | null>(null);
  const [noteDraft, setNoteDraft] = useState<{ channel: number; original: string } | null>(null);
  const [itemAction, setItemAction] = useState<
    { entryId: string; kind: "remove" } | { entryId: string; kind: "move"; destination: number } | null
  >(null);
  const noteButton = useRef<HTMLButtonElement>(null);
  const canEdit = usePermissions().can("program.edit");
  const readNoteItem = useProgramNoteItem(programId, chapter.id, "authoring");
  const items = (chapter.children ?? []).filter((node) => node.type === "sequence");
  const channels = groupProgramIndices(items);
  const indices = channels[channel]!;
  const note = chapter.channelNotes?.[channel] ?? "";
  const customized = chapter.channelTransitions?.some((item) => item.channelIndex === channel);
  const location = `${chapter.name} · F${channel + 1}`;
  const actionIndex = items.findIndex(item => item.entryId === itemAction?.entryId);
  const actionItem = items[actionIndex];

  const dragOver = (dest: number, event: DragEvent, index?: number) => {
    if (!canEdit || (!isLibraryDrag(event.dataTransfer) && !isProgramItemDrag(event.dataTransfer))) return;
    event.preventDefault();
    event.stopPropagation();
    setDropTarget({ channel: dest, index });
  };

  const drop = (dest: number, event: DragEvent, index = items.length) => {
    if (!canEdit) return;
    event.preventDefault();
    event.stopPropagation();
    setDropTarget(null);
    const library = readLibraryDrag(event.dataTransfer);
    if (library) {
      const input = sequenceProgramItemFromLibrary(library);
      if (input) onInsert(chapter.id, { ...input, channelIndex: dest }, index, programId);
    } else {
      const source = readProgramItemDrag(event.dataTransfer);
      if (!source || source.chapterId !== chapter.id || source.programId !== programId) return;
      const from = items.findIndex((item) => item.entryId === source.entryId);
      if (from < 0) return;
      onMove(chapter.id, from, index, dest, programId, source.entryId);
    }
    setChannel(dest);
  };

  return (
    <div className="mb-1 rounded-md bg-muted/60">
      <div className="flex h-9 w-full items-center gap-1.5 pr-2 hover:bg-muted">
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
          className="flex h-full min-w-0 flex-1 items-center gap-1.5 pl-2 text-left">
          {expanded ? <ChevronDown className="size-3.5 shrink-0" /> : <ChevronRight className="size-3.5 shrink-0" />}
          <span className="truncate text-body-md font-medium">{chapter.name}</span>
        </button>
        {canEdit && <ChapterRenameButton name={chapter.name} onRename={onRename} />}
        <small className="font-mono text-mono-sm text-muted-foreground">{items.length} 项</small>
      </div>
      {expanded && <>
        <ProgramChannelSelector channels={channels} notes={chapter.channelNotes} selected={channel}
          onSelect={setChannel} dropTarget={dropTarget?.index === undefined ? dropTarget?.channel : null}
          onDragOver={dragOver} onDragLeave={() => setDropTarget(null)} onDrop={drop} />
        <div className="mx-2 flex min-h-8 items-center gap-2">
          <b className="font-mono text-mono-sm">F{channel + 1}</b>
          <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-body-sm text-muted-foreground">{note}</span>
          {canEdit && <button type="button" ref={noteButton} title="编辑通道备注" aria-label={`编辑通道备注 ${location}`}
            onClick={() => setNoteDraft({ channel, original: note })}
            className="inline-flex size-7 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent">
            <NotebookPen className="size-3.5" aria-hidden />
          </button>}
          {canEdit && <button type="button" aria-label={`编辑通道内过渡 ${location}`}
            title={indices.length < 2 ? "通道内至少需要两个动作" : "编辑通道内过渡"}
            disabled={indices.length < 2} onClick={() => onEditChannelTransitions(channel)}
            className={cn(
              "inline-flex size-7 shrink-0 items-center justify-center rounded-sm enabled:hover:bg-accent disabled:opacity-40",
              customized ? "text-primary" : "text-muted-foreground",
            )}>
            <Spline className="size-3.5" aria-hidden />
          </button>}
        </div>
        {indices.map((index, position) => {
          const item = items[index]!;
          const sequenceId = Number(item.id);
          const meta = itemMetaById.get(`${item.type}:${item.id}`);
          const id = item.entryId;
          return (
            <ProgramSequenceRow key={id} entryId={id} name={meta?.name ?? item.name} sequenceId={sequenceId}
              note={item.note} chapterName={location} itemIndex={index} queueIndex={position}
              readNoteItem={readNoteItem} onSaveNote={canEdit ? (text) => onSaveItemNote(index, sequenceId, text, id) : undefined}
              durationLabel={meta?.durationMs != null ? formatDurationSeconds(meta.durationMs) : null}
              forced={meta?.forced} loop={meta?.loop} safeGroup={item.runOptions?.safeGroup}
              nearest={item.runOptions?.nearest} reverse={item.runOptions?.reverse}
              draggable={canEdit} dropActive={dropTarget?.index === index} striped={position % 2 !== 0}
              ariaSelected={meta?.refId === previewSequenceId}
              onDragStart={(event) => writeProgramItemDrag(event.dataTransfer, { chapterId: chapter.id, programId, index, entryId: id })}
              onDragOver={(event) => dragOver(channel, event, index)} onDragLeave={() => setDropTarget(null)}
              onDrop={(event) => drop(channel, event, index)} onClick={meta && (() => onPreview(meta.refId))}
              onPreviewHoldStart={meta && (() => onPreviewHoldStart(meta.refId))} onPreviewHoldEnd={onPreviewHoldEnd}
              onMoveUp={canEdit && position > 0 ? () => onMove(chapter.id, index, indices[position - 1]!, channel, programId) : undefined}
              onMoveDown={canEdit && position + 1 < indices.length ? () => onMove(chapter.id, index, indices[position + 1]! + 1, channel, programId) : undefined}
              onChooseChannel={canEdit ? () => setItemAction({ entryId: id, kind: "move", destination: channel }) : undefined}
              onRemove={canEdit ? () => setItemAction({ entryId: id, kind: "remove" }) : undefined}
            />
          );
        })}
        {canEdit && <div onDragOver={(event) => dragOver(channel, event, items.length)}
          onDragLeave={() => setDropTarget(null)} onDrop={(event) => drop(channel, event)}
          className={cn("mx-1 mt-1 flex min-h-8 items-center justify-center rounded-sm border border-dashed text-body-sm text-muted-foreground",
            dropTarget?.index === items.length ? "border-primary bg-primary/10 text-primary" : "border-border/60")}>
          拖入 F{channel + 1} 队尾
        </div>}
        {noteDraft && canEdit && <ProgramItemNoteDialog title={`通道备注 · ${chapter.name} · F${noteDraft.channel + 1}`}
          subject="通道" note={noteDraft.original} itemChanged={(chapter.channelNotes?.[noteDraft.channel] ?? "") !== noteDraft.original}
          trigger={noteButton.current} onSave={(text) => onSaveChannelNote(noteDraft.channel, text)} onClose={() => setNoteDraft(null)} />}
        {itemAction && actionItem && canEdit && (
          <Dialog open onOpenChange={open => { if (!open) setItemAction(null); }}>
            <DialogContent aria-describedby={undefined} className="gap-3 sm:max-w-sm">
              <DialogHeader><DialogTitle>{itemAction.kind === "move" ? "移动到通道" : "移除节目条目"}</DialogTitle></DialogHeader>
              <p className="text-body-md">
                {chapter.name} · F{actionItem.channelIndex + 1} · 第 {channels[actionItem.channelIndex]!.indexOf(actionIndex) + 1} 项 · {itemMetaById.get(`sequence:${actionItem.id}`)?.name ?? actionItem.name}
              </p>
              {itemAction.kind === "move" && (
                <ProgramChannelSelector channels={channels} notes={chapter.channelNotes} selected={itemAction.destination}
                  onSelect={destination => setItemAction({ ...itemAction, destination })} />
              )}
              <DialogFooter>
                <Button variant="outline" className="pointer-coarse:min-h-10" onClick={() => setItemAction(null)}>取消</Button>
                {itemAction.kind === "move" ? (
                  <Button className="pointer-coarse:min-h-10" disabled={itemAction.destination === actionItem.channelIndex} onClick={() => {
                    onMove(chapter.id, actionIndex, items.length, itemAction.destination, programId, actionItem.entryId);
                    setChannel(itemAction.destination);
                    setItemAction(null);
                  }}>移入 F{itemAction.destination + 1} 队尾</Button>
                ) : (
                  <Button variant="destructive" className="pointer-coarse:min-h-10" onClick={() => {
                    onRemove(chapter.id, actionIndex, programId, actionItem.entryId);
                    setItemAction(null);
                  }}>确认移除</Button>
                )}
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </>}
    </div>
  );
};

type AuthoringProgramPanelProps = { className?: string; title?: string };

export const AuthoringProgramPanel = ({ className, title = "节目管理" }: AuthoringProgramPanelProps) => {
  const {
    programs,
    sequences,
    handleProgramItemNoteChange,
    handleChannelNoteChange,
    handleEditChannelTransitions,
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
        title={title}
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
              {canEdit ? "暂无节目。新建章节后，把动作序列库的动作序列拖入章节的 F 通道即可编排。" : "暂无节目。"}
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
                    onSaveChannelNote={(channel, text) => handleChannelNoteChange(program.id, chapter.id, channel, text)}
                    onEditChannelTransitions={(channel) => handleEditChannelTransitions(program.id, chapter.id, channel)}
                    onSaveItemNote={(index, sequenceId, text, entryId) =>
                      handleProgramItemNoteChange(program.id, chapter.id, index, sequenceId, text, entryId)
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
