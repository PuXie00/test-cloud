import type { Program } from "@/app/pages/console/components/program-panel/program-data";
import type { ProgramNode } from "@/app/pages/console/components/action-builder/timeline/timeline-data";
import { reconcileChannelTransitions } from "./program-channels";
import type {
  ActionSequenceConfig,
  ProgramChapterConfig,
  ProgramConfig,
  ProgramItemRef,
  ProjectMotion,
} from "./project-document-types";

const programNodeToChapter = (node: ProgramNode): ProgramChapterConfig => {
  const items = (node.children ?? []).flatMap((child): ProgramItemRef[] => {
    if (child.type === "sequence") {
      const refId = Number(child.id);
      if (!Number.isInteger(refId)) return [];
      return [
        {
          kind: "sequence",
          refId,
          entryId: child.entryId,
          channelIndex: child.channelIndex,
          ...(child.note !== undefined ? { note: child.note } : {}),
          ...(child.runOptions ? { runOptions: child.runOptions } : {}),
        },
      ];
    }
    return [];
  });
  return reconcileChannelTransitions({
    id: node.id,
    name: node.name,
    ...(node.note !== undefined ? { note: node.note } : {}),
    ...(node.channelNotes ? { channelNotes: [...node.channelNotes] } : {}),
    ...(node.channelTransitions ? { channelTransitions: structuredClone(node.channelTransitions) } : {}),
    items,
  }, items);
};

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
    const items = ch.items.map((item): ProgramItemRef => ({
      kind: "sequence",
      refId: item.sequence.id,
      entryId: item.entryId,
      channelIndex: item.channelIndex,
      ...(item.note !== undefined ? { note: item.note } : {}),
      ...(item.runOptions ? { runOptions: item.runOptions } : {}),
    }));
    // The control view omits missing sequences. Keep their original references available for repair.
    const previousChapter = previous?.chapters.find((chapter) => chapter.id === ch.id);
    if (previousChapter) {
      previousChapter.items.forEach((item, index) => {
        if (!sequenceIds.has(item.refId) && !items.some((entry) => entry.entryId === item.entryId)) {
          items.splice(index, 0, item);
        }
      });
    }
    return reconcileChannelTransitions({
      id: ch.id,
      name: ch.name,
      note: ch.note,
      ...(ch.channelNotes ? { channelNotes: [...ch.channelNotes] } : {}),
      ...(ch.channelTransitions ? { channelTransitions: structuredClone(ch.channelTransitions) } : {}),
      items,
    }, items);
  });
  return {
    id: program.id,
    name: program.name,
    note: program.note,
    chapters,
  };
};

export const programToMotion = (program: Program, existing: ProjectMotion): ProjectMotion => {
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
      ? state.programs.filter((n) => n.type === "program").map(programNodeToConfig)
      : existing.programs,
});
