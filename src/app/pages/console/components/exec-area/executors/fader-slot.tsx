import { useContext, useEffect, useRef, useState } from "react";
import { targetWindow } from "@/app/display/target-window";
import { ArrowDownToLine, ChevronLeft, ChevronRight, CornerDownRight, Loader2, Play, Repeat2, Shield, Square } from "lucide-react";
import { ChannelOptions } from "./channel-options";
import { ChannelCueTime } from "./channel-cue-time";
import { ChannelDepartures } from "./channel-departures";
import { ChannelQueuePicker } from "./channel-queue-picker";
import { ChannelTaskMenu } from "./channel-task";
import { channelControls, type ChannelDestination, type ChannelTransfer } from "./channel-controls";
import "./channel-strip.css";
import { cn } from "@/app/components/ui/utils";
import { useConsoleMode } from "../../../hooks/use-console-mode";
import type { FaderSlotState, SlotRunOptions } from "../../../hooks/use-executor-slots";
import { VerticalFader } from "./vertical-fader";
import { usePermissions } from "@/app/auth/permissions";
import { ProjectContext } from "@/app/project/project-provider";
import { SPEED_CEILING_PERCENT, speedTopPercent } from "../../../hooks/speed-cap";
import { useChannelTransitionSummaries } from "../../action-builder/channel-transition-summary";
import { describeChannelTransition } from "../../program-panel/channel-transition-row";
import { ForcedTrajectoryBadge, isForcedTrajectory } from "../../forced-trajectory-badge";
import { LoopBadge } from "../../loop-badge";
import { NearestBadge, ReverseBadge } from "../../run-option-badges";
import { SingleFrameBadge } from "../../single-frame-badge";
import type { AbsentMember } from "../../../hooks/member-problems";
import type { ExecCard } from "../../../hooks/use-exec-cards";
import { isExecCardInTransition } from "../../../hooks/exec-card-run-status";
import { loopText } from "../exec-cards/exec-card";

const LONG_PRESS_MS = 400;
const LONG_PRESS_MOVE_PX = 8;

type FaderSlotProps = {
  hardwareOnline?: boolean;
  transfer?: ChannelTransfer;
  slot: FaderSlotState;
  repairMessage?: string | null;
  /** 这次不参加的模型：离线、报错，或准备时没带上 */
  absent?: readonly AbsentMember[];
  /** 动作页里有没保存的修改；提示优先于待修复，不拦 Ready / GO（运行上次保存的版本） */
  unsaved?: boolean;
  isPreviewing: boolean;
  onPreviewToggle: () => void;
  onPreviewHoldStart: () => void;
  onPreviewHoldEnd: () => void;
  onGo: () => void;
  onCancelReady?: () => void;
  /** 去动作页编辑本通道的动作 */
  onEdit?: () => void;
  onRunOptionsChange?: (patch: Partial<SlotRunOptions>) => void;
  onFaderChange: (value: number) => void;
  onAssignFromDrag: (payload: { chapterId: string; index: number; kind: "sequence"; entryId?: string }) => void;
  task?: ExecCard;
  channelTasks?: readonly ExecCard[];
  onNavigate?: (destination: ChannelDestination) => void;
  onContinue?: () => void;
  onStop?: (cardId: string) => void;
  onReverse?: () => void;
  onClose?: () => void;
  faderPosition?: number;
  onTaskSpeedChange?: (percent: number) => void;
};

