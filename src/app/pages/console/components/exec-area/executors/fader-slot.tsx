import { useEffect, useRef, useState } from "react";
import { Loader2, Play, Plus, Shield } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/app/components/ui/popover";
import { cn } from "@/app/components/ui/utils";
import { useConsoleMode } from "../../../hooks/use-console-mode";
import type { FaderSlotState, SlotRunOptions } from "../../../hooks/use-executor-slots";
import { VerticalFader } from "./vertical-fader";
import { usePermissions } from "@/app/auth/permissions";
import { SPEED_CEILING_PERCENT, speedTopPercent } from "../../../hooks/speed-cap";
import { ForcedTrajectoryBadge, isForcedTrajectory } from "../../forced-trajectory-badge";
import { LoopBadge } from "../../loop-badge";
import { NearestBadge, ReverseBadge } from "../../run-option-badges";

const LONG_PRESS_MS = 400;
const LONG_PRESS_MOVE_PX = 8;

type FaderSlotProps = {
  hardwareOnline?: boolean;
  slot: FaderSlotState;
  repairMessage?: string | null;
  /** 动作页里有没保存的修改；提示优先于待修复，不拦 Ready / GO（运行上次保存的版本） */
  unsaved?: boolean;
  isPreviewing: boolean;
  onPreviewToggle: () => void;
  onPreviewHoldStart: () => void;
  onPreviewHoldEnd: () => void;
  onGo: () => void;
  onCancelReady?: () => void;
  onRunOptionsChange?: (patch: Partial<SlotRunOptions>) => void;
  onFaderChange: (value: number) => void;
  onAssignFromDrag: (payload: { chapterId: string; index: number; kind: "sequence" }) => void;
};

