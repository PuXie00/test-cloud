import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/app/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/app/components/ui/dialog";
import { Input } from "@/app/components/ui/input";
import type { ProjectVersionEntry } from "@/app/project/project-types";
import { useProject } from "@/app/project/use-project";

type BackupDialogProps = {
  name: string;
  onClose: () => void;
};

export const CreateProjectBackupDialog = ({ name, onClose }: BackupDialogProps) => {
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

export const RestoreProjectBackupDialog = ({
  name, entry, onClose,
}: BackupDialogProps & { entry: ProjectVersionEntry }) => {
  const { restoreProjectBackup } = useProject();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const restore = async (asCopy: boolean) => {
    if (!entry.historyId || busy) return;
    setBusy(true);
    setError("");
    try {
      if (!asCopy && !(await window.toolAPI.confirm({
        title: "覆盖工程",
        message: `用「${entry.version}」覆盖工程「${name}」？`,
        detail: "覆盖前会备份当前版本。",
        danger: true,
        confirmLabel: "覆盖",
      }))) return;
      await restoreProjectBackup(name, entry.historyId, asCopy);
      toast.success(asCopy ? "已恢复为工程副本" : "已恢复工程");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "恢复失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="bg-card sm:max-w-md">
        <DialogHeader>
          <DialogTitle>恢复备份</DialogTitle>
          <DialogDescription>{name} · {entry.version} · {entry.date}</DialogDescription>
        </DialogHeader>
        {error && <p role="alert" className="text-body-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="secondary" disabled={busy} onClick={() => void restore(false)}>覆盖原工程</Button>
          <Button autoFocus disabled={busy} onClick={() => void restore(true)}>恢复为副本</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
