import { useEffect, useRef, useState, type ReactNode } from "react";
import { Bookmark, ChevronDown, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/app/components/ui/dropdown-menu";
import { cn } from "@/app/components/ui/utils";
import type { GridSizeM, HoistLabelMode, MotionPathMode, ViewportLayout } from "@/app/viz3d";
import {
  parseHoistLabelMode,
  parseMotionPathMode,
  readStoredHoistLabelMode,
  readStoredMotionPathMode,
  writeStoredHoistLabelMode,
  writeStoredMotionPathMode,
} from "@/app/viz3d";
import { GRID_SIZE_PRESETS, isGridSizeM } from "@/app/viz3d/helpers/grid-config";
import { useViz3DContext } from "../Viz3DProvider";
import { LAYOUT_OPTIONS } from "./viewport-cell-labels";
import { ViewportBookmarksDialog } from "./ViewportBookmarksDialog";
import {
  applyViewportBookmark,
  captureViewportBookmark,
  readViewportBookmarks,
  type ViewportBookmark,
} from "./viewport-bookmarks";

export const MENU_CONTENT_CLASS =
  "z-[200] min-w-[11rem] overflow-visible border border-border bg-card p-1 text-foreground shadow-[0_4px_24px_rgba(0,0,0,0.4)] data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-100 data-[state=open]:duration-75 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-100 data-[state=closed]:duration-75 data-[side=bottom]:slide-in-from-top-0 data-[side=left]:slide-in-from-right-0 data-[side=right]:slide-in-from-left-0 data-[side=top]:slide-in-from-bottom-0";

const FLYOUT_PANEL_CLASS =
  "absolute left-full top-0 z-[201] ml-0.5 min-w-[8rem] rounded-md border border-border bg-card p-1 text-foreground shadow-[0_4px_24px_rgba(0,0,0,0.4)]";

export const MENU_ITEM_CLASS = "text-body-sm";

const SUB_TRIGGER_CLASS =
  "flex cursor-default select-none items-center rounded-sm px-2 py-1.5 text-body-sm outline-hidden transition-colors hover:bg-accent hover:text-accent-foreground";

const GRID_SIZE_OPTIONS: { label: string; size: GridSizeM }[] = GRID_SIZE_PRESETS.map((size) => ({
  label: `${size} m`,
  size,
}));

const LABEL_MODE_OPTIONS: { label: string; mode: HoistLabelMode }[] = [
  { label: "吊点序号", mode: "hoist" },
  { label: "电机序号", mode: "motor" },
];

const MOTION_PATH_OPTIONS: { label: string; mode: MotionPathMode }[] = [
  { label: "选中的", mode: "selected" },
  { label: "全部", mode: "all" },
  { label: "关", mode: "off" },
];

type FlyoutId = "region" | "grid" | "label" | "path";

type ViewMenuFlyoutProps = {
  label: string;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  onPointerGuard?: (event: { stopPropagation(): void }) => void;
  children: ReactNode;
};

/** 同面板 flyout：外观同子菜单，无 Radix Sub 悬停延迟与双层动画 */
const ViewMenuFlyout = ({
  label,
  open,
  onOpen,
  onClose,
  onPointerGuard,
  children,
}: ViewMenuFlyoutProps) => {
  const leaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearLeaveTimer = () => {
    if (leaveTimerRef.current != null) {
      clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
  };

  const handleEnter = () => {
    clearLeaveTimer();
    onOpen();
  };

  const handleLeave = () => {
    clearLeaveTimer();
    leaveTimerRef.current = setTimeout(onClose, 60);
  };

  useEffect(() => () => clearLeaveTimer(), []);

  return (
    <div
      className="relative"
      onPointerEnter={(event) => { if (event.pointerType === "mouse") handleEnter(); }}
      onPointerLeave={(event) => { if (event.pointerType === "mouse") handleLeave(); }}
    >
      <button
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={open}
        className={cn(SUB_TRIGGER_CLASS, "w-full", open && "bg-accent text-accent-foreground")}
        onPointerDown={onPointerGuard}
        onClick={handleEnter}
      >
        {label}
        <ChevronRight className="ml-auto size-4 opacity-70" aria-hidden />
      </button>
      {open ? (
        <div
          className={FLYOUT_PANEL_CLASS}
          onPointerDown={onPointerGuard}
          onClick={onPointerGuard}
        >
          {children}
        </div>
      ) : null}
    </div>
  );
};

export type ViewMenuProps = {
  onPointerGuard?: (event: { stopPropagation(): void }) => void;
  /** 动作页：多一项「轨迹」（选中的 / 全部 / 关） */
  showMotionPaths?: boolean;
  projectId?: string;
};

/**
 * 顶栏「视图」：只放整块区域的设置（分区布局、网格、标签；动作页多一项轨迹）。
 * 视角、透视 / 正交、聚焦、跟随是每格自己的，在各格左上角的格名菜单里。
 */
export const ViewMenu = ({ onPointerGuard, showMotionPaths = false, projectId, children }: ViewMenuProps & { children?: ReactNode }) => {
  const engine = useViz3DContext();
  const [pathMode, setPathMode] = useState<MotionPathMode>(() => engine.getMotionPathMode());
  const [layout, setLayout] = useState<ViewportLayout>(() => engine.getLayout());
  const [gridSize, setGridSize] = useState<GridSizeM>(() => engine.getGridSize());
  const [labelMode, setLabelMode] = useState<HoistLabelMode>(() => engine.getHoistLabelMode());
  const [openFlyout, setOpenFlyout] = useState<FlyoutId | null>(null);
  const [bookmarks, setBookmarks] = useState<ViewportBookmark[]>([]);
  const [bookmarkDraft, setBookmarkDraft] = useState<Omit<ViewportBookmark, "name"> | null>(null);

  useEffect(() => {
    const handleLayout = (next: ViewportLayout) => setLayout(next);
    const handleGridSize = (next: GridSizeM) => setGridSize(next);
    const handleLabelMode = (next: HoistLabelMode) => setLabelMode(next);
    const handlePathMode = (next: MotionPathMode) => setPathMode(next);

    engine.events.on("layoutChange", handleLayout);
    engine.events.on("gridSizeChange", handleGridSize);
    engine.events.on("hoistLabelModeChange", handleLabelMode);
    engine.events.on("motionPathModeChange", handlePathMode);
    setLayout(engine.getLayout());
    setGridSize(engine.getGridSize());

    const stored = readStoredHoistLabelMode();
    engine.setHoistLabelMode(stored);
    setLabelMode(engine.getHoistLabelMode());
    engine.setMotionPathMode(readStoredMotionPathMode());
    setPathMode(engine.getMotionPathMode());

    return () => {
      engine.events.off("layoutChange", handleLayout);
      engine.events.off("gridSizeChange", handleGridSize);
      engine.events.off("hoistLabelModeChange", handleLabelMode);
      engine.events.off("motionPathModeChange", handlePathMode);
    };
  }, [engine]);

  const handleOpenChange = (next: boolean) => {
    if (!next) setOpenFlyout(null);
    if (next && projectId) setBookmarks(readViewportBookmarks(projectId));
    engine.setOrbitEnabled(!next);
  };

  const handleLayout = (value: string) => {
    engine.setLayout(value as ViewportLayout);
  };

  const handleGridSize = (value: string) => {
    const next = Number(value);
    if (!isGridSizeM(next)) return;
    engine.setGridSize(next);
    setGridSize(next);
  };

  const handleLabelModeChange = (value: string) => {
    const next = parseHoistLabelMode(value);
    engine.setHoistLabelMode(next);
    writeStoredHoistLabelMode(next);
    setLabelMode(next);
  };

  const handlePathModeChange = (value: string) => {
    const next = parseMotionPathMode(value);
    engine.setMotionPathMode(next);
    writeStoredMotionPathMode(next);
    setPathMode(next);
  };

  const openFlyoutId = (id: FlyoutId) => () => setOpenFlyout(id);

  const menu = (
    <DropdownMenu modal={false} onOpenChange={handleOpenChange}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="视图菜单"
          aria-haspopup="menu"
          onPointerDown={onPointerGuard}
          className={cn(
            "pointer-events-auto flex h-6 items-center gap-1 rounded-md px-2 text-xs transition-colors",
            "text-foreground hover:bg-card data-[state=open]:bg-card data-[state=open]:text-primary",
          )}
        >
          视图
          <ChevronDown className="size-3.5 opacity-70" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        sideOffset={4}
        className={MENU_CONTENT_CLASS}
        onPointerDown={onPointerGuard}
        onClick={onPointerGuard}
      >
        <ViewMenuFlyout
          label="区域"
          open={openFlyout === "region"}
          onOpen={openFlyoutId("region")}
          onClose={() => setOpenFlyout((current) => (current === "region" ? null : current))}
          onPointerGuard={onPointerGuard}
        >
          <DropdownMenuRadioGroup value={layout} onValueChange={handleLayout}>
            {LAYOUT_OPTIONS.map(({ label, layout: value }) => (
              <DropdownMenuRadioItem key={value} value={value} className={MENU_ITEM_CLASS}>
                {label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </ViewMenuFlyout>

        <ViewMenuFlyout
          label="网格"
          open={openFlyout === "grid"}
          onOpen={openFlyoutId("grid")}
          onClose={() => setOpenFlyout((current) => (current === "grid" ? null : current))}
          onPointerGuard={onPointerGuard}
        >
          <DropdownMenuRadioGroup value={String(gridSize)} onValueChange={handleGridSize}>
            {GRID_SIZE_OPTIONS.map(({ label, size }) => (
              <DropdownMenuRadioItem key={size} value={String(size)} className={MENU_ITEM_CLASS}>
                {label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </ViewMenuFlyout>

        <ViewMenuFlyout
          label="标签"
          open={openFlyout === "label"}
          onOpen={openFlyoutId("label")}
          onClose={() => setOpenFlyout((current) => (current === "label" ? null : current))}
          onPointerGuard={onPointerGuard}
        >
          <DropdownMenuRadioGroup value={labelMode} onValueChange={handleLabelModeChange}>
            {LABEL_MODE_OPTIONS.map(({ label, mode }) => (
              <DropdownMenuRadioItem key={mode} value={mode} className={MENU_ITEM_CLASS}>
                {label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </ViewMenuFlyout>

        {showMotionPaths ? (
          <ViewMenuFlyout
            label="轨迹"
            open={openFlyout === "path"}
            onOpen={openFlyoutId("path")}
            onClose={() => setOpenFlyout((current) => (current === "path" ? null : current))}
            onPointerGuard={onPointerGuard}
          >
            <DropdownMenuRadioGroup value={pathMode} onValueChange={handlePathModeChange}>
              {MOTION_PATH_OPTIONS.map(({ label, mode }) => (
                <DropdownMenuRadioItem key={mode} value={mode} className={MENU_ITEM_CLASS}>
                  {label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </ViewMenuFlyout>
        ) : null}
        {projectId ? (
          <DropdownMenuSub onOpenChange={(open) => { if (open) setOpenFlyout(null); }}>
            <DropdownMenuSubTrigger className={MENU_ITEM_CLASS} onPointerDown={onPointerGuard}>
              已保存视角
            </DropdownMenuSubTrigger>
            <DropdownMenuPortal>
              <DropdownMenuSubContent
                className={cn(MENU_CONTENT_CLASS, "z-[201] max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height))] max-w-72 overflow-y-auto")}
                onPointerDown={onPointerGuard}
                onClick={onPointerGuard}
              >
                {bookmarks.map((bookmark) => (
                  <DropdownMenuItem key={bookmark.name} className={MENU_ITEM_CLASS}
                    onSelect={() => applyViewportBookmark(engine, bookmark)}>
                    <Bookmark aria-hidden />
                    <span className="truncate">{bookmark.name}</span>
                  </DropdownMenuItem>
                ))}
                {bookmarks.length > 0 && <DropdownMenuSeparator />}
                <DropdownMenuItem className={MENU_ITEM_CLASS}
                  onSelect={() => {
                    const draft = captureViewportBookmark(engine);
                    if (draft) setBookmarkDraft(draft);
                    else toast.error("视口尚未就绪，请稍后再试");
                  }}>
                  保存当前视角
                </DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuPortal>
          </DropdownMenuSub>
        ) : null}
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    <>
      {menu}
      {projectId && bookmarkDraft ? (
        <ViewportBookmarksDialog
          projectId={projectId}
          draft={bookmarkDraft}
          bookmarks={bookmarks}
          onChange={setBookmarks}
          onClose={() => setBookmarkDraft(null)}
        />
      ) : null}
    </>
  );
};
