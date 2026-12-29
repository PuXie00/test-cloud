import { Repeat2 } from "lucide-react";
import { opsLabel, repeatableOps, usePoseEdit } from "../pose-edit-store";
import { useBatchEdit } from "../use-batch-edit";

/** 换到没改过的一批时：把刚才那几处改动照样再做一遍，写明会改什么 */
export const RepeatButton = ({ blockIds, objectCount }: { blockIds: readonly string[]; objectCount: number }) => {
  const recent = usePoseEdit((state) => state.recent);
  const edited = usePoseEdit((state) => state.edited);
  const { repeat } = useBatchEdit();
  const text = opsLabel(repeatableOps({ recent, edited }, blockIds, objectCount));
  if (!text) return null;
  return (
    <button
      type="button"
      title={`这里也照样改：${text}`}
      onClick={() => repeat(blockIds)}
      className="flex min-h-9 w-full items-center gap-2 rounded-md border border-primary/60 px-3 py-1.5 text-left text-body-sm hover:bg-accent focus-visible:outline-ring any-pointer-coarse:min-h-10"
    >
      <Repeat2 className="size-4 shrink-0 text-primary" aria-hidden />
      <span className="shrink-0">照样改</span>
      <span className="min-w-0 flex-1 truncate text-right font-mono text-mono-sm text-muted-foreground">{text}</span>
    </button>
  );
};
