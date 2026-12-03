import { describe, expect, it } from "vitest";
import type { ProjectMotion } from "@/app/project/project-document-types";
import {
  motionProgramToProgram,
  resolveProgramChapterItems,
} from "./resolve-program-motion";

const motion: ProjectMotion = {
  actionSequences: [
    {
      id: 1,
      name: "Seq",
      trajectoryMode: false,
      blocks: [],
      segments: [],
    },
  ],
  programs: [
    {
      id: "p",
      name: "P",
      chapters: [
        {
          id: "ch",
          name: "Ch",
          items: [
            { kind: "sequence", refId: 99, entryId: "missing", channelIndex: 8 },
            { kind: "sequence", refId: 1, entryId: "wait", channelIndex: 4, note: "等待音乐" },
          ],
        },
      ],
    },
  ],
};

describe("resolve-program-motion", () => {
  it("omits unavailable sequences and keeps the placement of resolved entries", () => {
    const resolved = resolveProgramChapterItems(
      motion,
      motion.programs[0]!.chapters[0]!.items,
    );
    expect(resolved).toEqual([
      { kind: "sequence", sequence: motion.actionSequences[0], sourceIndex: 1, entryId: "wait", channelIndex: 4, note: "等待音乐" },
    ]);

    const program = motionProgramToProgram(motion);
    expect(program?.chapters[0]?.items).toHaveLength(1);
    expect(program?.chapters[0]?.items[0]).toMatchObject({
      kind: "sequence",
      note: "等待音乐",
      sequence: { id: 1, name: "Seq", trajectoryMode: false },
    });
  });

  it("copies forced trajectoryMode onto the control-page sequence summary", () => {
    const forcedMotion: ProjectMotion = {
      ...motion,
      actionSequences: [{ ...motion.actionSequences[0]!, trajectoryMode: true }],
    };
    const program = motionProgramToProgram(forcedMotion);
    expect(program?.chapters[0]?.items[0]?.sequence.trajectoryMode).toBe(true);
  });

  it("copies loop onto the control-page sequence summary", () => {
    const loopingMotion: ProjectMotion = {
      ...motion,
      actionSequences: [{ ...motion.actionSequences[0]!, loop: true }],
    };
    const program = motionProgramToProgram(loopingMotion);
    expect(program?.chapters[0]?.items[0]?.sequence.loop).toBe(true);
  });
});
