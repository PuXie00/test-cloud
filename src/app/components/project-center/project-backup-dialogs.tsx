import { useState } from "react";
import { toast } from "sonner";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/app/components/ui/alert-dialog";
import { Button } from "@/app/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/app/components/ui/dialog";
import { Input } from "@/app/components/ui/input";
import { canOpenProject } from "@/app/project/project-compat";
import { ProjectIpcError } from "@/app/project/project-ipc";
import type { ProjectRecord, ProjectVersionEntry } from "@/app/project/project-types";
import { formatVersionMoment } from "@/app/project/project-utils";
import { useProject } from "@/app/project/use-project";

export const CreateProjectBackupDialog = ({ name, onClose }: { name: string; onClose: () => void }) => {
  const { createProjectBackup } = useProject();
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const createBackup = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await createProjectBackup(name, label.trim() || undefined);
      toast.success("已创建工程备份");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "备份失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="bg-card sm:max-w-md" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>手动备份</DialogTitle>
        </DialogHeader>
        <form className="grid gap-4 mt-2" onSubmit={(event) => { event.preventDefault(); void createBackup(); }}>
          <Input
            aria-label="备份名称（选填）"
            placeholder="备份名称（选填）"
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            disabled={busy}
          />
          {error && <p role="alert" className="text-body-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>取消</Button>
            <Button type="submit" disabled={busy}>{busy ? "备份中…" : "创建备份"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

/** 恢复到历史版本，恢复到原工程；手动备份盖不回去时新建副本 */
export const RestoreProjectVersionDialog = ({ project, entry, onClose }: {
  project: ProjectRecord;
  entry: ProjectVersionEntry;
  onClose: () => void;
}) => {
  const { currentProject, openProject, restoreProjectBackup, restoreUnopenableVersion, restoreVersion } = useProject();
  const name = project.folderName;
  const openable = canOpenProject(project);
  const manual = entry.kind === "manual";
  // 手动备份不能盖到读不出来的工程上
  const [asCopy, setAsCopy] = useState(manual && !openable);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const moment = entry.createdAt ? formatVersionMoment(new Date(entry.createdAt)) : entry.date;
  const version = (
    <><time dateTime={entry.createdAt} className="whitespace-nowrap text-foreground">「{moment}」</time>的版本「{entry.version}」</>
  );

  const restoreEntry = async (historyId: string) => {
    if (manual) return restoreProjectBackup(name, historyId, asCopy);
    if (!openable) return restoreUnopenableVersion(name, historyId);
    if (currentProject?.folderName !== name) await openProject(name);
    return restoreVersion(historyId);
  };

  const restore = async () => {
    if (!entry.historyId || busy) return;
    setBusy(true);
    setError("");
    try {
      await restoreEntry(entry.historyId);
      toast.success(asCopy ? "已恢复为工程副本" : `已恢复到「${moment}」的版本`);
      onClose();
    } catch (err) {
      const code = err instanceof ProjectIpcError ? err.code : "";
      // 列表显示后工程文件才坏掉或被换掉：改成新建副本，由用户再确认一次
      if (code === "RECOVERY_CONFLICT" && !asCopy) setAsCopy(true);
      else if (code !== "CANCELLED") setError(err instanceof Error ? err.message : "恢复失败");
      setBusy(false);
    }
  };

  return (
    <AlertDialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <AlertDialogContent className="bg-card sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle>{asCopy ? "恢复为副本" : "恢复到该版本"}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="grid gap-2">
              {asCopy ? (
                <p>工程「{project.name}」无法直接恢复，将用{version}新建一个副本，原工程不变。</p>
              ) : (
                <>
                  <p>将工程「{project.name}」恢复到{version}。</p>
                  <p>当前版本会先自动备份。</p>
                </>
              )}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && <p role="alert" className="text-body-sm text-destructive">{error}</p>}
        <AlertDialogFooter className="flex-row justify-end">
          <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
          <Button disabled={busy} onClick={() => void restore()}>{busy ? "正在恢复…" : "恢复"}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};
