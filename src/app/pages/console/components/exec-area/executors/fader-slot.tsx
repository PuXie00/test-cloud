import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDownToLine, Clock3, CornerDownRight, Loader2, Play, Repeat2, Shield } from "lucide-react";
import { ChannelOptions } from "./channel-options";
import "./channel-strip.css";
import { cn } from "@/app/components/ui/utils";
import { useConsoleMode } from "../../../hooks/use-console-mode";
import type { FaderSlotState, SlotRunOptions } from "../../../hooks/use-executor-slots";
import { VerticalFader } from "./vertical-fader";
import { usePermissions } from "@/app/auth/permissions";
import { SPEED_CEILING_PERCENT, speedTopPercent } from "../../../hooks/speed-cap";
import { ForcedTrajectoryBadge, isForcedTrajectory } from "../../forced-trajectory-badge";
import { LoopBadge } from "../../loop-badge";
import { NearestBadge, ReverseBadge } from "../../run-option-badges";
import type { ExecCard } from "../../../hooks/use-exec-cards";
import { isExecCardInTransition } from "../../../hooks/exec-card-run-status";
import { loopText, runTimeText } from "../exec-cards/exec-card";
import { formatExecTime } from "../../../hooks/sequence-run-status";

const LONG_PRESS_MS = 400;
const LONG_PRESS_MOVE_PX = 8;

type FaderSlotProps = {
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
  onAssignFromDrag: (payload: { chapterId: string; index: number; kind: "sequence"; entryId?: string }) => void;
  task?: ExecCard;
  taskControls?: ReactNode;
  taskMenu?: ReactNode;
  faderPosition?: number;
  onTaskSpeedChange?: (percent: number) => void;
};

