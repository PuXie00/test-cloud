import { describe, expect, it } from "vitest";
import { motionProgramToProgram } from "@/app/pages/console/components/program-panel/resolve-program-motion";
import { reconcileProgramTransitions, stripSequenceFromProgramTree } from "@/app/pages/console/components/action-builder/timeline/timeline-data";
import { motionToProgramNodes } from "./motion-adapters";
import { actionBuilderStateToMotion, programToMotion } from "./motion-persist";
import { createProgramEntryId, type ChannelTransitionConfig } from "./program-channels";
import { assertProjectDocumentStructure } from "./project-document-assert";
import { createEmptyDocument } from "./project-document-empty";
import { isSequenceProgramItemRef, type ProgramChapterConfig } from "./project-document-types";
import { validateProjectDocument } from "./project-document-validate";
import { hydrateDocument, toDocumentLike } from "./project-ipc";

const makeDocument = () => {
  const document = createEmptyDocument({ id: "show", name: "Show", author: "tester" });
  document.motion.actionSequences = [{ id: 8, name: "Return", trajectoryMode: false, blocks: [], segments: [] }];
  document.motion.programs = [{
    id: "p",
    name: "Show",
    chapters: [{
      id: "first",
      name: "First",
      channelNotes: ["左侧升降", "右侧升降"],
      items: Array.from({ length: 14 }, (_, index) => ({
        kind: "sequence", refId: 8, entryId: "entry-" + index, channelIndex: index % 12, note: `入场 ${index + 1}`, runOptions: { reverse: true },
      })),
    }],
  }];
  return document;
};

const transition = (channelIndex: number): ChannelTransitionConfig => ({
  channelIndex, fromEntryId: `entry-${channelIndex}`, toEntryId: `entry-${channelIndex + 12}`,
  durationMs: 1200,
  profilesByObject: {
    7: { v1: { kind: "trapezoid", params: { accelMs: 200, decelMs: 300 } }, v2: { kind: "idle" }, v3: { kind: "idle" } },
  },
});

