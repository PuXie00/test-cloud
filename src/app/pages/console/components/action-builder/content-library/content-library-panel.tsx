import { useDisplayDocument } from "@/app/display/display-document";
import { usePermissions } from "@/app/auth/permissions";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent,
} from "react";
import { ArrowLeftRight, ListClock, Plus, Search, X } from "lucide-react";
import { PanelHeader } from "@/app/components/ics/panel-header";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/app/components/ui/dialog";
import { Button } from "@/app/components/ui/button";
import { ProgramChannelSelector } from "../../program-panel/program-channel-selector";
import { useTouchHtmlDrag } from "../../use-touch-html-drag";
import { groupProgramIndices } from "../../program-panel/program-utils";
import { cn } from "@/app/components/ui/utils";
import { useActionBuilder } from "../use-action-builder";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import { getSequenceContentRepairIssue } from "@/app/project/project-motion-readiness";
import { useProject } from "@/app/project/use-project";
import type { ProjectDocument } from "@/app/project/project-document-types";
import {
  countSequenceBlocks,
  formatDurationSeconds,
  type ProgramNode,
} from "../timeline/timeline-data";
import { isAdditiveClick } from "../timeline/suppress-click";
import { ForcedTrajectoryBadge, isForcedTrajectory } from "../../forced-trajectory-badge";
import { LoopBadge } from "../../loop-badge";
import { SINGLE_FRAME_LABEL, SingleFrameBadge } from "../../single-frame-badge";
import { isSingleFrame } from "@/app/project/action-sequence/single-frame-shape";
import { writeLibraryDrag, writeSequenceRefDrag } from "./library-dnd";
import { ClipboardContextMenu } from "../action-clipboard-menu";
import { SequenceNameDialog } from "./sequence-name-dialog";
import { useGoToSequence } from "../go-to-sequence";

type LibraryEntry = { kind: "sequence"; sequence: ActionSequenceConfig };

/** 按编辑器里看到的内容（有草稿用草稿）判断 */
const sequenceNeedsRepair = (
  sequence: ActionSequenceConfig,
  document: ProjectDocument | null | undefined,
): boolean => {
  if (sequence.blocks.length === 0) return true;
  if (!document) return false;
  return getSequenceContentRepairIssue(document, sequence) !== null;
};

const sequenceDurationMs = (sequence: ActionSequenceConfig): number => {
  try {
    return resolveActionSequence(sequence).totalMs;
  } catch {
    return 0;
  }
};

const collectChapters = (programs: ProgramNode[]) =>
  programs.flatMap((program) => (program.children ?? [])
    .filter((node) => node.type === "chapter")
    .map((chapter) => ({ program, chapter })));

const AddToProgramDialog = ({ entry, programs, onClose, onInsert }: {
  entry: ActionSequenceConfig;
  programs: ProgramNode[];
  onClose: () => void;
  onInsert: (programId: string, chapterId: string, channel: number) => void;
}) => {
  const chapters = collectChapters(programs);
  const [target, setTarget] = useState(() => chapters[0]);
  const [channel, setChannel] = useState(0);
  const selected = chapters.findIndex(({ program, chapter }) =>
    program.id === target?.program.id && chapter.id === target?.chapter.id);
  const destination = chapters[selected];
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent aria-describedby={undefined} className="sm:max-w-sm">
        <DialogHeader><DialogTitle>加入节目 · {entry.name}</DialogTitle></DialogHeader>
        {destination ? <>
          <select aria-label="目标章节" value={selected} onChange={(event) => setTarget(chapters[Number(event.target.value)])}
            className="w-full rounded-sm bg-input-background p-2 text-body-sm">
            {chapters.map(({ program, chapter }, i) => <option key={JSON.stringify([program.id, chapter.id])} value={i}>
              {program.name} / {chapter.name}
            </option>)}
          </select>
          <ProgramChannelSelector channels={groupProgramIndices(destination.chapter.children?.filter((child) => child.type === "sequence") ?? [])}
            notes={destination.chapter.channelNotes} selected={channel} onSelect={setChannel} />
          <Button onClick={() => { onInsert(destination.program.id, destination.chapter.id, channel); onClose(); }}>
            加入 F{channel + 1} 队尾
          </Button>
        </> : <p className="text-body-sm text-muted-foreground">暂无章节，请先在节目管理中新建</p>}
      </DialogContent>
    </Dialog>
  );
};

