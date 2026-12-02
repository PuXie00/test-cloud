import { useState } from "react";
import { toast } from "sonner";
import { useAuth } from "@/app/auth/use-auth";
import { usePermissions } from "@/app/auth/permissions";
import { Button } from "@/app/components/ui/button";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/app/components/ui/alert-dialog";
import { useProject } from "@/app/project/use-project";
import { formatProjectModifiedAt } from "@/app/project/project-utils";

export const ProjectRecoveryDialog = () => {
  const { isAuthenticated } = useAuth();
  const { pendingRecovery, resolveProjectRecovery } = useProject();
  if (!isAuthenticated || !pendingRecovery) return null;
  return <RecoveryChoice key={pendingRecovery.point.id} recovery={pendingRecovery} onChoose={resolveProjectRecovery} />;
};

type ProjectContext = ReturnType<typeof useProject>;
const RecoveryChoice = ({ recovery, onChoose }: {
  recovery: NonNullable<ProjectContext["pendingRecovery"]>;
  onChoose: ProjectContext["resolveProjectRecovery"];
}) => {
  const [choosing, setChoosing] = useState(false);
  const { point, officialReadable } = recovery;
  const { can } = usePermissions();
  const busy = choosing || Boolean(recovery.busy);
  const canRestore = can("project.files");
  const resumeHint = canRestore ? "用上次编辑的内容替换并打开工程" : "需要工程文件管理权限";
  const openHint = officialReadable ? "打开已保存的工程" : "已保存的工程无法打开";
  const choose = async (action: "resume" | "open" | "cancel") => {
    if (busy) return;
    setChoosing(true);
    try {
      await onChoose(action);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "打开失败");
      setChoosing(false);
    }
  };

  return (
    <AlertDialog open onOpenChange={(open) => { if (!open) void choose("cancel"); }}>
      <AlertDialogContent className="bg-card sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle>继续上次编辑？</AlertDialogTitle>
          <AlertDialogDescription className="flex items-center justify-between gap-3 rounded-md bg-muted px-3 py-2">
            上次编辑时间
            <time dateTime={point.createdAt} className="font-mono tabular-nums text-foreground">
              {formatProjectModifiedAt(new Date(point.createdAt))}
            </time>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="flex-row justify-end">
        <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
          <span title={openHint}>
            <Button variant="secondary" title={openHint} disabled={busy || !officialReadable} onClick={() => void choose("open")}>
              忽略
            </Button>
          </span>
          <span title={resumeHint}>
            <Button title={resumeHint} disabled={busy || !canRestore} onClick={() => void choose("resume")}>
              {busy ? "正在打开…" : "继续"}
            </Button>
          </span>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};
