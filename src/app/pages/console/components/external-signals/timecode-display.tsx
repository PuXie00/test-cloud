import { useSyncExternalStore } from "react";
import type { TimecodeFrame } from "@shared/external-signals";

// 底栏、右屏和「取当前」共享一个输入。相同时码连续到达也表示信号正常。
const listeners = new Set<() => void>();
let latest: TimecodeFrame | null = null;
let unsubscribe: (() => void) | undefined;
let timeout: number | undefined;

function receive(frame: TimecodeFrame | null) {
  window.clearTimeout(timeout);
  if (frame) timeout = window.setTimeout(() => receive(null), 500);
  if (frame?.timecode === latest?.timecode && frame?.fps === latest?.fps) return;
  latest = frame;
  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) unsubscribe = window.csocketApi?.onTimecode?.(receive);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      unsubscribe?.();
      window.clearTimeout(timeout);
      latest = null;
    }
  };
}

export const useTimecodeFrame = () => useSyncExternalStore(subscribe, () => latest);

export function TimecodeDisplay({ variant }: { variant: "compact" | "workspace" }) {
  const frame = useTimecodeFrame();
  const workspace = variant === "workspace";
  const Container = workspace ? "section" : "span";
  return (
    <Container
      aria-label="时码"
      className={workspace
        ? "flex min-h-0 min-w-0 flex-[3] flex-col items-center justify-center gap-1 overflow-hidden rounded-lg bg-card px-2 [container-type:size]"
        : "inline-flex shrink-0 items-baseline gap-2 whitespace-nowrap"}
    >
      <span className="text-body-sm text-muted-foreground">{workspace ? "Timecode" : "TC"}</span>
      <span className={`font-mono font-semibold tabular-nums ${frame ? "text-show" : "text-muted-foreground"} ${workspace
        ? "whitespace-nowrap text-[length:min(14cqw,38cqh)] leading-none" : "text-[14px]"}`}>
        {frame?.timecode ?? "--:--:--:--"}
      </span>
      <span className={`font-mono tabular-nums text-muted-foreground ${workspace ? "text-mono-md" : "w-[10ch] text-mono-sm"}`}>
        {frame ? `${frame.fps} FPS` : "无信号"}
      </span>
    </Container>
  );
}
