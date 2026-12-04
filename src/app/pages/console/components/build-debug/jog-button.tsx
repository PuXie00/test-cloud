import { useEffect, useRef, type PointerEvent, type ReactNode } from "react";
import { useDisplayDocument } from "@/app/display/display-document";
import { cn } from "@/app/components/ui/utils";

type JogButtonProps = {
  onHoldStart: () => boolean | void;
  onHoldEnd: () => void;
  disabled?: boolean;
  ariaLabel: string;
  dataGuide?: string;
  children: ReactNode;
  className?: string;
};

/** 按下点动，抬起停止 */
export const JogButton = ({
  onHoldStart,
  onHoldEnd,
  disabled,
  ariaLabel,
  dataGuide,
  children,
  className,
}: JogButtonProps) => {
  const holding = useRef(false);
  const hostDocument = useDisplayDocument();
  const pointer = useRef<number | undefined>(undefined);
  const stopHeld = useRef(onHoldEnd);

  const handlePointerDown = (event: PointerEvent) => {
    if (disabled || holding.current || event.button !== 0) return;
    pointer.current = event.pointerId;
    holding.current = true;
    stopHeld.current = onHoldEnd;
    if (onHoldStart() === false) {
      holding.current = false;
      pointer.current = undefined;
    }
  };

  const handlePointerEnd = (event: PointerEvent) => {
    if (!holding.current || event.pointerId !== pointer.current) return;
    holding.current = false;
    stopHeld.current();
  };

  // 按住时按钮被卸载（换人后没了调试权限、切页）或窗口失焦，抬起事件不会来：先停下，不能让电机一直走
  useEffect(() => {
    const stopIfHolding = () => {
      if (!holding.current) return;
      holding.current = false;
      stopHeld.current();
    };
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
  }, [hostDocument]);

  useEffect(() => {
    if (disabled && holding.current) {
      holding.current = false;
      stopHeld.current();
    }
  }, [disabled]);

  return (
    <button
      data-guide={dataGuide}
      type="button"
      aria-label={ariaLabel}
      disabled={disabled}
      onPointerDown={handlePointerDown}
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
