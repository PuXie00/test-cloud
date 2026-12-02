import type { ReactNode } from "react";
import { GoToSequencesButton } from "../../program-panel/go-to-sequences-button";
import { useProgram } from "../../../hooks/use-program";
import { usePermissions } from "@/app/auth/permissions";

export const ExecutorPaginationBar = ({ children }: { children?: ReactNode }) => {
  const { program, currentChapterId, setCurrentChapter, isProgramEmpty } = useProgram();
  const canRun = usePermissions().can("control.run");
  return (
    <div className="flex min-h-9 shrink-0 items-center gap-2 bg-muted px-2">
      <span className="text-body-sm font-semibold">通道推子</span>
      {isProgramEmpty ? (
        <GoToSequencesButton size="sm" />
      ) : (
        <select value={currentChapterId} onChange={(event) => setCurrentChapter(event.target.value)}
          disabled={!canRun} aria-label="选择章节"
          className="h-7 max-w-48 truncate rounded-sm bg-input-background px-2 text-body-sm text-foreground disabled:opacity-60">
          {program.chapters.map((chapter) => <option key={chapter.id} value={chapter.id}>{chapter.name}</option>)}
        </select>
      )}
      {children}
    </div>
  );
};
