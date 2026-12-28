import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FC,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import {
  hpyFromPositions,
  planStartTransition,
  type HpyPose,
} from "@/app/project/action-sequence/initial-pose-gate";
import type { NearestStartPlan } from "@/app/project/action-sequence/nearest-start";
import {
  pinUncontrolledAxes,
  resolveActionSequence,
  type ResolvedActionSequence,
} from "@/app/project/action-sequence/resolve-sequence";
import { isSingleFrame, planSingleFrame } from "@/app/project/action-sequence/single-frame";
import { estimateSequenceRefs, getSequenceContentRepairIssue } from "@/app/project/project-motion-readiness";
import { hasStaggeredRefs } from "@/app/project/action-sequence/single-frame-references";
import { useProject } from "@/app/project/use-project";
import { useConsoleNav } from "./use-console-nav";
import { useOptionalControlledObjects } from "./use-controlled-objects";
import { advancePreviewTimeline, buildPreviewTimeline } from "./sequence-preview-timeline";
import { displayedPoses } from "./use-single-frame-estimate";
import {
  DEFAULT_PREVIEW_MULTIPLIER,
  SequencePreviewPlayingContext,
  SequencePreviewContext,
  type SequencePreviewMultiplier,
  type SequencePreviewState,
  type SequencePreviewValue,
  type StartPreviewOptions,
} from "./sequence-preview-context";

const PREVIEW_UNAVAILABLE = "动作序列无法预览";

const IDLE_STATE: SequencePreviewState = {
  sequenceId: null,
  cursorMs: 0,
  isPlaying: false,
  holdMode: false,
  faderPercent: 100,
  multiplier: DEFAULT_PREVIEW_MULTIPLIER,
  totalMs: 0,
  resolved: null,
  timeline: null,
};

