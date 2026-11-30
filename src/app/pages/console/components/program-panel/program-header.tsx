import { Plus } from "lucide-react";
import { useConsoleMode } from "../../hooks/use-console-mode";
import { usePermissions } from "@/app/auth/permissions";
import { ProgramNoteEditor } from "./program-note-editor";

type ProgramHeaderProps = {
  programName: string;
  programNote?: string;
  repairWarning?: string | null;
  onAddChapter: () => void;
  onSaveNote?: (text: string) => boolean;
  showChapterActions?: boolean;
};

export const ProgramHeader = ({
  programName,
  programNote,
  repairWarning,
  onAddChapter,
  onSaveNote,
  showChapterActions = true,
}: ProgramHeaderProps) => {
  const { mode } = useConsoleMode();
  const canEdit = usePermissions().can("program.edit");
  return (
    <div className="border-b border-border bg-muted/30">
      <div className="flex h-9 items-center gap-2 px-3">
        <span className="flex-1 truncate text-label-caps text-foreground">{programName}</span>
        {repairWarning ? (
          <span
            className="shrink-0 text-body-sm text-warning"
            title={repairWarning}
            aria-label={repairWarning}
          >
            待修复
          </span>
        ) : null}
        {mode === "rehearsal" && showChapterActions && canEdit && (
          <button
            type="button"
            aria-label="新建章节"
            onClick={onAddChapter}
            className="inline-flex h-7 items-center gap-1 rounded-sm border border-border px-2 text-body-sm text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <Plus className="h-3 w-3" /> 章节
          </button>
        )}
        {mode === "rehearsal" && canEdit && onSaveNote && (
          <ProgramNoteEditor name={programName} note={programNote} onSave={onSaveNote} />
        )}
      </div>
      {programNote && (
        <p className="max-h-24 overflow-y-auto whitespace-pre-wrap break-words px-3 pb-2 text-body-sm text-muted-foreground">{programNote}</p>
      )}
    </div>
  );
};
