import type { ReactNode } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { GoToSequencesButton } from "../../program-panel/go-to-sequences-button";
import { useProgram } from "../../../hooks/use-program";
import { usePermissions } from "@/app/auth/permissions";

export const ExecutorPaginationBar = ({ children, scrollControls, transitioning }: {
  children?: ReactNode; scrollControls?: ReactNode; transitioning?: boolean;
}) => {
  const { program, currentChapterId, setCurrentChapter, isProgramEmpty } = useProgram();
  const canRun = usePermissions().can("control.run") && !transitioning;
  const chapters = program.chapters;
  const index = Math.max(0, chapters.findIndex((chapter) => chapter.id === currentChapterId));
  const current = chapters[index];
  const previous = chapters[index - 1];
  const next = chapters[index + 1];
  return (
    <aside aria-label="推子章节控制" className="executor-chapter-rail">
      {isProgramEmpty ? (
        <GoToSequencesButton size="sm" className="h-10 w-full whitespace-normal px-1 leading-tight [&_svg]:hidden" />
      ) : (
        <>
          <select value={current?.id ?? ""} onChange={(event) => setCurrentChapter(event.target.value)}
            disabled={!canRun || !current} aria-label="选择章节" title={current?.name}
            className="h-10 w-full min-w-0 shrink-0 truncate rounded-sm bg-input-background px-1 text-body-sm font-semibold text-foreground disabled:opacity-60">
            {chapters.map((chapter) => <option key={chapter.id} value={chapter.id}>{chapter.name}</option>)}
          </select>
          <div className="executor-chapter-buttons">
            <button type="button" disabled={!canRun || !previous} title={previous ? `上一章 · ${previous.name}` : "已是第一章"}
              onClick={() => previous && setCurrentChapter(previous.id)}>
              <ChevronUp aria-hidden />上章
            </button>
            <button type="button" disabled={!canRun || !next} title={next ? `下一章 · ${next.name}` : "已是最后一章"}
              onClick={() => next && setCurrentChapter(next.id)}>
              <ChevronDown aria-hidden />下章
            </button>
          </div>
        </>
      )}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
      {scrollControls}
    </aside>
  );
};
