import type { ReactNode } from "react";
import { GoToSequencesButton } from "../../program-panel/go-to-sequences-button";
import { useProgram } from "../../../hooks/use-program";
import { usePermissions } from "@/app/auth/permissions";

export const ExecutorPaginationBar = ({ children }: { children?: ReactNode }) => {
  const { program, currentChapterId, setCurrentChapter, isProgramEmpty } = useProgram();
  const canRun = usePermissions().can("control.run");
  return (
    <div className="flex h-10 min-w-0 shrink-0 items-center gap-2 bg-muted px-2">
      <span className="hidden shrink-0 text-body-sm font-semibold sm:inline">通道推子</span>
      {isProgramEmpty ? (
        <GoToSequencesButton size="sm" />
      ) : (
        <select value={currentChapterId} onChange={(event) => setCurrentChapter(event.target.value)}
          disabled={!canRun} aria-label="选择章节"
          className="h-10 min-w-0 max-w-[min(12rem,30vw)] truncate rounded-sm bg-input-background px-2 text-body-sm text-foreground disabled:opacity-60">
          {program.chapters.map((chapter) => <option key={chapter.id} value={chapter.id}>{chapter.name}</option>)}
        </select>
      )}
      {children}
      <span aria-hidden="true" className="console-guide-dock ml-auto size-10 shrink-0" />
    </div>
  );
};
