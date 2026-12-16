import { useState, type FormEvent } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/app/components/ui/dialog";
import { Input } from "@/app/components/ui/input";
import { sanitizeNumericDraft } from "@/app/components/ui/input-numeric";

/** 右键菜单里要填一个秒数的操作（统一时长、错峰间隔） */
export type SecondsPrompt = {
  title: string;
  description: string;
  /** 输入框前的说明，也是它的名字 */
  label: string;
  initialSeconds: number;
  /** 最小值（秒） */
  min: number;
  onConfirm: (seconds: number) => void;
};

const roundTenth = (value: number): number => Math.round(value * 10) / 10;

/** 填一个秒数（到 0.1 s），按确定才执行；prompt 为 null 时关闭 */
export const SecondsPromptDialog = ({
  prompt,
  onClose,
}: {
  prompt: SecondsPrompt | null;
  onClose: () => void;
}) => (
  <Dialog open={prompt !== null} onOpenChange={(open) => !open && onClose()}>
    <DialogContent className="gap-0 border-0 bg-card p-0 shadow-[0_4px_24px_rgba(0,0,0,0.4)] sm:max-w-[360px]">
      <DialogHeader className="bg-muted px-4 py-3 pr-10 text-left">
        <DialogTitle className="text-heading-md text-foreground">{prompt?.title}</DialogTitle>
        <DialogDescription className="text-body-sm text-muted-foreground">{prompt?.description}</DialogDescription>
      </DialogHeader>
      {prompt && <SecondsForm key={prompt.title} prompt={prompt} onClose={onClose} />}
    </DialogContent>
  </Dialog>
);

function SecondsForm({ prompt, onClose }: { prompt: SecondsPrompt; onClose: () => void }) {
  const [draft, setDraft] = useState(() => String(roundTenth(prompt.initialSeconds)));
  const value = Number(draft);
  const valid = draft !== "" && Number.isFinite(value) && value >= prompt.min;

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!valid) return;
    prompt.onConfirm(value);
    onClose();
  };

  return (
    <form className="bg-background p-4" onSubmit={handleSubmit}>
      <label className="flex items-center gap-2 text-body-sm text-muted-foreground">
        <span className="min-w-0 flex-1">{prompt.label}</span>
        <Input
          aria-label={prompt.label}
          aria-invalid={!valid}
          type="text"
          inputMode="decimal"
          min={prompt.min}
          value={draft}
          autoFocus
          onChange={(event) => {
            const next = sanitizeNumericDraft(event.target.value, 1);
            if (next !== null) setDraft(next);
          }}
          className="h-10 w-28 text-right font-mono tabular-nums"
        />
        <span>s</span>
      </label>
      {!valid && <p className="mt-2 text-body-sm text-warning">至少 {prompt.min} s</p>}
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
          disabled={!valid}
          className="h-10 rounded-md bg-primary px-3 text-body-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-40"
        >
          确定
        </button>
      </div>
    </form>
  );
}
