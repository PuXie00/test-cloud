import { describe, expect, it } from "vitest";
import { motionProgramToProgram } from "@/app/pages/console/components/program-panel/resolve-program-motion";
import { motionToProgramNodes } from "./motion-adapters";
import { actionBuilderStateToMotion, programToMotion } from "./motion-persist";
import { createProgramEntryId } from "./program-channels";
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

describe("chapter channel persistence", () => {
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
