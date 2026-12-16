import { useCallback } from "react";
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
  const { allStopAll } = usePlcRuntime();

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
    }).finally(end);
  }, [emergencyStopAll, allStopAll, clearAll, resetAllSlots]);
};
