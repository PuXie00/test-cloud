import { Close as PopoverClose } from "@radix-ui/react-popover";
import { Undo2, X } from "lucide-react";
import { usePermissions } from "@/app/auth/permissions";
import { canCloseExecCard, canRerunExecCard } from "../../../hooks/exec-card-run-status";
import type { ExecCard } from "../../../hooks/use-exec-cards";

export function isChannelTaskMoving(task: ExecCard): boolean {
  return task.status === "running" || task.status === "stopping" || task.plcActive === true;
}

type Props = {
  task: ExecCard;
  busy: boolean;
  onReverse?: () => void;
  onClose?: () => void;
};

export function ChannelTaskMenu({ task, busy, onReverse, onClose }: Props) {
  const canRun = usePermissions().can("control.run");
  if (!canRun) return null;
  return (
    <>
      {!task.emergencyStopped && task.status !== "error" && (
        <PopoverClose asChild>
          <button type="button" disabled={busy || !canRerunExecCard(task) || !onReverse}
            className="channel-menu-row gap-2 !justify-start" onClick={onReverse}
            title="从当前轨迹位置向相反方向运行">
            <Undo2 className="size-4" aria-hidden />反向回
          </button>
        </PopoverClose>
      )}
      <PopoverClose asChild>
        <button type="button" disabled={busy || !canCloseExecCard(task) || !onClose}
          className="channel-menu-row gap-2 !justify-start" onClick={onClose}>
          <X className="size-4" aria-hidden />关闭任务
        </button>
      </PopoverClose>
    </>
  );
}
