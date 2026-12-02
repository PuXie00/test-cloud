import type { Program } from "@/app/pages/console/components/program-panel/program-data";
import type { ProgramNode } from "@/app/pages/console/components/action-builder/timeline/timeline-data";
import type {
  ActionSequenceConfig,
  ProgramChapterConfig,
  ProgramConfig,
  ProgramItemRef,
  ProjectMotion,
} from "./project-document-types";
import { normalizeProgramChapter, programEntryPlacement } from "./program-channels";

const programNodeToChapter = (node: ProgramNode): ProgramChapterConfig => ({
  id: node.id,
  name: node.name,
  ...(node.note !== undefined ? { note: node.note } : {}),
  ...(node.channelNotes ? { channelNotes: [...node.channelNotes] } : {}),
  items: (node.children ?? []).flatMap((child, index): ProgramItemRef[] => {
    if (child.type === "sequence") {
      const refId = Number(child.id);
      if (!Number.isInteger(refId)) return [];
      return [
        {
          kind: "sequence",
          refId,
          ...programEntryPlacement(child, node.id, index),
          ...(child.note !== undefined ? { note: child.note } : {}),
          ...(child.runOptions ? { runOptions: child.runOptions } : {}),
        },
      ];
    }
    return [];
  }),
});

const programNodeToConfig = (node: ProgramNode): ProgramConfig => ({
  id: node.id,
  name: node.name,
  ...(node.note !== undefined ? { note: node.note } : {}),
  chapters: (node.children ?? [])
    .filter((child) => child.type === "chapter")
    .map(programNodeToChapter),
});

const programToConfig = (program: Program, existing: ProjectMotion): ProgramConfig => {
  const previous = existing.programs.find((item) => item.id === program.id);
  const sequenceIds = new Set(existing.actionSequences.map((item) => item.id));
  const chapters = program.chapters.map((ch): ProgramChapterConfig => {
    const items = ch.items.map((item, index): ProgramItemRef => ({
      kind: "sequence",
      refId: item.sequence.id,
      ...programEntryPlacement(item, ch.id, index),
      ...(item.note !== undefined ? { note: item.note } : {}),
      ...(item.runOptions ? { runOptions: item.runOptions } : {}),
    }));
    // The control view omits missing sequences. Keep their original references available for repair.
    const previousChapter = previous?.chapters.find((chapter) => chapter.id === ch.id);
    if (previousChapter) {
      normalizeProgramChapter(previousChapter).items.forEach((item, index) => {
        if (!sequenceIds.has(item.refId) && !items.some((entry) => entry.entryId === item.entryId)) {
          items.splice(index, 0, item);
        }
      });
    }
    return {
      id: ch.id,
      name: ch.name,
      note: ch.note,
      ...(ch.channelNotes ? { channelNotes: [...ch.channelNotes] } : {}),
      items,
    };
  });
  return {
    id: program.id,
    name: program.name,
    note: program.note,
    chapters,
  };
};

export const legacyProgramToMotion = (program: Program, existing: ProjectMotion): ProjectMotion => {
  const programs =
    existing.programs.length > 0
      ? existing.programs.map((p, index) => (index === 0 ? programToConfig(program, existing) : p))
      : [programToConfig(program, existing)];

  return {
    actionSequences: structuredClone(existing.actionSequences),
    programs,
  };
};

export const actionBuilderStateToMotion = (
  state: { sequences: ActionSequenceConfig[]; programs: ProgramNode[] },
  existing: ProjectMotion,
): ProjectMotion => ({
  actionSequences: structuredClone(state.sequences),
  programs:
    state.programs.length > 0
      ? state.programs.filter((n) => n.type === "program" || !n.type).map(programNodeToConfig)
      : existing.programs,
});
