import { useCallback, useEffect, useRef, type PointerEvent } from "react";
import { CircleHelp } from "lucide-react";
import { useDisplayDocument } from "@/app/display/display-document";
import type { SetupMotionRangePreview, Viz3DEngine } from "@/app/viz3d";

type PreviewEngine = Pick<Viz3DEngine, "setSetupMotionRangePreview">;

const HOLD_MS = 400;
const HOLD_MOVE_PX = 8;
const previewOwners = new WeakMap<PreviewEngine, object>();

type PreviewPress = {
  pointerId: number;
  x: number;
  y: number;
  timer: ReturnType<typeof setTimeout>;
};

type MotionRangePreviewButtonProps = {
  engine: PreviewEngine;
  label: string;
  requests: readonly SetupMotionRangePreview[];
};

export const MotionRangePreviewButton = ({ engine, label, requests }: MotionRangePreviewButtonProps) => {
  const owner = useRef({});
  const press = useRef<PreviewPress | null>(null);
  const latestRequests = useRef(requests);
  const hostWindow = useDisplayDocument().defaultView;
  const accessibleName = `在 3D 中查看${label}`;

  const end = useCallback(() => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
    if (previewOwners.get(engine) !== owner.current) return;
    previewOwners.delete(engine);
    engine.setSetupMotionRangePreview([]);
  }, [engine]);

  const show = () => {
    if (previewOwners.get(engine) === owner.current) return;
    previewOwners.set(engine, owner.current);
    engine.setSetupMotionRangePreview(latestRequests.current);
  };

  useEffect(() => {
    const previous = latestRequests.current;
    latestRequests.current = requests;
    if (previewOwners.get(engine) !== owner.current) return;
    const unchanged = previous.length === requests.length && previous.every((entry, index) => {
      const next = requests[index]!;
      return entry.objectId === next.objectId && entry.axis === next.axis &&
        entry.min === next.min && entry.max === next.max &&
        entry.swingRange?.min === next.swingRange?.min && entry.swingRange?.max === next.swingRange?.max;
    });
    if (!unchanged) engine.setSetupMotionRangePreview(requests);
  }, [engine, requests]);

  useEffect(() => {
    hostWindow?.addEventListener("blur", end);
    return () => {
      hostWindow?.removeEventListener("blur", end);
      end();
    };
  }, [end, hostWindow]);

  const handlePress = (event: PointerEvent<HTMLSpanElement>) => {
    if (event.button !== 0 || (event.pointerType !== "touch" && event.pointerType !== "pen") || press.current) return;
    press.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      timer: setTimeout(show, HOLD_MS),
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handleMove = (event: PointerEvent<HTMLSpanElement>) => {
    const start = press.current;
    if (start?.pointerId === event.pointerId && Math.hypot(event.clientX - start.x, event.clientY - start.y) > HOLD_MOVE_PX) {
      end();
    }
  };

  const handleRelease = (event: PointerEvent<HTMLSpanElement>) => {
    if (press.current?.pointerId === event.pointerId) end();
  };

  return (
    // 只读属性区也能查看范围，沿用折叠标题的可聚焦按钮语义。
    <span
      role="button"
      tabIndex={0}
      aria-label={accessibleName}
      title={accessibleName}
      className="inline-flex h-5 w-5 shrink-0 touch-manipulation select-none items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:w-10"
      onPointerEnter={(event) => { if (event.pointerType === "mouse") show(); }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") end();
        else handleRelease(event);
      }}
      onPointerDown={handlePress}
      onPointerMove={handleMove}
      onPointerUp={handleRelease}
      onPointerCancel={handleRelease}
      onLostPointerCapture={handleRelease}
      onContextMenu={(event) => event.preventDefault()}
      onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) show(); }}
      onBlur={end}
      onKeyDown={(event) => {
        if (event.key === "Escape") end();
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        show();
      }}
    >
      <CircleHelp className="h-3.5 w-3.5" aria-hidden />
    </span>
  );
};
