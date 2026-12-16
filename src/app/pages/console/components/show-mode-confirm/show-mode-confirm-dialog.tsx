import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogTitle,
} from "@/app/components/ui/alert-dialog";

type ShowModeConfirmDialogProps = {
  open: boolean;
  direction: "enter" | "exit";
  programName: string;
  onCancel: () => void;
  onConfirm: () => void;
};

export const ShowModeConfirmDialog = ({
  open,
  direction,
  programName,
  onCancel,
  onConfirm,
}: ShowModeConfirmDialogProps) => {
  if (!open) return null;
  const isEnter = direction === "enter";
  return (
    <AlertDialog open={open} onOpenChange={next => { if (!next) onCancel(); }}>
      <AlertDialogContent data-panel-pending-command="Show" className="gap-2 border-0 bg-card p-5 sm:max-w-[420px]">
        <AlertDialogTitle className="text-heading-md font-semibold text-foreground">
          {isEnter ? "进入演出模式" : "退出演出模式"}
        </AlertDialogTitle>
        <AlertDialogDescription className="text-body-sm">
          {isEnter
            ? "进入演出模式后将隐藏配置入口与右栏手动控制，启用锁屏入口。"
            : "退出演出模式将恢复编辑入口与手动控制 Tab。"}
        </AlertDialogDescription>
        <p className="text-body-sm text-foreground">
          已选择的演出节目　<span className="font-mono">{programName}</span>
        </p>
        <AlertDialogFooter className="mt-3">
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>
            {isEnter ? "确认进入" : "确认退出"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};
