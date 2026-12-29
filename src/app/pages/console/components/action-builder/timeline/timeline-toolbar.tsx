import { useRef, type ButtonHTMLAttributes, type ElementType } from "react";
import {
  ArrowRightFromLine,
  ChevronDown,
  Film,
  History,
  Magnet,
  Maximize2,
  Minus,
  Pause,
  Play,
  Plus,
  Redo2,
  Repeat,
  RotateCcw,
  Route,
  Save,
  ScanLine,
  SkipBack,
  SkipForward,
  Trash2,
  Undo2,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/app/components/ui/dropdown-menu";
import { SingleFrameBadge } from "../../single-frame-badge";
import { useCollisionMenu } from "../editor-dock/collision-menu-context";
import { Switch } from "@/app/components/ui/switch";
import { cn } from "@/app/components/ui/utils";
import type { TimelineMarker } from "@/app/project/action-sequence/types";
import type { VirtualAxisId } from "@/app/project/project-document-types";
import type { TrajectoryMode } from "@shared/action-sequence";
import { CURVE_GRAPHS, type CurveGraph, type TimelineViewMode } from "./curve-data";
import {
  TIMELINE_PX_PER_SECOND_MAX,
  TIMELINE_PX_PER_SECOND_MIN,
  TIMELINE_ZOOM_FACTOR,
  clampTimelinePxPerSecond,
  formatTime,
} from "./timeline-data";
import { pxPerSecondFromZoomSlider, ZOOM_SLIDER_STEPS, zoomSliderValue } from "./timeline-view-extent";
import { formatProjectHistoryShortcutHint } from "@/app/project/project-history-shortcuts";

type TimelineToolbarProps = {
  /** 通道只编排相邻区间，序列本身不可修改。 */
  channelTitle?: string;
  onOpenMotionReport?: () => void;
  motionReportWarning?: boolean;
  canExportVideo?: boolean;
  onExportVideo?: () => void;
  /** 没有编辑权限：不显示删除、保存，开关只读 */
  readOnly?: boolean;
  trajectoryMode?: TrajectoryMode;
  onTrajectoryModeChange?: (mode: TrajectoryMode) => void;
  loop?: boolean;
  canLoop?: boolean;
  loopDisabledHint?: string;
  onLoopChange?: (loop: boolean) => void;
  /** 单帧：每台只有起始帧，时刻是出发时刻；没有循环，这个位置改放标识 */
  singleFrame?: boolean;
  /** 曲线视图这时用不了的原因 */
  curvesBlocked?: string;
  /** 时间轴缩放（每秒多少像素）；滑条、− + 改它，时间轴以游标为准缩放 */
  pxPerSecond: number;
  onPxPerSecondChange?: (pxPerSecond: number) => void;
  canDelete: boolean;
  canPlay?: boolean;
  isPlaying?: boolean;
  atEnd?: boolean;
  onPlayToggle?: () => void;
  /** 看这一段：从前一下放到选中的这一下，放完回到原处（Shift+空格） */
  onReview?: () => void;
  canReview?: boolean;
  onSave?: () => void;
  /** 有未保存的草稿才能保存 */
  canSave?: boolean;
  /** 动作编辑页自己的撤销 / 重做 */
  onUndo?: () => void;
  onRedo?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onDelete?: () => void;
  /** 缩放到全部（\） */
  onZoomFit?: () => void;
  /** 上一个 / 下一个关键帧（Alt+← / Alt+→） */
  onPrevKeyframe?: () => void;
  onNextKeyframe?: () => void;
  canPrevKeyframe?: boolean;
  canNextKeyframe?: boolean;
  /** 吸附开关（S） */
  snapEnabled?: boolean;
  onSnapToggle?: () => void;
  /** 挪时间时后面的跟着挪 */
  moveFollowers?: boolean;
  onMoveFollowersToggle?: () => void;
  /** 回到刚才改的那一批，接着按接着往前退 */
  onBackToEdited?: () => void;
  canBackToEdited?: boolean;
  /** 3D 里看已保存的那版 */
  comparing?: boolean;
  canCompare?: boolean;
  onCompare?: (on: boolean) => void;
  /** 在游标处给选中的物体加位姿（K） */
  onAddPose?: () => void;
  panelRecord?: "ready" | "active";
  /** 「标记」菜单：添加标记（M），点列表里的标记跳过去 */
  markers?: readonly TimelineMarker[];
  onAddMarker?: () => void;
  onJumpToMarker?: (marker: TimelineMarker) => void;
  /** 「视图」菜单：显示曲线（轨道 / 曲线视图）、曲线看位置还是速度、看哪根虚轴 */
  viewMode?: TimelineViewMode;
  onViewModeChange?: (mode: TimelineViewMode) => void;
  curveGraph?: CurveGraph;
  onCurveGraphChange?: (graph: CurveGraph) => void;
  /** 轨道视图的曲线底图（只选一个物体时）；开着时也能选位置 / 速度和虚轴 */
  curveUnderlay?: boolean;
  onCurveUnderlayChange?: (on: boolean) => void;
  /** 选中位姿时游标跳过去 */
  poseCursorFollow?: boolean;
  onPoseCursorFollowChange?: (on: boolean) => void;
  /** available 为 false：显示的物体都没有这根轴，或序列不控制它 */
  curveAxis?: VirtualAxisId;
  curveAxes?: readonly { axis: VirtualAxisId; available: boolean }[];
  onCurveAxisChange?: (axis: VirtualAxisId) => void;
};

/** 触屏上按钮加高到手指按得准 */
const touchHeightClass = "any-pointer-coarse:h-10";
const toolIconClass = cn(
  "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40 any-pointer-coarse:w-9 any-pointer-coarse:@max-[945px]:w-8",
  touchHeightClass,
);
const toolOnClass = "bg-accent text-primary hover:text-primary";

const ToolbarIcon = ({
  icon: Icon,
  label,
  className,
  ...props
}: {
  icon: ElementType;
  label: string;
} & ButtonHTMLAttributes<HTMLButtonElement>) => (
  <button type="button" aria-label={label} className={cn(toolIconClass, className)} {...props}>
    <Icon className="h-3.5 w-3.5" aria-hidden />
  </button>
);

/** 按住超过这么久算按住看一眼，松开就回来 */
const HOLD_MS = 350;

/** 看已保存的那版：按住时换过去，松开回来；点一下停在那版，再点回来 */
const CompareButton = ({ on, disabled, onChange }: { on: boolean; disabled: boolean; onChange: (on: boolean) => void }) => {
  const press = useRef<{ at: number; was: boolean } | null>(null);
  const release = (at: number) => {
    const pressed = press.current;
    press.current = null;
    if (pressed && at - pressed.at > HOLD_MS) onChange(pressed.was);
  };
  return (
    <button
      type="button"
      aria-label="看已保存的那版"
      aria-pressed={on}
      title="按住看已保存的那版；点一下切过去，再点切回来"
      disabled={disabled}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        press.current = { at: event.timeStamp, was: on };
        onChange(!on);
      }}
      onPointerUp={(event) => release(event.timeStamp)}
      onPointerCancel={() => release(Infinity)}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        onChange(!on);
      }}
      className={cn(toolIconClass, "touch-none", on && toolOnClass)}
    >
      <svg viewBox="0 0 16 16" className="size-3.5" aria-hidden>
        <rect x="1.7" y="2.7" width="12.6" height="10.6" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
        <path d="M8 2.7v10.6H3.2a1.5 1.5 0 0 1-1.5-1.5V4.2a1.5 1.5 0 0 1 1.5-1.5Z" fill="currentColor" />
      </svg>
    </button>
  );
};

