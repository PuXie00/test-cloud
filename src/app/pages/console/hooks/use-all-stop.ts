import { useCallback, useRef } from "react";
import { toast } from "sonner";
import { usePlcRuntime } from "./plc-runtime-provider";
import { useExecCardActions } from "./use-exec-cards";
import { useExecutorSlotActions } from "./use-executor-slots";
import { beginAllStop } from "./all-stop-generation";

/** 鼠标可直接绑定无参形式；物理总停由主进程先发送，界面只等待该次应答。 */
type AllStop = { (): void; (alreadySent: Promise<boolean>): void };

export const useAllStop = (): AllStop => {
  const { emergencyStopAll, clearAll } = useExecCardActions();
  const { resetAllSlots } = useExecutorSlotActions();
  const { allStopAll, summary } = usePlcRuntime();
  const plcs = useRef(summary.plcs);
  plcs.current = summary.plcs;

  return useCallback((alreadySent?: Promise<boolean>) => {
    const end = beginAllStop();
    emergencyStopAll();
    const result = typeof alreadySent?.then === "function" ? alreadySent : allStopAll();
    void result.catch(() => false).then((stopped) => {
      if (!stopped) {
        toast.error("总停止失败");
        return;
      }
      clearAll();
      resetAllSlots();
      // 结果只看连着的主控。离线的可能还在动，要说清楚
      const offline = plcs.current.filter(({ tone }) => tone === "offline").map(({ name }) => name);
      if (offline.length > 0) {
        toast.warning(`${offline.length > 3 ? `${offline[0]} 等 ${offline.length} 台主控` : `${offline.join("、")} `}离线，没有确认停止`);
      }
    }).finally(end);
  }, [emergencyStopAll, allStopAll, clearAll, resetAllSlots]);
};