export const SequencePreviewProvider: FC<{ children: ReactNode }> = ({ children }) => {
  const { currentProject } = useProject();
  const { activeNav } = useConsoleNav();
  const snapshots = useOptionalControlledObjects()?.snapshots;
  const [state, setState] = useState<SequencePreviewState>(IDLE_STATE);

  const stateRef = useRef(state);
  stateRef.current = state;

  const projectRef = useRef(currentProject);
  projectRef.current = currentProject;

  const snapshotsRef = useRef(snapshots);
  snapshotsRef.current = snapshots;

  const cursorMsRef = useRef(state.cursorMs);
  const faderPercentRef = useRef(state.faderPercent);
  const multiplierRef = useRef(state.multiplier);
  const holdModeRef = useRef(state.holdMode);
  const timelineRef = useRef(state.timeline);
  cursorMsRef.current = state.cursorMs;
  faderPercentRef.current = state.faderPercent;
  multiplierRef.current = state.multiplier;
  holdModeRef.current = state.holdMode;
  timelineRef.current = state.timeline;

  const stopPreview = useCallback(() => {
    cursorMsRef.current = IDLE_STATE.cursorMs;
    faderPercentRef.current = IDLE_STATE.faderPercent;
    multiplierRef.current = IDLE_STATE.multiplier;
    holdModeRef.current = IDLE_STATE.holdMode;
    timelineRef.current = IDLE_STATE.timeline;
    setState(IDLE_STATE);
  }, []);

  const startPreview = useCallback((sequenceId: number, options?: StartPreviewOptions) => {
    const document = projectRef.current?.document;
    const authored = document?.motion.actionSequences.find((entry) => entry.id === sequenceId);
    if (!document || !authored) {
      toast.warning(PREVIEW_UNAVAILABLE);
      return;
    }

    const { controlledObjects: objects, motors } = document.setup;
    const referenced = hasStaggeredRefs(authored);
    const expanded = referenced ? estimateSequenceRefs(authored, document.setup, displayedPoses(objects, snapshotsRef.current ?? [])) : null;
    if (expanded?.status === "error") {
      toast.warning(expanded.message);
      return;
    }
    const sequence = expanded?.sequence ?? authored;
    const issue = getSequenceContentRepairIssue(document, sequence);
    if (issue) {
      toast.warning(issue.message);
      return;
    }
    // 单帧从设备现在的位置出发，没有过渡段，也没有就近、反向和调速
    const single = isSingleFrame(sequence)
      ? planSingleFrame({ sequence, objects, motors, livePoses: displayedPoses(objects, snapshotsRef.current ?? []) })
      : null;
    if (single?.status === "error") {
      toast.warning(single.message);
      return;
    }
    if (single?.status === "in-place") {
      toast.info(`「${sequence.name}」的模型都已在目标位置`);
      return;
    }
    let resolved: ResolvedActionSequence;
    try {
      resolved = resolveActionSequence(single?.run.sequence ?? sequence);
    } catch {
      toast.warning(PREVIEW_UNAVAILABLE);
      return;
    }

    const reverse = !!options?.reverse && !single;
    const telemetryByObjectId = new Map<number, HpyPose>();
    for (const snapshot of snapshotsRef.current ?? []) {
      const positions = (single || referenced) && !snapshot.live ? snapshot.lastPositions : snapshot.positions;
      telemetryByObjectId.set(snapshot.descriptor.id, hpyFromPositions(positions));
    }
    // 序列不控制的轴在预览里停在开始预览时的实时位置
    resolved = pinUncontrolledAxes(resolved, (objectId, axis) => {
      const current = telemetryByObjectId.get(objectId);
      if (!current) return undefined;
      return axis === "v1" ? current.h : axis === "v2" ? current.p : current.y;
    });
    let plan: NearestStartPlan | null = null;
    try {
      plan = single ? null : planStartTransition({
        resolved,
        sequence,
        objects,
        motors,
        telemetryByObjectId,
        nearest: !!options?.nearest,
        reverse,
      });
    } catch (error) {
      toast.warning(`过渡段无法预览：${error instanceof Error ? error.message : String(error)}`);
    }
    const timeline = buildPreviewTimeline(resolved.totalMs, plan, reverse);

    const next: SequencePreviewState = {
      sequenceId,
      cursorMs: 0,
      // 进入预览就开始播放，默认 5 倍速
      isPlaying: options?.autoplay ?? true,
      holdMode: !!options?.holdMode,
      faderPercent: single ? 100 : options?.faderPercent ?? 100,
      multiplier: DEFAULT_PREVIEW_MULTIPLIER,
      totalMs: timeline.totalMs,
      resolved,
      timeline,
    };
    cursorMsRef.current = next.cursorMs;
    faderPercentRef.current = next.faderPercent;
    multiplierRef.current = next.multiplier;
    holdModeRef.current = next.holdMode;
    timelineRef.current = next.timeline;
    setState(next);
  }, []);

  const togglePreview = useCallback(
    (sequenceId: number, options?: StartPreviewOptions) => {
      const current = stateRef.current;
      if (current.sequenceId === sequenceId && !current.holdMode) {
        stopPreview();
        return;
      }
      startPreview(sequenceId, options);
    },
    [startPreview, stopPreview],
  );

  const setCursorMs = useCallback((ms: number) => {
    setState((current) => {
      if (current.sequenceId === null) return current;
      const cursorMs = Math.min(current.totalMs, Math.max(0, ms));
      cursorMsRef.current = cursorMs;
      return { ...current, cursorMs };
    });
  }, []);

  const play = useCallback(() => {
    setState((current) => {
      if (current.sequenceId === null) return current;
      if (current.totalMs > 0 && current.cursorMs >= current.totalMs) {
        cursorMsRef.current = 0;
        return { ...current, cursorMs: 0, isPlaying: true };
      }
      return { ...current, isPlaying: true };
    });
  }, []);

  const pause = useCallback(() => {
    setState((current) => (current.sequenceId === null ? current : { ...current, isPlaying: false }));
  }, []);

  const setMultiplier = useCallback((m: SequencePreviewMultiplier) => {
    multiplierRef.current = m;
    setState((current) => ({ ...current, multiplier: m }));
  }, []);

  useEffect(() => {
    if (!state.isPlaying) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dtMs = now - last;
      last = now;
      const timeline = timelineRef.current;
      if (!timeline) return;
      const advanced = advancePreviewTimeline({
        timeline,
        cursorMs: cursorMsRef.current,
        dtMs,
        faderPercent: faderPercentRef.current,
        multiplier: multiplierRef.current,
        loop: holdModeRef.current,
      });
      cursorMsRef.current = advanced.cursorMs;
      timelineRef.current = advanced.timeline;
      const patch = {
        cursorMs: advanced.cursorMs,
        timeline: advanced.timeline,
        totalMs: advanced.timeline.totalMs,
      };
      if (advanced.ended) {
        setState((current) => ({ ...current, ...patch, isPlaying: false }));
        return;
      }
      setState((current) => ({ ...current, ...patch }));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
    };
  }, [state.isPlaying]);

  // 预览属于当前页面：切到别的页面（搭建 / 动作 / 控制）都退出预览
  useEffect(() => {
    stopPreview();
  }, [activeNav, stopPreview]);

  const prevProjectIdRef = useRef<string | undefined>(undefined);
  const skipProjectIdEffectRef = useRef(true);
  useEffect(() => {
    const projectId = currentProject?.id;
    if (skipProjectIdEffectRef.current) {
      skipProjectIdEffectRef.current = false;
      prevProjectIdRef.current = projectId;
      return;
    }
    if (prevProjectIdRef.current !== projectId) {
      prevProjectIdRef.current = projectId;
      stopPreview();
    }
  }, [currentProject?.id, stopPreview]);

  const actionSequences = currentProject?.document?.motion.actionSequences;
  useEffect(() => {
    const sequenceId = stateRef.current.sequenceId;
    if (sequenceId === null) return;
    const exists = actionSequences?.some((sequence) => sequence.id === sequenceId) ?? false;
    if (!exists) stopPreview();
  }, [actionSequences, stopPreview, state.sequenceId]);

  const value = useMemo<SequencePreviewValue>(
    () => ({
      ...state,
      startPreview,
      togglePreview,
      stopPreview,
      setCursorMs,
      play,
      pause,
      setMultiplier,
    }),
    [state, startPreview, togglePreview, stopPreview, setCursorMs, play, pause, setMultiplier],
  );

  return (
    <SequencePreviewPlayingContext.Provider value={state.isPlaying}>
      <SequencePreviewContext.Provider value={value}>{children}</SequencePreviewContext.Provider>
    </SequencePreviewPlayingContext.Provider>
  );
};
