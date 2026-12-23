import { useState, type FormEvent } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/app/components/ui/dialog";
import {
  SEQUENCE_NAME_MAX_LENGTH,
  sequenceNameError,
} from "@/app/project/action-sequence/sequence-name";
import { nextPastedSequenceName } from "../action-clipboard";
import { useActionBuilder } from "../use-action-builder";

type SequenceNameDialogProps = {
  /** 序列库里右键的可以不是当前选中的 */
  sequenceId: number;
  /** 另存：用新名字存成一条新序列，原来的不动。不传是重命名 */
  saveAs?: boolean;
  onClose: () => void;
};

/** 给动作序列取名：重命名和另存共用 */
export const SequenceNameDialog = ({ sequenceId, saveAs = false, onClose }: SequenceNameDialogProps) => {
  const { sequences, handleRenameSequence, handleSequenceSaveAs } = useActionBuilder();
  const name = sequences.find((item) => item.id === sequenceId)?.name ?? "";
  const taken = sequences.filter((item) => saveAs || item.id !== sequenceId).map((item) => item.name);
  const [draft, setDraft] = useState(() => (saveAs ? nextPastedSequenceName(name, taken) : name));
  const [submitError, setSubmitError] = useState<string | null>(null);
  const error = submitError ?? sequenceNameError(draft, taken);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (error) return;
    const failed = saveAs ? handleSequenceSaveAs(sequenceId, draft) : handleRenameSequence(draft, sequenceId);
    if (failed) setSubmitError(failed);
    else onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="gap-0 border-0 bg-card p-0 shadow-[0_4px_24px_rgba(0,0,0,0.4)] sm:max-w-[360px]">
        <DialogHeader className="bg-muted px-4 py-3 pr-10 text-left">
          <DialogTitle className="text-heading-md text-foreground">{saveAs ? `另存「${name}」` : "修改序列名"}</DialogTitle>
          <DialogDescription className="text-body-sm text-muted-foreground">
            不超过 {SEQUENCE_NAME_MAX_LENGTH} 个字符，且不能与其他序列重名
          </DialogDescription>
        </DialogHeader>
        <form className="bg-background p-4" onSubmit={handleSubmit}>
          <label htmlFor="sequence-name" className="mb-1 block text-body-sm text-muted-foreground">
            序列名
          </label>
          <input
            id="sequence-name"
            aria-label="序列名"
            value={draft}
            autoFocus
            onFocus={saveAs ? (event) => event.target.select() : undefined}
            // 不在输入时截断：中文输入法拼写中的拼音也在 value 里，截断会把拼音吃掉；超长交给下面的提示和禁用的确定键
            onChange={(event) => {
              setSubmitError(null);
              setDraft(event.target.value);
            }}
            className="h-10 w-full rounded-md border border-border/60 bg-input-background px-3 text-body-md text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          {error ? <p className="mt-2 text-body-sm text-warning">{error}</p> : null}
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-10 rounded-md border border-border px-3 text-body-sm text-foreground hover:bg-accent"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={error !== null}
              className="h-10 rounded-md bg-primary px-3 text-body-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-40"
            >
              {saveAs ? "另存" : "确定"}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
};
