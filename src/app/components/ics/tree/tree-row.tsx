import { ChevronDown, ChevronRight } from "lucide-react";
import type { MouseEvent, KeyboardEvent, ReactNode } from "react";
import { cn } from "@/app/components/ui/utils";

export type TreeRowProps = {
  depth: number;
  indent: number;
  label: ReactNode;
  icon?: ReactNode;
  extra?: ReactNode;
  hasChildren: boolean;
  expanded: boolean;
  selected: boolean;
  onToggleExpand: () => void;
  onSelect: (event: MouseEvent | KeyboardEvent) => void;
  rowDragListeners?: React.HTMLAttributes<HTMLDivElement>;
  dropIndicator?: ReactNode;
  rowRef?: React.Ref<HTMLDivElement>;
  rowProps?: React.HTMLAttributes<HTMLDivElement>;
};

export const TreeRow = ({
  depth,
  indent,
  label,
  icon,
  extra,
  hasChildren,
  expanded,
  selected,
  onToggleExpand,
  onSelect,
  rowDragListeners,
  dropIndicator,
  rowRef,
  rowProps,
}: TreeRowProps) => {
  const { onKeyDown: rowKeyDown, className: rowClassName, ...restRowProps } = rowProps ?? {};

  // Enter / 空格选中；方向键、Delete 等交给外层（rowProps 不能把这里覆盖掉）
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onSelect(event);
      return;
    }
    rowKeyDown?.(event);
    rowDragListeners?.onKeyDown?.(event);
  };

  return (
    <div className="relative flex flex-col">
      {dropIndicator}
      <div
        ref={rowRef}
        role="treeitem"
        aria-expanded={hasChildren ? expanded : undefined}
        aria-selected={selected}
        tabIndex={restRowProps.tabIndex ?? -1}
        onClick={(e) => onSelect(e)}
        // 双击有子项的行展开 / 收起（展开按钮、行尾按钮各自拦掉了双击）
        onDoubleClick={() => {
          if (hasChildren) onToggleExpand();
        }}
        {...restRowProps}
        {...rowDragListeners}
        onPointerDown={(event) => {
          restRowProps.onPointerDown?.(event);
          if (event.defaultPrevented) return;
          const target = event.target as Element;
          if (target.closest("button,input")) return;
          if (event.pointerType === "touch" && target.hasAttribute("data-tree-pan")) return;
          if (event.pointerType !== "touch" && event.currentTarget.draggable) return;
          rowDragListeners?.onPointerDown?.(event);
        }}
        onKeyDown={handleKeyDown}
        className={cn(
          "group relative focus-visible:outline-none flex min-h-9 items-center transition-colors pointer-coarse:min-h-11",
          "cursor-pointer border-l-2 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
          rowDragListeners && "touch-pan-y cursor-grab active:cursor-grabbing",
          selected
            ? "border-l-primary bg-primary/15"
            : "border-l-transparent hover:bg-accent",
          rowClassName,
        )}
        style={{
          paddingRight: extra ? 12 : 8,
          paddingLeft: depth === 0 ? 2 : depth * indent - 6,
        }}
      >
        {hasChildren ? (
          <button
            type="button"
            tabIndex={-1}
            aria-label={expanded ? "收起" : "展开"}
            className="flex h-8 w-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground pointer-coarse:h-11 pointer-coarse:w-9"
            onClick={(e) => {
              e.stopPropagation();
              onToggleExpand();
            }}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            {expanded ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
          </button>
        ) : (
          <span data-tree-pan="" className="w-6 shrink-0 self-stretch pointer-coarse:w-9" aria-hidden />
        )}

        {/* 图标和名称可拖动，名称用不完的行宽可直接滑动列表。 */}
        <div data-tree-pan="" className="flex min-w-0 flex-1 self-stretch">
          <div className={cn("flex min-w-0 items-center", rowDragListeners ? "touch-none" : "flex-1")}>
            {icon && <span className="flex shrink-0 text-muted-foreground">{icon}</span>}
            <div className="ml-1.5 flex min-w-0 flex-1 items-center gap-1">{label}</div>
          </div>
        </div>

        {extra && (
          <div
            className="shrink-0"
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            {extra}
          </div>
        )}
      </div>
    </div>
  );
};
