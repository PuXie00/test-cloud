import { targetWindow } from "@/app/display/target-window";
import { followDragPointer } from "./follow-drag-pointer";
import { dragThresholdOf, useDragClickGuard } from "./suppress-click";
import { pxToMs } from "./timeline-data";
import { useTimelineEdgeScroll } from "./timeline-edge-scroll";

type TimeDrag = {
  /** 从按下的地方算起挪了多久，拖到边上视图滚过的也算进去 */
  onMove: (deltaMs: number) => void;
  onEnd: () => void;
};

/**
 * 时间轴上按住横着拖：过了阈值才算拖，拖到时间区边上视图自己滚。
 * 拖完浏览器还会补一次 click，点击处理里先用 consumeDragClick 认出来。
 */
export const useTimeDrag = (pxPerSecond: number) => {
  const dragClick = useDragClickGuard();
  const beginEdgeScroll = useTimelineEdgeScroll();
  return {
    consumeDragClick: dragClick.consumeDragClick,
    start: (event: React.PointerEvent<HTMLElement>, drag: TimeDrag | undefined) => {
      if (event.button !== 0) return;
      event.stopPropagation();
      dragClick.pressStarted();
      if (!drag) return;
      const startX = event.clientX;
      const thresholdPx = dragThresholdOf(event);
      let lastClientX = startX;
      let moved = false;
      const handleMove = ({ clientX }: Pick<PointerEvent, "clientX">) => {
        lastClientX = clientX;
        const dx = clientX - startX;
        if (!moved && Math.abs(dx) < thresholdPx) return;
        moved = true;
        drag.onMove(pxToMs(dx, pxPerSecond) + edgeScroll.shiftMs());
      };
      const finish = () => {
        edgeScroll.end();
        if (!moved) return;
        dragClick.dragEnded();
        drag.onEnd();
      };
      followDragPointer(targetWindow(event.currentTarget), event.pointerId, handleMove, finish, finish);
      const edgeScroll = beginEdgeScroll(event.pointerId, () => handleMove({ clientX: lastClientX }));
    },
  };
};
