import { ArrowRightLeft, ChevronDown, ChevronUp, EllipsisVertical, NotebookPen, Pencil, Trash2 } from "lucide-react";
import { targetWindow } from "@/app/display/target-window";
import { useEffect, useId, useRef, useState, type DragEvent, type PointerEvent, type ReactNode } from "react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/app/components/ui/dropdown-menu";
import { cn } from "@/app/components/ui/utils";
import type { ProgramItemRef } from "@/app/project/project-document-types";
import { ForcedTrajectoryBadge } from "../forced-trajectory-badge";
import { LoopBadge } from "../loop-badge";
import { SINGLE_FRAME_LABEL, SingleFrameBadge } from "../single-frame-badge";
import { isNestedDragControl, useTouchHtmlDrag } from "../use-touch-html-drag";
import { ProgramItemNoteDialog } from "./program-item-note-dialog";
import type { ReadProgramNoteItem } from "./use-program-note-item";
import {
  NEAREST_LABEL,
  NearestBadge,
  REVERSE_LABEL,
  ReverseBadge,
  SAFE_GROUP_LABEL,
  SafeGroupBadge,
} from "../run-option-badges";

const LONG_PRESS_MS = 400;
const LONG_PRESS_MOVE_PX = 8;

export type ProgramSequenceRowProps = {
  name: string;
  sequenceId: number;
  entryId?: string;
  note?: string;
  chapterName: string;
  itemIndex: number;
  queueIndex?: number;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  onChooseChannel?: () => void;
  readNoteItem?: ReadProgramNoteItem;
  onSaveNote?: (text: string) => boolean;
  durationLabel?: string | null;
  repairMessage?: string | null;
  forced?: boolean;
  loop?: boolean;
  /** 单帧动作：durationLabel 是末次出发时刻 */
  singleFrame?: boolean;
  /** 推子槽运行选项（存于节目条目） */
  safeGroup?: boolean;
  nearest?: boolean;
  reverse?: boolean;
  draggable?: boolean;
  dropActive?: boolean;
  striped?: boolean;
  /** 序号高亮：这一条属于正在编辑的过渡 */
  highlightNumber?: boolean;
  role?: "treeitem";
  ariaSelected?: boolean;
  onDragStart?: (event: DragEvent) => void;
  onDragOver?: (event: DragEvent) => void;
  onDragLeave?: () => void;
  onDrop?: (event: DragEvent) => void;
  onClick?: () => void;
  onDoubleClick?: () => void;
  onPreviewHoldStart?: () => void;
  onPreviewHoldEnd?: () => void;
  onRemove?: () => void;
  /** 去动作页编辑这条动作 */
  onEdit?: () => void;
  /** 窄列表把各项操作收进「更多」菜单；onNote 打开备注，没有编辑权限时不给 */
  menu?: (onNote?: () => void) => ReactNode;
};

