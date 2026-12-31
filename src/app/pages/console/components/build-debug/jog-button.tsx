import { useCallback, useEffect, useRef, type PointerEvent, type ReactNode } from "react";
import { useDisplayDocument } from "@/app/display/display-document";
import { cn } from "@/app/components/ui/utils";

type JogButtonProps = {
  direction: 1 | -1;
  /** 目标所在主控的会话，变了就停下 */
  session?: string | null;
  onHoldStart: (direction: 1 | -1) => boolean | void;
  onHoldEnd: () => void;
  disabled?: boolean;
  ariaLabel: string;
  dataGuide?: string;
  children: ReactNode;
  className?: string;
};

type JogTrigger = number | "ArrowUp" | "ArrowDown";

/** 锁定按下时的设备和输入源，松开其他按键或指针不影响本次点动。 */
export const JogButton = ({
  direction,
  session,
  onHoldStart,
  onHoldEnd,
  disabled,
  ariaLabel,
  dataGuide,
  children,
  className,
}: JogButtonProps) => {
  const hold = useRef<{ trigger: JogTrigger; stop: () => void } | null>(null);
  const hostDocument = useDisplayDocument();

  const start = (trigger: JogTrigger, dir: 1 | -1) => {
    if (disabled || hold.current || onHoldStart(dir) === false) return;
    hold.current = { trigger, stop: onHoldEnd };
  };

  const stopIfHolding = useCallback(() => {
    const active = hold.current;
    hold.current = null;
    active?.stop();
  }, []);

  const handlePointerEnd = (event: PointerEvent) => {
    if (hold.current?.trigger === event.pointerId) stopIfHolding();
  };

  // 按住时按钮被卸载（换人后没了调试权限、切页）或窗口失焦，抬起事件不会来：先停下，不能让电机一直走
  useEffect(() => {
    const host = hostDocument.defaultView;
    const onVisibilityChange = () => { if (hostDocument.hidden) stopIfHolding(); };
    host?.addEventListener("blur", stopIfHolding);
    host?.addEventListener("pagehide", stopIfHolding);
    hostDocument.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      host?.removeEventListener("blur", stopIfHolding);
      host?.removeEventListener("pagehide", stopIfHolding);
      hostDocument.removeEventListener("visibilitychange", onVisibilityChange);
      stopIfHolding();
    };
  }, [hostDocument, session, stopIfHolding]);

  useEffect(() => {
    if (disabled) stopIfHolding();
  }, [disabled, stopIfHolding]);

  return (
    <button
      data-guide={dataGuide}
      data-hold-to-move
      type="button"
      aria-label={ariaLabel}
      aria-keyshortcuts={direction === 1 ? "ArrowUp" : "ArrowDown"}
      disabled={disabled}
      onKeyDown={(event) => {
        const { key } = event;
        if ((key !== "ArrowUp" && key !== "ArrowDown") || event.defaultPrevented ||
          event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
          event.currentTarget !== hostDocument.activeElement) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) start(key, key === "ArrowUp" ? 1 : -1);
      }}
      onKeyUp={(event) => {
        if (event.key !== hold.current?.trigger) return;
        event.preventDefault();
        event.stopPropagation();
        stopIfHolding();
      }}
      onBlur={() => { if (typeof hold.current?.trigger === "string") stopIfHolding(); }}
      onPointerDown={(event) => { if (event.button === 0) start(event.pointerId, direction); }}
      onPointerUp={handlePointerEnd}
      onPointerLeave={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
      onLostPointerCapture={handlePointerEnd}
      className={cn(
        "inline-flex h-10 min-w-[44px] items-center justify-center rounded-md border border-border bg-input-background text-foreground transition-colors hover:bg-accent disabled:pointer-events-none disabled:opacity-40",
        "[@media(pointer:coarse)]:h-11",
        className,
      )}
    >
      {children}
    </button>
  );
};
