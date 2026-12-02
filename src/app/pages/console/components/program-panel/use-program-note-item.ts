import { isSequenceProgramItemRef, type ProgramItemRef } from "@/app/project/project-document-types";
import { programEntryId } from "@/app/project/program-channels";
import { useProject } from "@/app/project/use-project";
import { resolveProgramChapterItems } from "./resolve-program-motion";

export type ReadProgramNoteItem = (
  index: number,
  version: "rendered" | "current",
  expectedEntryId?: string,
) => ProgramItemRef | undefined;

export const useProgramNoteItem = (
  programId: string,
  chapterId: string,
  view: "authoring" | "control",
): ReadProgramNoteItem => {
  const { currentProject, getCurrentDocument } = useProject();

  return (index, version, expectedEntryId) => {
    const document = version === "current" ? getCurrentDocument() : currentProject?.document;
    if (!document) return;
    const motion = document.motion;
    const items = motion.programs.find((program) => program.id === programId)
      ?.chapters.find((chapter) => chapter.id === chapterId)?.items;
    if (!items) return;
    const sourceIndex = view === "authoring"
      ? items.flatMap((item, i) => isSequenceProgramItemRef(item) ? [i] : [])[index]
      : resolveProgramChapterItems(motion, items)[index]?.sourceIndex;
    if (sourceIndex === undefined) return;
    const item = items[sourceIndex];
    if (!item || (expectedEntryId !== undefined && programEntryId(item, chapterId, sourceIndex) !== expectedEntryId)) return;
    return item;
  };
};