export const FaderSlot = ({
  hardwareOnline,
  transfer,
  slot,
  repairMessage,
  absent = [],
  unsaved = false,
  isPreviewing,
  onPreviewToggle,
  onPreviewHoldStart,
  onPreviewHoldEnd,
  onGo,
  onCancelReady,
  onEdit,
  onRunOptionsChange,
  onFaderChange,
  onAssignFromDrag,
  task,
  channelTasks,
  onNavigate,
  onContinue,
  onStop,
  onReverse,
  onClose,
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
  const tasks = channelTasks ?? (task ? [task] : []);
  const { buttons, action, movingTask, endTask, isRunning, otherTaskBlocks, canBrowse, transitionNext, transitionPhase } =
    channelControls(slot, task, tasks, canRun, transfer);
  const otherTaskMoving = movingTask !== undefined && movingTask !== task;
  const isReady = slot.phase === "ready";
  const busy = slot.isBusy || !!transitionPhase;
  const resume = action === "continue";
  const canSetRunOptions = canRun && slot.phase === "idle" && !busy && !task && !otherTaskBlocks;
  const actionLabel = action === "go" ? "GO" : resume ? "继续" : "准备";
  const isBlocked = !buttons.B || Boolean(repairMessage) || (resume && !onContinue);
  const stopping = transitionPhase === "stopping" || movingTask?.status === "stopping";
  const canStop = buttons.D && (endTask ? !!onClose : !!transitionPhase || !!onStop);
  const stopLabel = stopping ? "停止中" : endTask ? "结束" : "停止";
  const isRehearsal = mode === "rehearsal";
  const canDropSequence = isRehearsal && canAssign && !busy;
  const reasonId = `fader-slot-repair-${slot.index}`;
  const notice = unsaved ? "未保存" : repairMessage;
  const speedDisabled = !canRun || busy || (!isReady && !isRunning && !task) || otherTaskMoving ||
    Boolean(task && (task.emergencyStopped || task.status === "error" || task.status === "stopping" || isExecCardInTransition(task)));
  // 与按 C 时的规划一致；现场位置偏离或有接入的模型时，实际时长以运行为准
  const document = useContext(ProjectContext)?.currentProject?.document;
  const transitions = useChannelTransitionSummaries(document, slot.index, slot.queue?.map(({ item, entryId }) => ({
    entryId, sequenceId: item.sequence.id, reverse: item.runOptions?.reverse,
  })) ?? null, slot.channelTransitions);
  const objectName = (objectId: number) => document?.setup.controlledObjects.find((item) => item.id === objectId)?.name;
  const upcoming = transitions?.[slot.queuePosition];
  const upcomingText = upcoming && !upcoming.unavailable ? ` · ${describeChannelTransition(upcoming, objectName)}` : "";
  // 单帧：没有推子，列出谁几秒走。准备前只有编排的出发时刻，准备后换成按实机位置算出的出发表
  const singleFrame = slot.sequence?.singleFrame === true;
  const schedule = !singleFrame ? undefined : task?.departures ?? slot.schedule?.departures ?? slot.sequence?.departures ?? [];
  // 安全组开着时缺一台整条都不走，留着它显示异常
  const departures = safetyGroupOn ? schedule
    : schedule?.filter(({ objectId }) => !absent.some((member) => member.id === objectId));
  const lastDepartMs = slot.sequence?.durationMs ?? 0;
  const time = slot.sequence?.staggeredRefs
    ? task ? { durationMs: task.totalMs ?? Number.NaN }
      : slot.referenceMotion ? { durationMs: slot.referenceMotion.totalMs } : { durationMs: 0, label: "准备后计算时长" }
    : !singleFrame ? { durationMs: lastDepartMs }
    : task ? { durationMs: task.totalMs ?? Number.NaN }
    : slot.schedule ? { durationMs: slot.schedule.totalMs, label: "全程" }
    : { durationMs: lastDepartMs, label: lastDepartMs > 0 ? "末次出发" : "同时出发" };
  // C 键到单帧不动设备，只选中并准备
  const nextSingleFrame = slot.nextSequence?.singleFrame === true;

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

  useEffect(() => () => {
    clearTimer();
    if (holdActiveRef.current) onPreviewHoldEnd();
    holdActiveRef.current = false;
    suppressClickRef.current = false;
    startPointRef.current = null;
  }, [slot.itemKey, onPreviewHoldEnd]);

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
    "data-executor-channel": slot.index,
    role: "group",
    "aria-label": [slot.label, slot.channelNote].filter(Boolean).join(" "),
    onDragOver: handleDragOver,
    onDragLeave: (event: React.DragEvent) => {
      if (!(event.relatedTarget instanceof targetWindow(event.currentTarget).Node && event.currentTarget.contains(event.relatedTarget))) setDropOver(false);
    },
    onDrop: handleDrop,
  };

  if (isEmpty) {
    return (
      <div {...groupProps} className="channel-strip channel-strip-empty" data-drop={dropOver || undefined}
        title={[slot.label, slot.channelNote, canDropSequence && "可从节目列表拖入动作"].filter(Boolean).join(" · ")}>
        <div className="channel-strip-heading">
          <b className="channel-strip-number">{slot.label}</b>
        </div>
        <span aria-hidden className="channel-empty-mark">{dropOver ? "+" : "—"}</span>
      </div>
    );
  }

  const taskState = task?.emergencyStopped ? "总停" : task && {
    running: "运行中", stopped: "已停止", stopping: "停止中", completed: "已结束", paused: "已暂停", error: "异常",
  }[task.status];
  const phase = transitionPhase ? (stopping ? "stopping" : "running") :
    otherTaskMoving ? movingTask.status : task?.emergencyStopped ? "error" : (task?.status ?? slot.phase);
  const status = transitionPhase ? (stopping ? "停止中" : "过渡中") :
    otherTaskMoving ? "通道运行中" : busy ? "处理中" : taskState ?? (isReady ? "待 GO" : isRunning ? "运行中" : "待准备");
  const currentName = task?.name ?? slot.sequence!.name;
  const speed = task?.speedPercent ?? slot.speedPercent;
  const maxSpeed = speedTopPercent(task ? task.maxSpeedPercent : slot.maxSpeedPercent);
  const nextName = slot.nextSequence?.name;
  // 安全组开着又缺模型时不能准备、不能执行，盾牌变黄
  const safetyGroup = <>
    {safetyGroupOn && <span title="安全组开启">
      <Shield className={cn("size-3.5", absent.length > 0 ? "text-warning" : "text-show")} aria-hidden />
    </span>}
    <span className="sr-only">{safetyGroupOn ? "安全组开启" : "安全组关闭"}</span>
  </>;
  const absence = absent.length > 0 && <span className="channel-absence font-sans">缺 {absent.length} 台</span>;
  const keyTitle = (key: keyof typeof buttons, label: string) => hardwareOnline
    ? `${key}${slot.index + 1} · ${label}`
    : label;
  return (
    <div {...groupProps} className="channel-strip" data-phase={phase} data-drop={dropOver || undefined}>
      <ChannelOptions
        key={slot.itemKey}
        hardwareGoTarget={hardwareOnline && canRun}
        canSelectHardwareGo={isReady && !isBlocked}
        slot={slot}
        task={task}
        status={status}
        taskMenu={task && <ChannelTaskMenu task={task} busy={busy} onReverse={otherTaskBlocks ? undefined : onReverse} onClose={onClose} />}
        notice={notice}
        canChangeOptions={canSetRunOptions}
        speedDisabled={speedDisabled}
        onChange={onRunOptionsChange}
        onCancelReady={canRun ? onCancelReady : undefined}
        onEdit={onEdit}
        onSpeedChange={canRun ? onTaskSpeedChange : undefined}
        time={time}
        departures={departures}
        objectName={objectName}
        absent={absent}
      />
      <div className={cn("channel-strip-cues", slot.queue && !task && "channel-queue-cues")}>
        <div className="channel-cue-meta channel-current-row">
          <button type="button" {...previewHandlers} aria-pressed={isPreviewing} aria-label={`预览 ${currentName}${isForced ? "，强制轨迹" : ""}`}
            disabled={Boolean(repairMessage)} title={[currentName, slot.itemNote].filter(Boolean).join(" · ")}
            className={cn("channel-current-cue", isPreviewing && "text-primary")}>{currentName}</button>
          <ChannelQueuePicker key={slot.itemKey} slot={slot} disabled={!canBrowse || !onNavigate}
            transitions={transitions} objectName={objectName}
            onSelect={(itemKey) => onNavigate?.({ itemKey })} />
        </div>
        {notice && <span id={reasonId} className="sr-only">{notice}</span>}
        <ChannelCueTime task={task} {...time}
          marks={departures?.flatMap((item) => ("inPlace" in item && item.inPlace ? [] : [item.departMs]))} />
        <div className="channel-next-cue" title={nextName ? ["下一条", nextName, slot.nextItemNote].filter(Boolean).join(" · ") : "没有下一条"}>
          <CornerDownRight size={12} className="shrink-0 text-muted-foreground" aria-hidden />
          <span className="sr-only">{nextName ? "下一条：" : "没有下一条"}</span>
          <span className="truncate" aria-hidden={nextName ? undefined : true}>{nextName ?? "—"}</span>
        </div>
      </div>
      <div className="channel-strip-navigation">
        <button type="button" className="channel-main-key channel-browse-key" aria-label={`${slot.label} 上一条`}
          title={keyTitle("A", "选中上一条动作")} disabled={!buttons.A || !onNavigate} onClick={() => onNavigate?.(-1)}>
          <ChevronLeft size={14} aria-hidden />上一条
        </button>
        <button type="button" className={cn("channel-main-key", transitionNext ?
          "bg-primary text-primary-foreground enabled:hover:bg-primary/90" : "channel-browse-key")}
          aria-label={`${slot.label} ${transitionNext ? (nextSingleFrame ? "准备下一条" : "过渡到下一条") : "下一条"}`}
          title={keyTitle("C", !transitionNext ? "选中下一条动作"
            : nextSingleFrame ? `准备「${nextName}」，等待 GO` : `过渡到「${nextName}」起点${upcomingText}，准备后等待 GO`)}
          disabled={!buttons.C || !onNavigate} onClick={() => onNavigate?.(1)}>
          {transitionNext ? <span className="leading-tight">{nextSingleFrame ? "准备" : "过渡到"}<br />下一条</span> : <>下一条<ChevronRight size={14} aria-hidden /></>}
        </button>
      </div>
      {singleFrame ? <div className="channel-strip-instrument channel-strip-single">
        <div className="channel-flags">
          <SingleFrameBadge />
          {isForced && <ForcedTrajectoryBadge />}
          {safetyGroup}
          {absence}
        </div>
        <ChannelDepartures departures={departures ?? []} task={task} objectName={objectName} />
      </div> : <div className="channel-strip-instrument">
        <VerticalFader value={faderPosition ?? slot.faderValue} onChange={onFaderChange} disabled={speedDisabled}
          aria-label={`${slot.label} 速度`} valueText={`${speed}%`} />
        <div className="channel-strip-readings">
          <div className="channel-speed" title="速度">{speed}%</div>
          {maxSpeed < SPEED_CEILING_PERCENT && <small className="text-warning">上限 {maxSpeed}%</small>}
          {task && <span aria-label="循环次数" className="channel-loop"><Repeat2 size={12} aria-hidden />{loopText(task)}</span>}
          <div className="channel-flags">
            {isForced && <ForcedTrajectoryBadge />}
            {safetyGroup}
            {nearestOn && <NearestBadge />}
            {reverseOn && <ReverseBadge />}
            {slot.sequence?.loop && <LoopBadge />}
          </div>
          {absence}
        </div>
      </div>}
      <div className="channel-strip-action">
        <button type="button" disabled={isBlocked} aria-busy={busy || undefined}
          title={hardwareOnline ? keyTitle("B", actionLabel) : undefined}
          aria-label={`${slot.label} ${actionLabel}`} aria-describedby={notice ? reasonId : undefined}
          onClick={resume ? onContinue : onGo} className={cn("channel-main-key",
            resume || isReady ? "bg-primary text-primary-foreground enabled:hover:bg-primary/90" :
            "bg-primary/15 text-primary enabled:hover:bg-primary/25")}>
          {busy ? <Loader2 size={15} className="animate-spin" aria-hidden /> : isReady || isRunning || resume ? <Play size={15} fill="currentColor" aria-hidden /> : <ArrowDownToLine size={16} aria-hidden />}
          {actionLabel}
        </button>
        <button type="button" className={cn("channel-main-key", canStop || stopping ? "bg-primary/15 text-primary enabled:hover:bg-primary/25" : "bg-accent text-muted-foreground")}
          aria-label={`${slot.label} ${stopLabel}`}
          title={keyTitle("D", endTask ? "结束任务" : transitionPhase ? "停止通道过渡" : movingTask ? `停止 ${movingTask.name}` : "停止本通道动作")}
          disabled={!canStop} onKeyDown={event => { if (event.repeat) event.preventDefault(); }}
          onClick={() => {
            if (transitionPhase) transfer?.stop();
            else if (movingTask) onStop?.(movingTask.id);
            else if (endTask) onClose?.();
          }}>
          <Square size={14} aria-hidden />{stopLabel}
        </button>
      </div>
    </div>
  );
};
