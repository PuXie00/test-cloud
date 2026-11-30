import { useState } from "react";
import { Button } from "@/app/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/app/components/ui/dialog";
import { Textarea } from "@/app/components/ui/textarea";

type ProgramItemNoteDialogProps = {
  name: string;
  note?: string;
  onSave: (text: string) => boolean;
  onClose: () => void;
  trigger: HTMLButtonElement | null;
};

export const ProgramItemNoteDialog = ({ name, note, onSave, onClose, trigger }: ProgramItemNoteDialogProps) => {
  const [draft, setDraft] = useState(note ?? "");
  const [failed, setFailed] = useState(false);

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        aria-describedby={undefined}
        className="gap-4 sm:max-w-md"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          trigger?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>动作备注 · {name}</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (onSave(draft)) onClose();
            else setFailed(true);
          }}
        >
          <Textarea
            aria-label="动作备注"
            autoFocus
            rows={4}
            className="max-h-64 overflow-y-auto"
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              setFailed(false);
            }}
          />
          {failed && <p role="alert" className="text-body-sm text-destructive">动作备注保存失败</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>取消</Button>
            <Button type="submit">保存备注</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
