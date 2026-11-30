import { useState, type FormEvent } from "react";
import { Pencil } from "lucide-react";
import { Button } from "@/app/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/app/components/ui/dialog";
import { Input } from "@/app/components/ui/input";

type ChapterRenameButtonProps = {
  name: string;
  onRename: (name: string) => boolean;
};

export const ChapterRenameButton = ({ name, onRename }: ChapterRenameButtonProps) => {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(name);
  const [failed, setFailed] = useState(false);
  const nextName = draft.trim();

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      setDraft(name);
      setFailed(false);
    }
    setOpen(nextOpen);
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!nextName) return;
    if (nextName === name || onRename(nextName)) {
      setOpen(false);
    } else {
      setFailed(true);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <button
          type="button"
          title="重命名章节"
          aria-label={`重命名章节 ${name}`}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <Pencil className="size-3.5" aria-hidden />
        </button>
      </DialogTrigger>
      <DialogContent aria-describedby={undefined} className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>重命名章节</DialogTitle>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={handleSubmit}>
          <label className="grid gap-1 text-body-sm">
            <Input
              aria-label="章节名称"
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                setFailed(false);
              }}
            />
          </label>
          {failed && <p role="alert" className="text-body-sm text-warning">章节名称保存失败</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>取消</Button>
            <Button type="submit" disabled={!nextName}>保存</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
