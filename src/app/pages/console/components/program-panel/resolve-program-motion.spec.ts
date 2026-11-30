import { describe, expect, it } from "vitest";
import type { ProgramItemRef, ProjectMotion } from "@/app/project/project-document-types";
import {
  motionProgramToLegacyProgram,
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
            { kind: "sequence", refId: 99 },
            { kind: "sequence", refId: 1, note: "等待音乐" },
          ] as unknown as ProgramItemRef[],
        },
      ],
    },
  ],
};

describe("resolve-program-motion", () => {
  it("drops Cue refs and missing sequences on hydrate", () => {
    const resolved = resolveProgramChapterItems(
      motion,
      motion.programs[0]!.chapters[0]!.items,
    );
    expect(resolved).toEqual([
      { kind: "sequence", sequence: motion.actionSequences[0], sourceIndex: 1, note: "等待音乐" },
    ]);

    const program = motionProgramToLegacyProgram(motion);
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
    const program = motionProgramToLegacyProgram(forcedMotion);
    expect(program?.chapters[0]?.items[0]?.sequence.trajectoryMode).toBe(true);
  });

  it("copies loop onto the control-page sequence summary", () => {
    const loopingMotion: ProjectMotion = {
      ...motion,
      actionSequences: [{ ...motion.actionSequences[0]!, loop: true }],
    };
    const program = motionProgramToLegacyProgram(loopingMotion);
    expect(program?.chapters[0]?.items[0]?.sequence.loop).toBe(true);
  });
});