export const ContentLibraryPanel = ({ className }: { className?: string }) => {
  const startTouchDrag = useTouchHtmlDrag({ inList: true });
  const view = useDisplayDocument().defaultView ?? window;
  const {
    sequences,
    draftSequenceIds,
    dockMode,
    selectedSequenceId,
    programs,
    selectedObjectIds,
    handleSequenceSelect,
    handleCreateSequence,
    handleProgramItemInsert,
    foreignSequenceName,
    handleSequenceCopy,
    handleSequencePaste,
    handleReferencePair,
    handleInsertSequenceRef,
  } = useActionBuilder();
  const { currentProject } = useProject();
  const document = currentProject?.document;
  // 新建、另存、改名、粘贴要「编辑动作序列」；拖进章节 / 推子、添加到章节要「节目编排」；浏览、复制、预览人人可用
  const { can } = usePermissions();
  const canEdit = can("action.edit");
  const canProgram = can("program.edit");
  const canDrag = canProgram || canEdit;
  // 「去这里」会让设备动：和 GO 一样要「手动运动」
  const canMove = can("control.manual");
  const goToSequence = useGoToSequence();

  const [search, setSearch] = useState("");
  const [chapterMenuFor, setChapterMenuFor] = useState<number | null>(null);
  /** 右键点到的序列；点在空白处为 null */
  const [menuSequenceId, setMenuSequenceId] = useState<number | null>(null);
  /** 正在取名的序列：重命名，或另存成一条新的 */
  const [naming, setNaming] = useState<{ sequenceId: number; saveAs?: boolean } | null>(null);
  const [referencePick, setReferencePick] = useState<{ firstId?: number } | null>(null);
  const picking = canEdit && referencePick !== null;
  const first = picking ? sequences.find((item) => item.id === referencePick.firstId) : undefined;

  const menuEntry = sequences.find((sequence) => sequence.id === chapterMenuFor);

  // 新建、另存或从控制页跳来编辑时，打开的那一条可能在列表视野外
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selectedSequenceId === null) return;
    listRef.current?.querySelector(`[data-sequence-id="${selectedSequenceId}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [selectedSequenceId]);

  const entries = useMemo((): LibraryEntry[] => {
    const term = search.trim().toLowerCase();
    return sequences
      .map((sequence): LibraryEntry => ({ kind: "sequence", sequence }))
      .filter((entry) => !term || entry.sequence.name.toLowerCase().includes(term));
  }, [sequences, search]);

  const handleRowClick = (entry: LibraryEntry, event?: MouseEvent<HTMLElement>) => {
    if (chapterMenuFor !== null) return;
    const id = entry.sequence.id;
    if (canEdit && (picking || (event && isAdditiveClick(event)))) {
      // 双箭头从第一条开始选；Ctrl/⌘ 点另一条时，直接用已打开的动作作第一条。
      const opened = !picking && dockMode === "sequence" && selectedSequenceId !== id
        ? sequences.find((item) => item.id === selectedSequenceId && item.blocks.length > 0)
        : undefined;
      const from = first ?? opened;
      if (!from) {
        setReferencePick({ firstId: id });
      } else if (from.id === id) {
        setReferencePick(null);
      } else if (handleReferencePair(from.id, id)) {
        setReferencePick(null);
        setSearch("");
      }
      return;
    }
    if (dockMode === "sequence" && selectedSequenceId === entry.sequence.id) {
      handleSequenceSelect(null);
      return;
    }
    handleSequenceSelect(entry.sequence.id);
  };

  // 拖进节目章节要「节目编排」；拖到时间轴上引用要「编辑动作序列」
  const handleRowDragStart = (entry: LibraryEntry) => (event: DragEvent) => {
    setChapterMenuFor(null);
    if (canProgram) writeLibraryDrag(event.dataTransfer, { kind: "sequence", id: entry.sequence.id });
    if (canEdit) writeSequenceRefDrag(event.dataTransfer, entry.sequence.id);
  };

  const sequenceIdAt = (target: EventTarget | null): number | null => {
    const row =
      target instanceof view.Element ? target.closest<HTMLElement>("[data-sequence-id]") : null;
    const id = row ? Number(row.dataset.sequenceId) : NaN;
    return Number.isFinite(id) ? id : null;
  };

  const rememberMenuTarget = (event: MouseEvent<HTMLElement>) => {
    setMenuSequenceId(sequenceIdAt(event.target));
  };

  const menuSequence = sequences.find((sequence) => sequence.id === menuSequenceId);

  const renderRow = (entry: LibraryEntry) => {
    const id = entry.sequence.id;
    const needsRepair = sequenceNeedsRepair(entry.sequence, document);
    const unsaved = draftSequenceIds.has(id);
    const selected = picking ? first?.id === id : dockMode === "sequence" && selectedSequenceId === id;
    const forced = isForcedTrajectory(entry.sequence.trajectoryMode);
    const singleFrame = isSingleFrame(entry.sequence);
    const loop = entry.sequence.loop === true && !singleFrame;
    const rowLabel = [
      entry.sequence.name,
      singleFrame ? SINGLE_FRAME_LABEL : null,
      forced ? "强制轨迹" : null,
      loop ? "循环" : null,
      unsaved ? "未保存" : null,
      needsRepair ? "待修复" : null,
    ]
      .filter(Boolean)
      .join("，");

    return (
      <div
        key={`${entry.kind}:${id}`}
        role="button"
        tabIndex={0}
        data-sequence-id={id}
        aria-label={rowLabel}
        aria-pressed={selected}
        draggable={canDrag}
        onTouchStart={startTouchDrag}
        onDragStart={canDrag ? handleRowDragStart(entry) : undefined}
        onClick={(event) => handleRowClick(entry, event)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            handleRowClick(entry);
          }
        }}
        className={cn(
          "flex min-h-[44px] min-w-0 cursor-pointer touch-pan-y select-none items-center gap-2 border-l-2 px-2 text-left transition-colors",
          selected
            ? "border-l-primary bg-muted"
            : "border-l-transparent hover:bg-muted/30",
        )}
      >
        <ListClock className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />

        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5 pt-1.5">
            <p
              title={selected && canEdit && !picking ? "点击重命名" : undefined}
              // 已选中的序列点名字重命名，不取消选中
              onClick={(event) => {
                if (!selected || chapterMenuFor !== null || !canEdit || picking || isAdditiveClick(event)) return;
                event.stopPropagation();
                setNaming({ sequenceId: id });
              }}
              className={cn(
                "min-w-0 truncate text-body-sm",
                selected ? cn("font-medium text-primary", canEdit && !picking && "cursor-text") : "text-foreground/90",
              )}
            >
              {entry.sequence.name}
            </p>
            {forced ? <ForcedTrajectoryBadge /> : null}
            {loop ? <LoopBadge /> : null}
          </div>
          <p className="pb-1.5 font-mono text-[10px] tabular-nums text-muted-foreground">
            {/* 单帧没有编排好的时长，这里只标单帧 */}
            {singleFrame ? <SingleFrameBadge className="align-middle" /> : formatDurationSeconds(sequenceDurationMs(entry.sequence))}
            {` · ${countSequenceBlocks(entry.sequence)} 块`}
            {unsaved ? (
              <span className="ml-1.5 font-sans text-body-sm text-warning">未保存</span>
            ) : null}
            {needsRepair ? (
              <span className="ml-1.5 font-sans text-body-sm text-warning">待修复</span>
            ) : null}
          </p>
        </div>
      </div>
    );
  };

  return (
    <aside data-guide="console-action-library" className={cn("flex flex-col overflow-hidden rounded-lg bg-card", className)}>
      <PanelHeader
        title="动作序列库"
        className="pointer-coarse:min-h-10"
        extra={
          <>
            {canEdit && (
              <button type="button" aria-label="引用两个序列" title="按顺序引用两个序列（也可 Ctrl 多选）"
                aria-pressed={picking}
                onClick={() => setReferencePick(picking ? null : {})}
                className="inline-flex size-7 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent aria-pressed:bg-accent aria-pressed:text-primary pointer-coarse:size-10">
                <ArrowLeftRight className="size-4" aria-hidden />
              </button>
            )}
            {canEdit && (
              <button
                data-guide="console-action-template-create"
                type="button"
                aria-label="新建动作序列"
                onClick={() => {
                  setReferencePick(null);
                  handleCreateSequence(selectedObjectIds);
                }}
                className="inline-flex size-7 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground pointer-coarse:size-10"
              >
                <Plus className="h-4 w-4" aria-hidden />
              </button>
            )}
          </>
        }
      />

      <div className="shrink-0 px-2 py-1.5">
        <div className="flex items-center gap-2 rounded-sm bg-input-background px-2 py-1.5">
          <Search className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
          <input
            type="search"
            placeholder="搜索…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label="搜索动作序列库"
            className="w-full bg-transparent text-body-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
        </div>
      </div>

      {picking && (
        <div className="flex shrink-0 items-center gap-2 bg-muted px-3 py-1 text-body-sm">
          <span role="status" className="min-w-0 flex-1 truncate">
            {first ? `选择第二条序列 · 已选「${first.name}」` : "选择第一条序列"}
          </span>
          <button type="button" aria-label="取消引用" onClick={() => setReferencePick(null)}
            className="inline-flex size-7 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent pointer-coarse:size-10">
            <X className="size-4" aria-hidden />
          </button>
        </div>
      )}

      <ClipboardContextMenu
        // 本工程里复制一条用「另存」，一步完成；复制、粘贴只用来把动作带到别的工程
        copyLabel="复制到其它工程"
        canCopy={menuSequence !== undefined}
        onCopy={() => {
          if (menuSequence) handleSequenceCopy(menuSequence.id);
        }}
        pasteLabel={`粘贴「${foreignSequenceName}」`}
        onPaste={canEdit && foreignSequenceName ? handleSequencePaste : undefined}
        onContextMenu={rememberMenuTarget}
        // 序列只走右键菜单；Ctrl+C / V 留给时间轴动作块
        showShortcuts={false}
        actions={[
          ...(canProgram ? [{
            label: "加入节目通道", disabled: !menuSequence,
            onSelect: () => { if (menuSequence) setChapterMenuFor(menuSequence.id); },
          }] : []),
          ...(canEdit
            ? [
                {
                  label: menuSequence ? `另存「${menuSequence.name}」` : "另存",
                  disabled: menuSequence === undefined,
                  onSelect: () => {
                    if (menuSequence) setNaming({ sequenceId: menuSequence.id, saveAs: true });
                  },
                },
                {
                  label: menuSequence ? `重命名「${menuSequence.name}」` : "重命名",
                  disabled: menuSequence === undefined,
                  onSelect: () => {
                    if (menuSequence) setNaming({ sequenceId: menuSequence.id });
                  },
                },
              ]
            : []),
          // 正在编另一条序列时：在它的游标处引用这一条（拖到时间轴上也行）
          ...(canEdit && dockMode === "sequence" && selectedSequenceId !== null
            ? [
                {
                  label: menuSequence ? `在游标处引用「${menuSequence.name}」` : "在游标处引用",
                  disabled: menuSequence === undefined || menuSequence.id === selectedSequenceId,
                  onSelect: () => {
                    if (menuSequence) handleInsertSequenceRef(menuSequence.id);
                  },
                },
              ]
            : []),
          ...(canMove && goToSequence
            ? [
                {
                  label: menuSequence ? `去「${menuSequence.name}」的起点` : "去这里",
                  disabled: menuSequence === undefined,
                  onSelect: () => {
                    if (menuSequence) goToSequence?.(menuSequence);
                  },
                },
              ]
            : []),
        ]}
      >
        <div
          ref={listRef}
          className="custom-scrollbar min-h-0 flex-1 touch-pan-y overflow-y-auto py-1 outline-none"
          role="listbox"
          onPointerDownCapture={rememberMenuTarget}
          aria-label="动作序列库列表"
          tabIndex={-1}
        >
          {entries.length === 0 ? (
            <p className="px-3 py-6 text-center text-body-sm text-muted-foreground">
              {search ? "没有匹配的内容" : canEdit ? "暂无内容，选中物体后从右上角新建" : "暂无内容"}
            </p>
          ) : (
            entries.map(renderRow)
          )}
        </div>
      </ClipboardContextMenu>
      {canProgram && menuEntry && <AddToProgramDialog entry={menuEntry} programs={programs}
        onClose={() => setChapterMenuFor(null)}
        onInsert={(programId, chapterId, channelIndex) => handleProgramItemInsert(
          chapterId, { kind: "sequence", refId: menuEntry.id, channelIndex }, undefined, programId,
        )} />}
      {canEdit && naming && <SequenceNameDialog {...naming} onClose={() => setNaming(null)} />}
    </aside>
  );
};
