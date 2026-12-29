import { useCallback, useEffect, useRef } from "react";
import type { TimeSpan } from "./pose-moments";

/** 到位以后再停一会儿，看得清停成什么样 */
const LINGER_MS = 500;

type SegmentReviewArgs = {
  /** 要看的一段；null 是没有可看的 */
  span: TimeSpan | null;
  cursorMs: number;
  totalMs: number;
  isPlaying: boolean;
  playFrom: (ms: number) => void;
  pause: () => void;
  /** 放完把游标放回原处 */
  onReturn: (ms: number) => void;
};

/** 看这一段：从头放到尾再停一会儿，回到原来的游标，选中不丢。中途按暂停就停在那里 */
export const useSegmentReview = ({ span, cursorMs, totalMs, isPlaying, playFrom, pause, onReturn }: SegmentReviewArgs) => {
  const running = useRef<{ stopMs: number; backMs: number } | null>(null);

  useEffect(() => {
    const run = running.current;
    if (!run) return;
    if (cursorMs >= run.stopMs) {
      running.current = null;
      pause();
      onReturn(run.backMs);
    } else if (!isPlaying) {
      running.current = null;
    }
  }, [cursorMs, isPlaying, pause, onReturn]);

  const available = span !== null && span.startMs < totalMs;
  const start = useCallback(() => {
    if (!span || isPlaying || span.startMs >= totalMs) return;
    running.current = { stopMs: Math.min(totalMs, span.endMs + LINGER_MS), backMs: cursorMs };
    playFrom(span.startMs);
  }, [span, isPlaying, totalMs, cursorMs, playFrom]);

  return { start, available };
};