export const FaderSlot = ({
  hardwareOnline,
  slot,
  repairMessage,
  unsaved = false,
  isPreviewing,
  onPreviewToggle,
  onPreviewHoldStart,
  onPreviewHoldEnd,
  onGo,
  onCancelReady,
  onRunOptionsChange,
  onFaderChange,
  onAssignFromDrag,
}: FaderSlotProps) => {
  const { mode } = useConsoleMode();
  // Ready / GO、推子、运行选项要「运行动作」（没有时只读显示状态）；拖入序列要「节目编排」
  const { can } = usePermissions();
  const canRun = can("control.run");
  const canAssign = can("program.edit");
  const [marksOpen, setMarksOpen] = useState(false);
  const { nearest: nearestOn, reverse: reverseOn, safeGroup: safetyGroupOn } = slot.runOptions;
  const sequenceId = slot.sequence?.id;
  const isEmpty = !slot.sequence;
  const isForced = isForcedTrajectory(slot.sequence?.trajectoryMode);
  const isRunning = slot.phase === "running";
  const isReady = slot.phase === "ready";
  const canSetRunOptions = canRun && !isReady && !isRunning && !slot.isBusy;
  const actionLabel = isReady || isRunning ? "GO" : "Ready";
  const isBlocked = isEmpty || Boolean(repairMessage) || slot.isBusy || isRunning;
  const isRehearsal = mode === "rehearsal";
  const canDropSequence = isRehearsal && canAssign;
  const reasonId = `fader-slot-repair-${slot.index}`;
  const notice = unsaved ? "未保存" : repairMessage;

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startPointRef = useRef<{ x: number; y: number } | null>(null);
  const holdActiveRef = useRef(false);
  const suppressClickRef = useRef(false);

  const clearTimer = () => {
    if (timerRef.current != null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  useEffect(() => () => clearTimer(), []);

  useEffect(() => {
    setMarksOpen(false);
  }, [sequenceId]);

  const cancelHold = () => {
    clearTimer();
    if (holdActiveRef.current) {
      holdActiveRef.current = false;
      onPreviewHoldEnd();
      suppressClickRef.current = true;
    }
  };

  const handlePreviewClick = () => {
    if (isEmpty || repairMessage) return;
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    onPreviewToggle();
  };

  const handlePreviewPointerDown = (event: React.PointerEvent) => {
    if (isEmpty || event.button !== 0 || repairMessage) return;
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

  const handlePreviewPointerMove = (event: React.PointerEvent) => {
    const start = startPointRef.current;
    if (!start || timerRef.current == null) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.hypot(dx, dy) > LONG_PRESS_MOVE_PX) {
      clearTimer();
    }
  };

  const handlePreviewPointerUp = () => {
    clearTimer();
    if (holdActiveRef.current) {
      holdActiveRef.current = false;
      onPreviewHoldEnd();
      suppressClickRef.current = true;
    }
  };

  const handleDragOver = (event: React.DragEvent) => {
    if (!canDropSequence) return;
    if (!event.dataTransfer.types.includes("application/x-console-item")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  };

  const handleDrop = (event: React.DragEvent) => {
    if (!canDropSequence) return;
    const raw = event.dataTransfer.getData("application/x-console-item");
    if (!raw) return;
    try {
      const payload = JSON.parse(raw);
      if (payload?.kind !== "sequence") return;
      onAssignFromDrag(payload);
    } catch {
      // ignore
    }
  };

  return (
    <div
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      className={cn(
        "relative flex h-full min-h-0 min-w-[72px] w-full flex-col gap-1 rounded-sm border bg-card px-1 pt-1 transition-colors",
        isRunning
          ? "border-show/60"
          : isEmpty
            ? cn("border-dashed border-muted-foreground/40", isRehearsal)
            : repairMessage
              ? "border-warning/50"
              : isReady
                ? "border-show/50"
                : unsaved
                  ? "border-warning/50"
                  : "border-border",
      )}
    >
      {!isEmpty ? (
        <button
          type="button"
          aria-label={
            isForced ? `预览 ${slot.sequence?.name}，强制轨迹` : `预览 ${slot.sequence?.name}`
          }
          aria-pressed={isPreviewing}
          disabled={Boolean(repairMessage)}
          onClick={handlePreviewClick}
          onPointerDown={handlePreviewPointerDown}
          onPointerMove={handlePreviewPointerMove}
          onPointerUp={handlePreviewPointerUp}
          onPointerLeave={cancelHold}
          onPointerCancel={cancelHold}
          onContextMenu={(event) => event.preventDefault()}
          onDragOver={handleDragOver}
          onDrop={handleDrop}
          className="absolute inset-0 z-0 rounded-sm disabled:pointer-events-none"
        />
      ) : null}
      {isEmpty ? (
        <div className="h-6 w-full shrink-0 rounded-full bg-input-background" aria-hidden />
      ) : (
        <Popover open={marksOpen} onOpenChange={setMarksOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={`${slot.sequence?.name} 标记`}
              className="relative z-10 flex h-6 w-full shrink-0 items-center justify-center gap-1.5 rounded-full bg-input-background text-foreground"
            >
              {isForced ? <ForcedTrajectoryBadge /> : null}
              <span
                className={cn(
                  "inline-flex",
                  safetyGroupOn ? "text-show" : "text-muted-foreground",
                )}
                title={safetyGroupOn ? "安全组开启" : "安全组关闭"}
              >
                <Shield className="h-3.5 w-3.5" aria-hidden />
                <span className="sr-only">{safetyGroupOn ? "安全组开启" : "安全组关闭"}</span>
              </span>
              {nearestOn ? <NearestBadge /> : null}
              {reverseOn ? <ReverseBadge /> : null}
              {slot.sequence?.loop ? <LoopBadge /> : null}
            </button>
          </PopoverTrigger>
          <PopoverContent side="top" align="center" className="w-40 bg-card p-2 shadow-[0_4px_24px_rgba(0,0,0,0.4)]">
            <div className="flex flex-col gap-1">
              <button
                type="button"
                disabled={!canSetRunOptions}
                onClick={() => onRunOptionsChange?.({ safeGroup: !safetyGroupOn })}
                className="inline-flex h-8 items-center justify-center rounded-sm bg-input-background text-body-sm text-foreground hover:bg-accent disabled:opacity-40"
              >
                {safetyGroupOn ? "关闭安全组" : "开启安全组"}
              </button>
              <button
                type="button"
                disabled={!canSetRunOptions}
                onClick={() => onRunOptionsChange?.({ nearest: !nearestOn })}
                className="inline-flex h-8 items-center justify-center rounded-sm bg-input-background text-body-sm text-foreground hover:bg-accent disabled:opacity-40"
              >
                {nearestOn ? "关闭就近" : "开启就近"}
              </button>
              <button
                type="button"
                disabled={!canSetRunOptions}
                onClick={() => onRunOptionsChange?.({ reverse: !reverseOn })}
                className="inline-flex h-8 items-center justify-center rounded-sm bg-input-background text-body-sm text-foreground hover:bg-accent disabled:opacity-40"
              >
                {reverseOn ? "关闭反向" : "开启反向"}
              </button>
              {isReady && canRun ? (
                <button
                  type="button"
                  onClick={() => {
                    onCancelReady?.();
                    setMarksOpen(false);
                  }}
                  className="inline-flex h-8 items-center justify-center rounded-sm text-body-sm text-warning hover:bg-accent"
                >
                  取消准备
                </button>
              ) : null}
            </div>
          </PopoverContent>
        </Popover>
      )}
      <div className="relative z-[1] flex min-h-8 items-start gap-1 pointer-events-none">
        {hardwareOnline && !isEmpty && canRun ? (
          <button type="button" data-panel-go-target={slot.itemKey} disabled={!isReady || slot.isBusy || !!repairMessage}
            aria-label={`选为执行键目标：${slot.label} ${slot.sequence?.name}`}
            title="选为实体执行键目标"
            className="pointer-events-auto shrink-0 rounded-sm bg-muted px-1 font-mono text-mono-sm text-muted-foreground focus:bg-primary focus:text-primary-foreground focus:outline-none focus:ring-2 focus:ring-primary disabled:opacity-40">
            {slot.label}
          </button>
        ) : null}
        <span className={cn(
          "line-clamp-2 min-h-8 text-left text-body-sm",
          isPreviewing ? "text-primary" : "text-foreground",
          repairMessage && "opacity-60",
        )}>
          {slot.sequence?.name}
        </span>
      </div>
      {notice ? (
        <span id={reasonId} className="pointer-events-none relative z-[1] line-clamp-2 text-body-sm text-warning">
          {notice}
        </span>
      ) : null}
      <div className="relative z-10 flex min-h-0 flex-1 flex-col">
        <VerticalFader
          value={slot.faderValue}
          onChange={onFaderChange}
          disabled={!canRun || (!isReady && !isRunning)}
          aria-label={`${slot.label} 速度`}
        />
        {isEmpty ? (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-muted-foreground/60">
            <Plus className="h-3.5 w-3.5" />
            <span className="mt-0.5 text-body-sm">{canDropSequence ? "拖入序列" : "—"}</span>
          </div>
        ) : (
          <span className="mt-1 text-center font-mono text-mono-sm tabular-nums text-foreground">
            {slot.speedPercent}%
          </span>
        )}
        {!isEmpty && speedTopPercent(slot.maxSpeedPercent) < SPEED_CEILING_PERCENT ? (
          <span className="text-center font-mono text-mono-sm tabular-nums text-warning">
            上限 {speedTopPercent(slot.maxSpeedPercent)}%
          </span>
        ) : null}
      </div>
      <button
        type="button"
        disabled={isBlocked || !canRun}
        aria-busy={slot.isBusy || undefined}
        aria-label={`${slot.label} ${actionLabel}`}
        aria-describedby={notice ? reasonId : undefined}
        onClick={onGo}
        className={cn(
          "relative z-10 inline-flex h-9 shrink-0 items-center justify-center gap-1 rounded-sm font-semibold transition-colors disabled:pointer-events-none disabled:opacity-30",
          isRunning
            ? "bg-show text-background"
            : isBlocked
              ? "border border-border text-muted-foreground"
              : isReady
                ? "bg-show text-background hover:bg-show/90"
                : "bg-primary text-primary-foreground hover:bg-primary/90",
        )}
      >
        {slot.isBusy ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
        ) : (
          <Play className="h-3.5 w-3.5 fill-current" aria-hidden />
        )}
        {actionLabel}
      </button>
    </div>
  );
};