describe("chapter channel persistence", () => {
  it("round-trips authored transitions between repeated references through both views", () => {
    const document = makeDocument();
    const transitions = [transition(0), transition(1)];
    document.motion.programs[0].chapters[0].channelTransitions = transitions;
    const { motion } = hydrateDocument(toDocumentLike(document));
    const nodes = motionToProgramNodes(motion);
    const authored = actionBuilderStateToMotion({ programs: nodes, sequences: motion.actionSequences }, motion);
    expect(authored.programs[0].chapters[0].channelTransitions).toEqual(transitions);
    const program = motionProgramToProgram(authored)!;
    program.chapters[0].items[0].runOptions = { reverse: false };
    expect(programToMotion(program, authored).programs[0].chapters[0].channelTransitions).toEqual(transitions);
    expect(program.chapters[0].channelTransitions?.[0]).not.toBe(authored.programs[0].chapters[0].channelTransitions?.[0]);
  });

  it("keeps only still-adjacent pairs after an insertion, channel change or deletion", () => {
    const { motion } = makeDocument();
    motion.programs[0].chapters[0].channelTransitions = [transition(0), transition(1)];
    const nodes = motionToProgramNodes(motion);
    const children = nodes[0].children![0].children!;
    children.splice(1, 0, { ...children[0], entryId: "copy", type: "sequence", channelIndex: 0 });
    const cleaned = reconcileProgramTransitions(nodes);
    expect(cleaned[0].children![0].channelTransitions).toEqual([transition(1)]);
    const authored = actionBuilderStateToMotion({ programs: nodes, sequences: motion.actionSequences }, motion);
    expect(authored.programs[0].chapters[0].channelTransitions).toEqual([transition(1)]);
    expect(stripSequenceFromProgramTree(cleaned, 8)[0].children![0]).not.toHaveProperty("channelTransitions");

    const program = motionProgramToProgram(motion)!;
    program.chapters[0].items[13].channelIndex = 0;
    expect(programToMotion(program, motion).programs[0].chapters[0].channelTransitions).toEqual([transition(0)]);
    program.chapters[0].items.reverse();
    expect(programToMotion(program, motion).programs[0].chapters[0]).not.toHaveProperty("channelTransitions");
  });

  it.each([
    [transition(0), transition(0)],
    [{ ...transition(0), channelIndex: 1 }],
    [{ ...transition(0), fromEntryId: "entry-12", toEntryId: "entry-0" }],
    [{ ...transition(0), durationMs: -100 }],
    [{ ...transition(0), profilesByObject: { 7: {} } }],
  ].map((transitions) => ({ transitions })))("rejects invalid channel transitions %#", ({ transitions }) => {
    const document = makeDocument();
    document.motion.programs[0].chapters[0].channelTransitions = transitions as ChannelTransitionConfig[];
    expect(() => hydrateDocument(toDocumentLike(document))).toThrow(/channelTransitions/);
    expect(validateProjectDocument(document).ok).toBe(false);
  });

  it("preserves explicit channels and occurrence IDs through loading and saving", () => {
    const raw = toDocumentLike(makeDocument());
    const first = hydrateDocument(raw);
    expect(first).toEqual(raw);
    expect(hydrateDocument(toDocumentLike(first))).toEqual(first);
    const rows = first.motion.programs[0].chapters[0].items;
    expect(rows.every(isSequenceProgramItemRef)).toBe(true);
    expect(rows.map((item) => item.channelIndex)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 0, 1]);
    expect(new Set(rows.map((item) => item.entryId)).size).toBe(14);
    expect(createProgramEntryId()).not.toBe(createProgramEntryId());
  });

  it("retains placement, notes and run options when either projection reorders or removes duplicate references", () => {
    const { motion } = makeDocument();
    const chapter = motion.programs[0].chapters[0];
    chapter.items[13].entryId = "explicit-id";
    chapter.items[13].channelIndex = 6;
    const expected = [
      { ...chapter.items[13], entryId: "explicit-id", channelIndex: 6 },
      { ...chapter.items[12], entryId: "entry-12", channelIndex: 0 },
    ];

    const tree = motionToProgramNodes(motion);
    const chapterNode = tree[0].children![0];
    chapterNode.children = [chapterNode.children![13], chapterNode.children![12]];
    const authored = actionBuilderStateToMotion({ programs: tree, sequences: motion.actionSequences }, motion);
    expect(authored.programs[0].chapters[0]).toEqual({ ...chapter, items: expected });

    const control = motionProgramToProgram(motion)!;
    const controlChapter = control.chapters[0];
    controlChapter.items = [controlChapter.items[13], controlChapter.items[12]];
    const saved = programToMotion(control, motion);
    expect(saved.programs[0].chapters[0]).toEqual({ ...chapter, items: expected });
  });

  it("retains unresolved references when the control projection writes back a chapter", () => {
    const { motion } = makeDocument();
    const chapter = motion.programs[0].chapters[0];
    chapter.items[0].refId = 999;
    const control = motionProgramToProgram(motion)!;
    expect(control.chapters[0].items).toHaveLength(13);
    expect(control.chapters[0].items[0].channelIndex).toBe(1);
    const items = programToMotion(control, motion).programs[0].chapters[0].items;
    expect(items).toHaveLength(14);
    expect(items[0]).toMatchObject({ refId: 999, channelIndex: 0, note: "入场 1" });
  });

  it.each([
    { kind: "sequence", refId: 8 },
    { kind: "sequence", refId: 8, entryId: "row" },
    { kind: "sequence", refId: 8, channelIndex: 0 },
    { kind: "sequence", refId: 8, channelIndex: 12, entryId: "row" },
  ])("does not identify incomplete placements as sequence entries", (item) => {
    expect(isSequenceProgramItemRef(item)).toBe(false);
  });

  it.each([
    (chapter: ProgramChapterConfig) => { Reflect.deleteProperty(chapter.items[0], "channelIndex"); },
    (chapter: ProgramChapterConfig) => { Reflect.deleteProperty(chapter.items[0], "entryId"); },
    (chapter: ProgramChapterConfig) => { chapter.items[0].channelIndex = 12; },
    (chapter: ProgramChapterConfig) => { chapter.items[0].channelIndex = -1; },
    (chapter: ProgramChapterConfig) => { chapter.items[0].channelIndex = 0.5; },
    (chapter: ProgramChapterConfig) => { chapter.items[0].entryId = " "; },
    (chapter: ProgramChapterConfig) => { chapter.items[0].entryId = chapter.items[1].entryId; },
    (chapter: ProgramChapterConfig) => { chapter.channelNotes = Array(13).fill(""); },
  ])("rejects malformed channel metadata during import and document update", (edit) => {
    const document = makeDocument();
    edit(document.motion.programs[0].chapters[0]);
    expect(() => hydrateDocument(toDocumentLike(document))).toThrow();
    expect(() => assertProjectDocumentStructure(document)).toThrow();
    expect(validateProjectDocument(document).ok).toBe(false);
  });
});
