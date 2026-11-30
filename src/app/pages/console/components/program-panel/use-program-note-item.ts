import { isSequenceProgramItemRef, type ProgramItemRef } from "@/app/project/project-document-types";
import { useProject } from "@/app/project/use-project";
import { resolveProgramChapterItems } from "./resolve-program-motion";

export type ReadProgramNoteItem = (
  index: number,
  version: "rendered" | "current",
) => ProgramItemRef | undefined;

export const useProgramNoteItem = (
  programId: string,
  chapterId: string,
  view: "authoring" | "control",
): ReadProgramNoteItem => {
  const { currentProject, getCurrentDocument } = useProject();

  return (index, version) => {
    const document = version === "current" ? getCurrentDocument() : currentProject?.document;
    if (!document) return;
    const motion = document.motion;
    const items = motion.programs.find((program) => program.id === programId)
      ?.chapters.find((chapter) => chapter.id === chapterId)?.items;
    if (!items) return;
    if (view === "authoring") return items.filter(isSequenceProgramItemRef)[index];
    const row = resolveProgramChapterItems(motion, items)[index];
    return row && items[row.sourceIndex];
  };
};
