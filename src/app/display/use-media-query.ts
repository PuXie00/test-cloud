import { useCallback, useSyncExternalStore } from "react";
import { useDisplayDocument } from "./display-document";

/** 这台设备能用手指点：点击范围、行高按触屏来 */
export const TOUCH_AVAILABLE_QUERY = "(any-pointer: coarse)";

/** 组件所在那个窗口的媒体查询；接上、拔掉触屏或改窗口大小时跟着变 */
export const useMediaQuery = (query: string): boolean => {
  const view = useDisplayDocument().defaultView ?? window;
  const subscribe = useCallback(
    (onChange: () => void) => {
      const list = view.matchMedia?.(query);
      list?.addEventListener?.("change", onChange);
      return () => list?.removeEventListener?.("change", onChange);
    },
    [view, query],
  );
  return useSyncExternalStore(subscribe, () => view.matchMedia?.(query)?.matches ?? false);
};