export const ProgramSequenceRow = ({
  name,
  sequenceId,
  entryId,
  note,
  chapterName,
  itemIndex,
  queueIndex = itemIndex,
  onMoveUp,
  onMoveDown,
  onChooseChannel,
  readNoteItem,
  onSaveNote,
  durationLabel,
  repairMessage,
  forced = false,
  loop = false,
  singleFrame = false,
  safeGroup = false,
  nearest = false,
  reverse = false,
  draggable = false,
  dropActive = false,
  striped = false,
  highlightNumber = false,
  role,
  ariaSelected,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
  onClick,
  onDoubleClick,
  onPreviewHoldStart,
  onPreviewHoldEnd,
  onRemove,
  onEdit,
  menu,
}: ProgramSequenceRowProps) => {
  const startTouchDrag = useTouchHtmlDrag({ inList: true });
  const [editingNote, setEditingNote] = useState<{ item?: ProgramItemRef; note?: string }>();
  const noteButton = useRef<HTMLButtonElement>(null);
  const noteId = useId();
  const itemNumber = queueIndex + 1;
  const noteLocation = `${chapterName} · 第 ${itemNumber} 项`;
  const warning = repairMessage ?? undefined;
  // 单帧没有就近和反向，条目上原来存着的不起作用
  const showNearest = nearest && !singleFrame;
  const showReverse = reverse && !singleFrame;
  const accessibleLabel = [
    name,
    singleFrame ? SINGLE_FRAME_LABEL : null,
    forced ? "强制轨迹" : null,
    loop ? "循环" : null,
    safeGroup ? SAFE_GROUP_LABEL : null,
    showNearest ? NEAREST_LABEL : null,
    showReverse ? REVERSE_LABEL : null,
    warning,
  ]
    .filter(Boolean)
    .join("，");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startPointRef = useRef<{ x: number; y: number } | null>(null);
  const holdActiveRef = useRef(false);
  const suppressClickRef = useRef(false);
  const pressedControl = useRef(false);
  const touchPress = useRef(false);

  const clearTimer = () => {
    if (timerRef.current != null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  useEffect(() => () => clearTimer(), []);

  const endHold = () => {
    clearTimer();
    if (!holdActiveRef.current) return;
    holdActiveRef.current = false;
    onPreviewHoldEnd?.();
    suppressClickRef.current = true;
  };

  const handlePointerDown = (event: PointerEvent) => {
    if (!onPreviewHoldStart || event.button !== 0) return;
    if (event.target instanceof targetWindow(event.currentTarget).Element && event.target.closest("[data-row-chrome]")) return;
    suppressClickRef.current = false;
    startPointRef.current = { x: event.clientX, y: event.clientY };
    holdActiveRef.current = false;
    clearTimer();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      holdActiveRef.current = true;
      onPreviewHoldStart();
    }, LONG_PRESS_MS);
  };

  const handlePointerMove = (event: PointerEvent) => {
    const start = startPointRef.current;
    if (!start || (timerRef.current == null && !holdActiveRef.current)) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.hypot(dx, dy) > LONG_PRESS_MOVE_PX) endHold();
  };

  const handleClick = () => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    onClick?.();
  };

  const openNote = onSaveNote && readNoteItem && (() => {
    // 工程和列表可能先后刷新，先确认工程条目与点击的行一致。
    const item = readNoteItem(itemIndex, "rendered", entryId);
    const matchesRow = item?.refId === sequenceId && item.note === note
      && (item.runOptions?.safeGroup === true) === safeGroup
      && (item.runOptions?.nearest === true) === nearest
      && (item.runOptions?.reverse === true) === reverse;
    setEditingNote({ item: matchesRow ? item : undefined, note });
  });

  const optionBadges = (
    <>
      {forced ? <ForcedTrajectoryBadge /> : null}
      {loop ? <LoopBadge /> : null}
      {safeGroup ? <SafeGroupBadge /> : null}
      {showNearest ? <NearestBadge /> : null}
      {showReverse ? <ReverseBadge /> : null}
    </>
  );

  const row = (
    <div
      role={role}
      draggable={draggable}
      onPointerDownCapture={(event) => {
        pressedControl.current = isNestedDragControl(event.currentTarget, event.target);
        touchPress.current = event.pointerType === "touch";
      }}
      onTouchStart={startTouchDrag}
      onDragStart={(event) => {
        // 鼠标按住已在预览时不再拖动；手指要先按住才能上下拖，拖动就结束预览
        if (pressedControl.current || !draggable
          || (!touchPress.current && (holdActiveRef.current || suppressClickRef.current))) {
          event.preventDefault();
          return;
        }
        endHold();
        onDragStart?.(event);
      }}
      aria-selected={ariaSelected ? true : undefined}
      aria-label={accessibleLabel}
      aria-describedby={note ? noteId : undefined}
      title={warning}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      onClick={handleClick}
      onDoubleClick={onDoubleClick}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endHold}
      onPointerLeave={endHold}
      onPointerCancel={endHold}
      onContextMenu={(event) => event.preventDefault()}
      className={cn(
        "group mx-1 flex min-h-[40px] min-w-0 shrink-0 cursor-pointer items-center gap-2 rounded-sm border-l-2 border-t-2 px-2 transition-colors",
        draggable && "cursor-grab touch-pan-y select-none active:cursor-grabbing",
        dropActive ? "border-t-primary" : "border-t-transparent",
        ariaSelected ? "border-l-primary bg-accent" : "border-l-transparent",
        !ariaSelected && (striped ? "bg-accent/40" : "bg-input-background"),
        "hover:bg-accent",
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2 self-stretch">
        {/* 不用 cn：tailwind-merge 会把 text-mono-sm 当成颜色类，被颜色覆盖后丢掉字号 */}
        <span className={`shrink-0 font-mono text-mono-sm tabular-nums ${highlightNumber ? "text-primary" : "text-muted-foreground"}`}>
          {itemNumber}
        </span>
        <div className="min-w-0 flex-1 py-1">
          <div className="truncate text-body-sm text-foreground">{name}</div>
          {/* 和推子槽一样「单帧」带着图标，放在名称下面：排在同一行会把名称挤成省略号 */}
          {singleFrame && <div className="flex items-center gap-1.5"><SingleFrameBadge />{optionBadges}</div>}
          {note && (
            <p id={noteId} className="whitespace-pre-wrap break-words text-body-sm text-muted-foreground">{note}</p>
          )}
        </div>
      </div>
      {singleFrame ? null : optionBadges}
      {warning ? (
        <span className="shrink-0 text-body-sm text-warning">待修复</span>
      ) : null}
      {durationLabel ? (
        <span className="shrink-0 font-mono text-mono-sm tabular-nums text-muted-foreground" title={singleFrame ? "末次出发" : undefined}>
          {durationLabel}
        </span>
      ) : null}
      {draggable && onChooseChannel && (
        <button
          data-row-chrome=""
          type="button"
          aria-label={`移动 ${name} 到通道`}
          aria-haspopup="dialog"
          title="移动到通道"
          onClick={(event) => { event.stopPropagation(); onChooseChannel(); }}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent pointer-coarse:size-10"
        >
          <ArrowRightLeft className="size-3.5" aria-hidden />
        </button>
      )}
      {openNote && !menu && (
        <button
          ref={noteButton}
          type="button"
          data-row-chrome=""
          aria-label={`编辑动作备注 ${name}（${noteLocation}）`}
          aria-haspopup="dialog"
          title="编辑动作备注"
          onClick={(event) => {
            event.stopPropagation();
            openNote();
          }}
          onDoubleClick={(event) => event.stopPropagation()}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <NotebookPen className="size-3.5" aria-hidden />
        </button>
      )}
      {(onMoveUp || onMoveDown) && (
        <span className="flex shrink-0 flex-col">
          {([[onMoveUp, ChevronUp, "上移"], [onMoveDown, ChevronDown, "下移"]] as const).map(([move, Icon, label]) => (
            <button key={label} type="button" data-row-chrome="" disabled={!move}
              aria-label={`${label} ${name}`} title={label}
              onClick={(event) => { event.stopPropagation(); move?.(); }}
              className="inline-flex h-5 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30">
              <Icon className="size-3.5" aria-hidden />
            </button>
          ))}
        </span>
      )}
      {onRemove ? (
        <button
          data-guide="console-action-remove"
          type="button"
          data-row-chrome=""
          aria-label={`移除 ${name}`}
          title="移除节目条目"
          aria-haspopup="dialog"
          onClick={(event) => {
            event.stopPropagation();
            onRemove();
          }}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-destructive pointer-coarse:size-10"
        >
          <Trash2 className="size-3.5" aria-hidden />
        </button>
      ) : null}
      {onEdit && (
        <button
          type="button"
          data-row-chrome=""
          aria-label={`编辑动作 ${name}`}
          title="到动作页编辑"
          onClick={(event) => { event.stopPropagation(); onEdit(); }}
          onDoubleClick={(event) => event.stopPropagation()}
          className="-mr-1 inline-flex size-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground pointer-coarse:size-10"
        >
          <Pencil className="size-3.5" aria-hidden />
        </button>
      )}
      {menu && (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <button
              ref={noteButton}
              type="button"
              data-row-chrome=""
              aria-label={`更多操作 ${name}（${noteLocation}）`}
              title="更多操作"
              onClick={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
              className="-mr-1 inline-flex size-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground pointer-coarse:size-10"
            >
              <EllipsisVertical className="size-4" aria-hidden />
            </button>
          </DropdownMenuTrigger>
          {/* 菜单在浮层里，React 事件仍会冒泡到这一行：拦住，免得触发预览、长按 */}
          <DropdownMenuContent align="end" data-row-chrome="" className="min-w-40 border-border bg-card text-foreground"
            onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}>
            {menu(openNote || undefined)}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );

  return (
    <>
      {row}
      {editingNote && onSaveNote && readNoteItem && (
        <ProgramItemNoteDialog
          title={`动作备注 · ${noteLocation} · ${name}`}
          note={editingNote.note}
          itemChanged={!editingNote.item || editingNote.item !== readNoteItem(itemIndex, "rendered", entryId)}
          onSave={(text) => editingNote.item && editingNote.item === readNoteItem(itemIndex, "current", entryId)
            ? onSaveNote(text)
            : "item-changed"}
          onClose={() => setEditingNote(undefined)}
          trigger={noteButton.current}
        />
      )}
    </>
  );
};
