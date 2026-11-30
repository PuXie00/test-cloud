import { cn } from "@/app/components/ui/utils";
import { getProgramRepairIssues } from "@/app/project/project-motion-readiness";
import { useProject } from "@/app/project/use-project";
import { useProgram } from "../../hooks/use-program";
import { useSequencePreview } from "../../hooks/use-sequence-preview";
import { AuthoringProgramPanel } from "./authoring-program-panel";
import type { ChapterItem } from "./program-data";
import { ProgramHeader } from "./program-header";
import { ChapterSection } from "./chapter-section";
import { ProgramEmptyGuide } from "./program-empty-guide";

export type ProgramPanelVariant = "authoring" | "control";

type ProgramPanelProps = {
  variant: ProgramPanelVariant;
  className?: string;
};

const ControlProgramPanel = ({ className }: { className?: string }) => {
  const {
    program,
    setProgramItemNote,
    currentChapterId,
    currentPageIndex,
    setCurrentChapter,
    renameChapter,
    nextPage,
    prevPage,
    addChapter,
    isProgramEmpty,
  } = useProgram();
  const { currentProject } = useProject();
  const { sequenceId: previewSequenceId, togglePreview, startPreview, stopPreview } =
    useSequencePreview();
  const document = currentProject?.document;
  const programRepairIssues = document ? getProgramRepairIssues(document, program.id) : [];
  const programRepairWarning =
    programRepairIssues.length > 0
      ? programRepairIssues.map((issue) => issue.message).join("；")
      : null;

  const handleItemDragStart =
    (chapterId: string, item: ChapterItem, index: number) =>
    (event: React.DragEvent) => {
      event.dataTransfer.setData(
        "application/x-console-item",
        JSON.stringify({ chapterId, index, kind: item.kind }),
      );
      event.dataTransfer.effectAllowed = "move";
    };

  /** 只能在已加载的章节里切页，ChapterSection 不会为没加载的章节调用它 */
  const handleSelectPage = (pageIndex: number) => {
    if (pageIndex > currentPageIndex) {
      for (let i = currentPageIndex; i < pageIndex; i += 1) nextPage();
    } else if (pageIndex < currentPageIndex) {
      for (let i = currentPageIndex; i > pageIndex; i -= 1) prevPage();
    }
  };

  return (
    <div
      key={JSON.stringify([currentProject?.id, program.id])}
      data-guide="console-control-program-panel"
      className={cn("flex min-h-0 flex-1 flex-col overflow-hidden", className)}
    >
      <ProgramHeader
        programName={program.name}
        programNote={program.note}
        repairWarning={programRepairWarning}
        onAddChapter={addChapter}
        showChapterActions={!isProgramEmpty}
      />
      <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto p-2">
        {isProgramEmpty ? (
          <ProgramEmptyGuide />
        ) : (
          program.chapters.map((chapter) => (
            <ChapterSection
              key={chapter.id}
              programId={program.id}
              chapter={chapter}
              isCurrent={chapter.id === currentChapterId}
              currentPageIndex={currentPageIndex}
              onLoadChapter={() => setCurrentChapter(chapter.id)}
              onRename={(name) => renameChapter(chapter.id, name)}
              onSaveItemNote={(index, sequenceId, text) =>
                setProgramItemNote(program.id, chapter.id, index, sequenceId, text)
              }
              onSelectPage={handleSelectPage}
              onItemDragStart={handleItemDragStart}
              onClickItem={(item) => togglePreview(item.sequence.id)}
              onPreviewHoldStart={(item) =>
                startPreview(item.sequence.id, { autoplay: true, holdMode: true })
              }
              onPreviewHoldEnd={stopPreview}
              activeSequenceId={previewSequenceId}
            />
          ))
        )}
      </div>
    </div>
  );
};

export const ProgramPanel = ({ variant, className }: ProgramPanelProps) =>
  variant === "authoring" ? (
    <AuthoringProgramPanel className={className} />
  ) : (
    <ControlProgramPanel className={className} />
  );
