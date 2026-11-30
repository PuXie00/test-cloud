import { useState } from "react";
import { NotebookPen } from "lucide-react";
import { Button, buttonVariants } from "@/app/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/app/components/ui/dialog";
import { Textarea } from "@/app/components/ui/textarea";

type ProgramNoteEditorProps = {
  name: string;
  note?: string;
  onSave: (text: string) => boolean;
};

export const ProgramNoteEditor = ({ name, note, onSave }: ProgramNoteEditorProps) => {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [failed, setFailed] = useState(false);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setDraft(note ?? "");
          setFailed(false);
        }
        setOpen(next);
      }}
    >
      <DialogTrigger
        aria-label={`编辑节目备注 ${name}`}
        className={buttonVariants({ size: "sm", variant: "ghost", className: "gap-1" })}
      >
        <NotebookPen className="size-3.5" aria-hidden /> 备注
      </DialogTrigger>
      <DialogContent aria-describedby={undefined} className="gap-4 sm:max-w-md">
        <DialogHeader>
          <DialogTitle>节目备注 · {name}</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (onSave(draft)) setOpen(false);
            else setFailed(true);
          }}
        >
          <Textarea
            aria-label="节目备注"
            autoFocus
            rows={4}
            className="max-h-64 overflow-y-auto"
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              setFailed(false);
            }}
          />
          {failed && <p role="alert" className="text-body-sm text-destructive">节目备注保存失败</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>取消</Button>
            <Button type="submit">保存备注</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