/** 放到选中的这一下为止 */
const ReviewIcon = () => (
  <svg viewBox="0 0 20 14" className="h-3.5 w-5" aria-hidden>
    <path d="M1 2v10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" opacity=".6" />
    <path d="M5 2.2v9.6L13 7Z" fill="currentColor" />
    <path d="M15.2 7 18 4.2 20 7l-2 2.8Z" fill="currentColor" />
  </svg>
);

const menuButtonClass = cn(
  "inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-sm px-2 text-body-sm transition-colors hover:bg-accent hover:text-foreground",
  touchHeightClass,
);
/** 工具条放不下时依次收：开关的文字、缩放滑条、触屏按钮的宽度。触屏按钮宽，收得早 */
const switchLabelClass =
  "whitespace-nowrap text-body-sm text-muted-foreground @max-[1000px]:hidden any-pointer-coarse:@max-[1125px]:hidden";
const zoomSliderClass = "@max-[925px]:hidden any-pointer-coarse:@max-[1050px]:hidden";

/** 视图菜单里的选项触屏时加高 */
const viewMenuItemClass = "[@media(pointer:coarse)]:py-2.5";

/** 勾选、切换后菜单不关，可以连着设几项 */
const keepMenuOpen = (event: Event) => event.preventDefault();

export const TimelineToolbar = ({
  channelTitle,
  onOpenMotionReport,
  motionReportWarning,
  canExportVideo = false,
  onExportVideo,
  trajectoryMode,
  onTrajectoryModeChange,
  readOnly = false,
  loop = false,
  canLoop = false,
  loopDisabledHint,
  onLoopChange,
  singleFrame = false,
  curvesBlocked,
  pxPerSecond,
  onPxPerSecondChange,
  canDelete,
  canPlay = false,
  isPlaying = false,
  atEnd = false,
  onPlayToggle,
  onReview,
  canReview = false,
  onSave,
  canSave = true,
  onUndo,
  onRedo,
  canUndo = false,
  canRedo = false,
  onDelete,
  onZoomFit,
  onPrevKeyframe,
  onNextKeyframe,
  canPrevKeyframe = false,
  canNextKeyframe = false,
  snapEnabled = false,
  onSnapToggle,
  moveFollowers = false,
  onMoveFollowersToggle,
  onBackToEdited,
  canBackToEdited = false,
  comparing = false,
  canCompare = false,
  onCompare,
  markers = [],
  onAddMarker,
  onAddPose,
  panelRecord,
  onJumpToMarker,
  viewMode,
  onViewModeChange,
  curveGraph,
  onCurveGraphChange,
  curveUnderlay = false,
  onCurveUnderlayChange,
  poseCursorFollow = false,
  onPoseCursorFollowChange,
  curveAxis,
  curveAxes,
  onCurveAxisChange,
}: TimelineToolbarProps) => {
  // 曲线视图或曲线底图开着时，曲线看什么才有用
  const curveOptionsOn = viewMode === "curves" || (onCurveUnderlayChange !== undefined && curveUnderlay);
  const collision = useCollisionMenu();
  const hasGraphSettings = curveGraph !== undefined && !!onCurveGraphChange;
  const hasAxisSettings = curveAxis !== undefined && !!curveAxes?.length && !!onCurveAxisChange;
  const playLabel = isPlaying ? "暂停" : atEnd ? "重新播放" : "播放";
  const PlayIcon = isPlaying ? Pause : atEnd ? RotateCcw : Play;

  return (
    <div className="@container flex h-9 shrink-0 items-center gap-0.5 bg-muted px-2 any-pointer-coarse:h-11">
    {channelTitle && (
      <>
        <span className="mr-2 min-w-0 truncate text-body-sm font-semibold" title={channelTitle}>{channelTitle}</span>
        <ToolbarIcon icon={Undo2} label="撤销" disabled={!onUndo || !canUndo} onClick={onUndo} />
        <ToolbarIcon icon={Redo2} label="重做" disabled={!onRedo || !canRedo} onClick={onRedo} />
      </>
    )}

    {onOpenMotionReport && <button type="button" data-panel-command="Check" data-panel-state={motionReportWarning ? "warning" : undefined}
      className={menuButtonClass} onClick={onOpenMotionReport}>
      整体校验
    </button>}

    {viewMode !== undefined && onViewModeChange ? (
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label="视图" className={menuButtonClass}>
            视图
            <ChevronDown className="size-3 opacity-70" aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-[12rem] border-border bg-card text-foreground">
          <DropdownMenuCheckboxItem
            checked={viewMode === "curves" && !curvesBlocked}
            disabled={curvesBlocked !== undefined}
            onCheckedChange={(checked) => onViewModeChange(checked ? "curves" : "tracks")}
            onSelect={keepMenuOpen}
            className={viewMenuItemClass}
          >
            显示曲线
            {curvesBlocked ? <DropdownMenuShortcut className="tracking-normal">{curvesBlocked}</DropdownMenuShortcut> : null}
          </DropdownMenuCheckboxItem>
          {(onCurveUnderlayChange || hasGraphSettings || hasAxisSettings) && (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger inset className={viewMenuItemClass}>曲线设置</DropdownMenuSubTrigger>
              <DropdownMenuPortal>
                <DropdownMenuSubContent className="max-h-[var(--radix-dropdown-menu-content-available-height)] min-w-48 overflow-y-auto border-border bg-card text-foreground">
                  {onCurveUnderlayChange ? (
                    <DropdownMenuCheckboxItem
                      checked={curveUnderlay}
                      disabled={viewMode === "curves"}
                      onCheckedChange={(checked) => onCurveUnderlayChange(checked === true)}
                      onSelect={keepMenuOpen}
                      className={viewMenuItemClass}
                    >
                      曲线底图
                      <DropdownMenuShortcut>选一个物体时</DropdownMenuShortcut>
                    </DropdownMenuCheckboxItem>
                  ) : null}
                  {hasGraphSettings ? (
                    <>
                      {onCurveUnderlayChange && <DropdownMenuSeparator />}
                      <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">曲线类型</DropdownMenuLabel>
                      <DropdownMenuRadioGroup
                        value={curveGraph}
                        onValueChange={(value) => onCurveGraphChange(value as CurveGraph)}
                      >
                        {CURVE_GRAPHS.map((graph) => (
                          <DropdownMenuRadioItem
                            key={graph.id}
                            value={graph.id}
                            disabled={!curveOptionsOn}
                            onSelect={keepMenuOpen}
                            className={viewMenuItemClass}
                          >
                            {graph.label}
                          </DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuRadioGroup>
                    </>
                  ) : null}
                  {hasAxisSettings ? (
                    <>
                      {(onCurveUnderlayChange || hasGraphSettings) && <DropdownMenuSeparator />}
                      <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">虚轴</DropdownMenuLabel>
                      <DropdownMenuRadioGroup
                        value={curveAxis}
                        onValueChange={(value) => onCurveAxisChange(value as VirtualAxisId)}
                      >
                        {curveAxes.map(({ axis, available }) => (
                          <DropdownMenuRadioItem
                            key={axis}
                            value={axis}
                            disabled={!curveOptionsOn || !available}
                            onSelect={keepMenuOpen}
                            className={viewMenuItemClass}
                          >
                            {axis.toUpperCase()}
                            {available ? null : <DropdownMenuShortcut>没有曲线</DropdownMenuShortcut>}
                          </DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuRadioGroup>
                    </>
                  ) : null}
                </DropdownMenuSubContent>
              </DropdownMenuPortal>
            </DropdownMenuSub>
          )}
          {onPoseCursorFollowChange ? (
            <DropdownMenuCheckboxItem
              checked={poseCursorFollow}
              onCheckedChange={(checked) => onPoseCursorFollowChange(checked === true)}
              onSelect={keepMenuOpen}
              className={viewMenuItemClass}
            >
              选中位姿时跳到位姿
            </DropdownMenuCheckboxItem>
          ) : null}
          {(collision || onExportVideo) && <DropdownMenuSeparator />}
          {collision && (
            <DropdownMenuItem className={viewMenuItemClass} onSelect={collision.open} aria-haspopup="dialog">
              <ScanLine aria-hidden />
              碰撞检测
              {collision.label && <DropdownMenuShortcut className="tracking-normal">{collision.label}</DropdownMenuShortcut>}
            </DropdownMenuItem>
          )}
          {onExportVideo && (
            <DropdownMenuItem className={viewMenuItemClass} onSelect={onExportVideo}
              disabled={!canExportVideo} aria-haspopup="dialog">
              <Film aria-hidden />
              导出视频
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    ) : null}
    
    {onAddPose ? (
      <button
        type="button"
        aria-label="加位姿"
        data-panel-command={panelRecord ? "Record" : undefined}
        data-panel-state={panelRecord === "active" ? "active" : undefined}
        title="在游标处给选中的物体加位姿（K）"
        onClick={onAddPose}
        className={menuButtonClass}
      >
        <Plus className="h-3.5 w-3.5" aria-hidden />
        位姿
      </button>
    ) : null}
    {onAddMarker || onJumpToMarker ? (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label="标记" className={menuButtonClass}>
            {/* <Flag className="h-3.5 w-3.5" aria-hidden /> */}
            标记
          {/*  <ChevronDown className="h-3 w-3" aria-hidden /> */}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="max-h-72 min-w-[14rem] overflow-y-auto border-border bg-card text-foreground"
        >
          {onAddMarker ? (
            <>
              <DropdownMenuItem onSelect={onAddMarker}>
                添加标记
                <DropdownMenuShortcut>M</DropdownMenuShortcut>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          ) : null}
          {markers.length === 0 ? (
            <DropdownMenuItem disabled>还没有标记</DropdownMenuItem>
          ) : (
            markers.map((marker) => (
              <DropdownMenuItem key={marker.id} onSelect={() => onJumpToMarker?.(marker)}>
                <span className="min-w-0 truncate">{marker.name}</span>
                <DropdownMenuShortcut className="font-mono tabular-nums">
                  {formatTime(marker.atMs)} s
                </DropdownMenuShortcut>
              </DropdownMenuItem>
            ))
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    ) : null}

    {onPlayToggle ? (
      <div className="flex items-center">
        {onPrevKeyframe ? (
          <ToolbarIcon
            icon={SkipBack}
            label={channelTitle ? "上一个过渡" : "上一个关键帧"}
            title={channelTitle ? "上一个过渡（Alt+←）" : "上一个关键帧（Alt+←）"}
            onClick={onPrevKeyframe}
            disabled={!canPrevKeyframe}
          />
        ) : null}
        <ToolbarIcon
          icon={PlayIcon}
          label={playLabel}
            title={channelTitle ? "预览所选过渡" : undefined}
          onClick={onPlayToggle}
          disabled={!canPlay && !isPlaying}
          className="text-primary hover:text-primary"
        />
        {onReview ? (
          <button
            type="button"
            aria-label="看这一段"
            title="从前一下放到选中的这一下，放完回到这里（Shift+空格）"
            onClick={onReview}
            disabled={!canReview}
            className={cn(toolIconClass, "text-primary hover:text-primary")}
          >
            <ReviewIcon />
          </button>
        ) : null}
        {onNextKeyframe ? (
          <ToolbarIcon
            icon={SkipForward}
            label={channelTitle ? "下一个过渡" : "下一个关键帧"}
            title={channelTitle ? "下一个过渡（Alt+→）" : "下一个关键帧（Alt+→）"}
            onClick={onNextKeyframe}
            disabled={!canNextKeyframe}
          />
        ) : null}
      </div>
    ) : null}

    {trajectoryMode !== undefined && onTrajectoryModeChange ? (
      <div className="flex items-center gap-3">
        <label title="强制轨迹" className={cn("inline-flex h-7 items-center gap-0.5", touchHeightClass)}>
          <Route className="h-3.5 w-3.5 text-foreground" aria-hidden />
          <span className={switchLabelClass}>强制轨迹</span>
          <Switch
            aria-label="强制轨迹"
            checked={trajectoryMode}
            disabled={readOnly}
            onCheckedChange={onTrajectoryModeChange}
          />
        </label>
        {singleFrame ? <SingleFrameBadge /> : onLoopChange ? (
          <label
            className={cn("inline-flex h-7 items-center gap-0.5", touchHeightClass)}
            title={!canLoop ? loopDisabledHint : "循环"}
          >
            <Repeat
              className={cn(
                "h-3.5 w-3.5",
                canLoop ? "text-secondary" : "text-muted-foreground",
              )}
              aria-hidden
            />
            <span className={switchLabelClass}>循环</span>
            <Switch
              aria-label="循环"
              checked={loop && canLoop}
              disabled={!canLoop || readOnly}
              onCheckedChange={(checked) => {
                if (!canLoop) return;
                onLoopChange(checked);
              }}
            />
          </label>
        ) : null}
      </div>
    ) : null}

    <div className="ml-auto flex items-center gap-1">
      {channelTitle ? null : readOnly ? (
        <span className="px-2 text-body-sm text-muted-foreground">只读</span>
      ) : (
        <>
          <ToolbarIcon
            icon={Undo2}
            label="撤销"
            title={`撤销（${formatProjectHistoryShortcutHint("undo")}）`}
            onClick={onUndo}
            disabled={!onUndo || !canUndo}
          />
          <ToolbarIcon
            icon={Redo2}
            label="重做"
            title={`重做（${formatProjectHistoryShortcutHint("redo")}）`}
            onClick={onRedo}
            disabled={!onRedo || !canRedo}
          />
          {onBackToEdited ? (
            <ToolbarIcon
              icon={History}
              label="刚才改的"
              title="回到刚才改的那一批；接着按接着往前退"
              onClick={onBackToEdited}
              disabled={!canBackToEdited}
            />
          ) : null}
          {onCompare ? <CompareButton on={comparing} disabled={!canCompare} onChange={onCompare} /> : null}
          <ToolbarIcon data-guide="console-action-template-delete" icon={Trash2} label="删除序列" onClick={onDelete} disabled={!canDelete} />
          <button
            type="button"
            onClick={onSave}
            aria-label="保存"
            disabled={!canSave}
            title={canSave ? "有未保存的修改：保存到节目列表（不是保存工程）" : "没有未保存的修改"}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-sm px-2 text-body-sm transition-colors disabled:pointer-events-none disabled:opacity-40",
              touchHeightClass,
              // 有草稿时黄色描边提醒，不保存节目和执行用的还是旧版本
              canSave
                ? "border border-warning font-semibold text-warning hover:bg-warning-surface"
                : "text-foreground hover:bg-accent",
            )}
          >
            <Save className="h-3.5 w-3.5" aria-hidden />
            {/* 保存 */}
          </button>
        </>
      )}
      {onMoveFollowersToggle ? (
        <ToolbarIcon
          icon={ArrowRightFromLine}
          label="后面跟着挪"
          title={moveFollowers ? "挪时间时后面的跟着挪" : "挪时间时只挪选中的"}
          aria-pressed={moveFollowers}
          onClick={onMoveFollowersToggle}
          className={cn(moveFollowers && toolOnClass)}
        />
      ) : null}
      {onSnapToggle ? (
        <ToolbarIcon
          icon={Magnet}
          label="吸附"
          title={snapEnabled ? "吸附已开（S）；拖动时按住 Alt 临时不吸" : "吸附已关（S）"}
          aria-pressed={snapEnabled}
          onClick={onSnapToggle}
          className={cn(snapEnabled && toolOnClass)}
        />
      ) : null}
      <div className={cn("ml-1 flex h-7 items-center gap-1 rounded-sm bg-input-background", touchHeightClass)}>
        <ToolbarIcon
          icon={Minus}
          label="缩小时间轴"
          title="缩小（块变窄，以游标为准）"
          onClick={() => onPxPerSecondChange?.(clampTimelinePxPerSecond(pxPerSecond / TIMELINE_ZOOM_FACTOR))}
          disabled={!onPxPerSecondChange || pxPerSecond <= TIMELINE_PX_PER_SECOND_MIN}
        />
        <input
          type="range"
          aria-label="时间轴缩放"
          title="拖动缩放时间轴，以游标为准"
          min={0}
          max={ZOOM_SLIDER_STEPS}
          step={1}
          value={zoomSliderValue(pxPerSecond)}
          disabled={!onPxPerSecondChange}
          onChange={(event) => onPxPerSecondChange?.(pxPerSecondFromZoomSlider(Number(event.target.value)))}
          className={cn("h-1 w-24 cursor-pointer accent-primary disabled:cursor-default disabled:opacity-40", zoomSliderClass)}
        />
        <ToolbarIcon
          icon={Plus}
          label="放大时间轴"
          title="放大（块变宽，以游标为准）"
          onClick={() => onPxPerSecondChange?.(clampTimelinePxPerSecond(pxPerSecond * TIMELINE_ZOOM_FACTOR))}
          disabled={!onPxPerSecondChange || pxPerSecond >= TIMELINE_PX_PER_SECOND_MAX}
        />
        {onZoomFit ? (
          <ToolbarIcon icon={Maximize2} label="适合窗口" title="适合窗口（\）" onClick={onZoomFit} />
        ) : null}
      </div>
    </div>
  </div>
  );
};
