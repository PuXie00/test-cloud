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
  title: string;
  subject?: "动作" | "通道";
  note?: string;
  itemChanged: boolean;
  onSave: (text: string) => boolean | "item-changed";
  onClose: () => void;
  trigger: HTMLButtonElement | null;
};

export const ProgramItemNoteDialog = ({
  title,
  subject = "动作",
  note,
  itemChanged,
  onSave,
  onClose,
  trigger,
}: ProgramItemNoteDialogProps) => {
  const [draft, setDraft] = useState(note ?? "");
  const [saveError, setSaveError] = useState<false | "item-changed" | null>(null);
  const stale = itemChanged || saveError === "item-changed";
  const errorMessage = stale
    ? (subject === "动作" ? "动作条目已变更，请重新打开要编辑的条目。" : "通道备注已变更，请重新打开。")
    : saveError === false ? `${subject}备注保存失败` : null;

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
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (stale) return;
            const result = onSave(draft);
            if (result === true) onClose();
            else setSaveError(result);
          }}
        >
          <Textarea
            aria-label={`${subject}备注`}
            autoFocus
            rows={4}
            className="max-h-64 overflow-y-auto"
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              if (saveError === false) setSaveError(null);
            }}
          />
          {errorMessage && <p role="alert" className="text-body-sm text-destructive">{errorMessage}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>取消</Button>
            <Button type="submit" disabled={stale}>保存备注</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