export const FaderSlot = ({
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
  task,
  taskControls,
  taskMenu,
  faderPosition,
  onTaskSpeedChange,
}: FaderSlotProps) => {
  const { mode } = useConsoleMode();
  // Ready / GO、推子、运行选项要「运行动作」（没有时只读显示状态）；拖入序列要「节目编排」
  const { can } = usePermissions();
  const canRun = can("control.run");
  const canAssign = can("program.edit");
  const [dropOver, setDropOver] = useState(false);
  const { nearest: nearestOn, reverse: reverseOn, safeGroup: safetyGroupOn } = slot.runOptions;
  const isEmpty = !slot.sequence;
  const isForced = isForcedTrajectory(slot.sequence?.trajectoryMode);
  const isRunning = slot.phase === "running" || Boolean(task);
  const isReady = slot.phase === "ready";
  const canSetRunOptions = canRun && !isReady && !isRunning && !slot.isBusy;
  const actionLabel = isReady || isRunning ? "GO" : "准备";
  const isBlocked = isEmpty || Boolean(repairMessage) || slot.isBusy || isRunning;
  const isRehearsal = mode === "rehearsal";
  const canDropSequence = isRehearsal && canAssign;
  const reasonId = `fader-slot-repair-${slot.index}`;
  const notice = unsaved ? "未保存" : repairMessage;
  const speedDisabled = !canRun || (!isReady && !isRunning) ||
    Boolean(task && (task.emergencyStopped || task.status === "error" || task.status === "stopping" || isExecCardInTransition(task)));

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
    setDropOver(true);
  };

  const handleDrop = (event: React.DragEvent) => {
    setDropOver(false);
    if (!canDropSequence) return;
    const raw = event.dataTransfer.getData("application/x-console-item");
    if (!raw) return;
    try {
      const payload = JSON.parse(raw);
      if (payload?.kind !== "sequence" || typeof payload.chapterId !== "string" ||
          !Number.isInteger(payload.index) || payload.index < 0 ||
          (payload.entryId !== undefined && typeof payload.entryId !== "string")) return;
      onAssignFromDrag(payload);
    } catch {
      // ignore
    }
  };

  const previewHandlers = {
    onClick: handlePreviewClick,
    onPointerDown: handlePreviewPointerDown,
    onPointerMove: handlePreviewPointerMove,
    onPointerUp: handlePreviewPointerUp,
    onPointerLeave: cancelHold,
    onPointerCancel: cancelHold,
    onContextMenu: (event: React.MouseEvent) => event.preventDefault(),
  };

  const groupProps = {
    role: "group",
    "aria-label": [slot.label, slot.channelNote].filter(Boolean).join(" "),
    onDragOver: handleDragOver,
    onDragLeave: (event: React.DragEvent) => {
      if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDropOver(false);
    },
    onDrop: handleDrop,
  };

  if (isEmpty) {
    return (
      <div {...groupProps} className="channel-strip channel-strip-empty" data-drop={dropOver || undefined}
        title={canDropSequence ? `${slot.label} · 可从节目列表拖入动作` : slot.label}>
        <div className="channel-strip-heading">
          <b className="channel-strip-number">{slot.label}</b>
          {slot.channelNote && <span className="truncate text-body-sm">{slot.channelNote}</span>}
        </div>
        <span aria-hidden className="channel-empty-mark">{dropOver ? "+" : "—"}</span>
      </div>
    );
  }

  const taskState = task?.emergencyStopped ? "总停" : task && {
    running: "运行中", stopped: "已停止", stopping: "停止中", completed: "已结束", paused: "已暂停", error: "异常",
  }[task.status];
  const phase = task?.emergencyStopped ? "error" : (task?.status ?? slot.phase);
  const warning = Boolean(notice);
  const status = taskState ?? (slot.isBusy ? "处理中" : isReady ? "待 GO" : isRunning ? "运行中" : "待准备");
  const currentName = task?.name ?? slot.sequence!.name;
  const time = task ? runTimeText(task) : formatExecTime(slot.sequence!.durationMs);
  const [elapsed, total] = time.split(" / ");
  const speed = task?.speedPercent ?? slot.speedPercent;
  const maxSpeed = speedTopPercent(task ? task.maxSpeedPercent : slot.maxSpeedPercent);
  const nextName = slot.nextSequence?.name;
  return (
    <div {...groupProps} className="channel-strip" data-phase={phase} data-drop={dropOver || undefined}>
      <ChannelOptions
        key={slot.itemKey}
        slot={slot}
        task={task}
        taskMenu={taskMenu}
        notice={notice}
        canChangeOptions={canSetRunOptions}
        speedDisabled={speedDisabled}
        onChange={onRunOptionsChange}
        onCancelReady={canRun ? onCancelReady : undefined}
        onSpeedChange={canRun ? onTaskSpeedChange : undefined}
      />
      <div className="channel-strip-cues">
        <div className="channel-cue-meta">
          <span className={cn("channel-state", warning && !task && "text-warning")} title={notice ? `${status} · ${notice}` : status}>
            <i aria-hidden />{notice && !task ? notice : status}
          </span>
          {notice && <span id={reasonId} className="sr-only">{notice}</span>}
          <span aria-label={`当前第 ${slot.queuePosition + 1} 条，共 ${slot.queueLength} 条`}>{slot.queuePosition + 1}/{slot.queueLength}</span>
        </div>
        <button type="button" {...previewHandlers} aria-pressed={isPreviewing} aria-label={`预览 ${currentName}${isForced ? "，强制轨迹" : ""}`}
          disabled={Boolean(repairMessage)} title={[currentName, slot.itemNote].filter(Boolean).join(" · ")}
          className={cn("channel-current-cue", isPreviewing && "text-primary")}>{currentName}</button>
        <div className="channel-next-cue" title={[nextName, slot.nextItemNote].filter(Boolean).join(" · ") || "没有下一条"}>
          <div className="channel-cue-meta">
            <span className="inline-flex items-center gap-1"><CornerDownRight size={12} aria-hidden />下一条</span>
            {nextName && <span>{slot.queuePosition + 2}/{slot.queueLength}</span>}
          </div>
          <div className="truncate">{nextName ?? "—"}</div>
        </div>
      </div>
      <div className="channel-strip-instrument">
        <VerticalFader value={faderPosition ?? slot.faderValue} onChange={onFaderChange} disabled={speedDisabled}
          aria-label={`${slot.label} 速度`} valueText={`${speed}%`} />
        <div className="channel-strip-readings">
          <div className="channel-speed" title="速度">{speed}%</div>
          {maxSpeed < SPEED_CEILING_PERCENT && <small className="text-warning">上限 {maxSpeed}%</small>}
          <div className="channel-time" title={task ? "运行时间 / 序列时长" : "序列时长"} aria-label={time}>
            <Clock3 size={12} aria-hidden />
            <span>{elapsed}{total && <small> / {total}</small>}</span>
          </div>
          {task && <span aria-label="循环次数" className="channel-loop"><Repeat2 size={12} aria-hidden />{loopText(task)}</span>}
        </div>
        <div className="channel-flags">
          {isForced && <ForcedTrajectoryBadge />}
          {safetyGroupOn && <span title="安全组开启"><Shield className="size-3.5 text-show" aria-hidden /></span>}
          <span className="sr-only">{safetyGroupOn ? "安全组开启" : "安全组关闭"}</span>
          {nearestOn && <NearestBadge />}
          {reverseOn && <ReverseBadge />}
          {slot.sequence?.loop && <LoopBadge />}
        </div>
      </div>
      <div className="channel-strip-action">
        {taskControls ?? <button type="button" disabled={isBlocked || !canRun} aria-busy={slot.isBusy || undefined}
          aria-label={`${slot.label} ${actionLabel}`} aria-describedby={notice ? reasonId : undefined}
          onClick={onGo} className={cn("channel-main-key", isReady ? "bg-show text-background hover:bg-show/90" : "bg-primary/15 text-primary hover:bg-primary/25")}>
          {slot.isBusy ? <Loader2 size={15} className="animate-spin" /> : isReady ? <Play size={15} fill="currentColor" /> : <ArrowDownToLine size={16} />}
          {actionLabel}
        </button>}
      </div>
    </div>
  );
};
