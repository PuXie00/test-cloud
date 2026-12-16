import { useCallback, useLayoutEffect, useRef, useState } from "react";
import {
  AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/app/components/ui/alert-dialog";
import { onAllStop } from "../../hooks/all-stop-generation";

/** 确认只对发起时的通道、任务和主控会话有效。 */
export function useChannelReplanDialog() {
  const [target, setTarget] = useState<string | null>(null);
  const pending = useRef<{ resolve: (confirmed: boolean) => void; isCurrent: () => boolean } | null>(null);
  const finish = useCallback((confirmed: boolean) => {
    const request = pending.current;
    if (!request) return;
    pending.current = null;
    setTarget(null);
    request.resolve(confirmed && request.isCurrent());
  }, []);
  useLayoutEffect(() => {
    if (pending.current && !pending.current.isCurrent()) finish(false);
  });
  useLayoutEffect(() => {
    const unsubscribe = onAllStop(() => finish(false));
    return () => {
      unsubscribe();
      pending.current?.resolve(false);
      pending.current = null;
    };
  }, [finish]);

  const confirm = (name: string, isCurrent: () => boolean) => new Promise<boolean>((resolve) => {
    if (!isCurrent() || pending.current) return resolve(false);
    pending.current = { resolve, isCurrent };
    setTarget(name);
  });
  const dialog = target !== null && (
    <AlertDialog open onOpenChange={(open) => { if (!open) finish(false); }}>
      <AlertDialogContent className="border-0 bg-card">
        <AlertDialogHeader>
          <AlertDialogTitle className="text-sm font-semibold text-warning">设备已偏离上一条的结束位置</AlertDialogTitle>
          <AlertDialogDescription className="text-body-md text-foreground">
            将从当前位置按默认速度和加减速度重新计算过渡。到达「{target}」起点并准备后，等待手动 GO。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <button type="button" className="h-10 rounded-md bg-muted px-3 text-foreground hover:bg-accent" onClick={() => finish(false)}>
            取消
          </button>
          <button type="button" className="h-10 rounded-md bg-primary px-3 font-semibold text-primary-foreground" onClick={() => finish(true)}>
            按当前位置过渡
          </button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  return { confirm, dialog, cancel: () => finish(false) };
}
