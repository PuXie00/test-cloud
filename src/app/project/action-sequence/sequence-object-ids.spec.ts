import { describe, expect, it } from "vitest";
import { createDefaultAxisProfiles } from "./motion-profile";
import { sequenceObjectIds, withParticipants } from "./sequence-object-ids";
import type { ActionSequenceConfig } from "./types";

const sequenceOf = (blocks: ActionSequenceConfig["blocks"]): ActionSequenceConfig => ({
  id: 1,
  name: "Seq",
  trajectoryMode: true,
  blocks,
  segments: [],
});

describe("sequenceObjectIds", () => {
  it("collects pose and set-enabled objectIds", () => {
    const ids = sequenceObjectIds(
      sequenceOf([
        { id: "p", kind: "pose", objectId: 1, atMs: 0, pose: { v1: 0, v2: 0, v3: 0 } },
        { id: "e", kind: "instruction",
      presetId: "set-enabled", objectId: 2, atMs: 0, instr: { enabled: true } },
      ]),
    );
    expect([...ids].sort()).toEqual([1, 2]);
  });

  it("collects preset orderedObjectIds and dedupes", () => {
    const ids = sequenceObjectIds(
      sequenceOf([
        { id: "p", kind: "pose", objectId: 1, atMs: 0, pose: { v1: 0, v2: 0, v3: 0 } },
        { id: "s", kind: "static-preset", presetId: "static-flat", orderedObjectIds: [1, 3], params: {}, atMs: 0 },
        {
          id: "d",
          kind: "dynamic-preset",
          presetId: "dynamic-wave",
          orderedObjectIds: [4],
          params: {},
          startMs: 0,
          endMs: 1000,
          profiles: createDefaultAxisProfiles(1000),
        },
      ]),
    );
    expect([...ids].sort()).toEqual([1, 3, 4]);
  });

  it("returns empty set for empty sequence", () => {
    expect(sequenceObjectIds(sequenceOf([])).size).toBe(0);
  });

  it("执行时只留参加的，编排的块不动；全员参加时就是原来那条", () => {
    const pose = (objectId: number) => ({ id: `p${objectId}`, kind: "pose" as const, objectId, atMs: 0, pose: { v1: 0 } });
    const sequence = sequenceOf([pose(1), pose(2), pose(3)]);
    expect(withParticipants(sequence, [3, 2, 1])).toBe(sequence);
    const partial = withParticipants(sequence, [2, 99]);
    expect(partial.absentObjectIds).toEqual([1, 3]);
    expect(partial.blocks).toBe(sequence.blocks);
    expect([...sequenceObjectIds(partial)]).toEqual([2]);
    // 再选一次按全员重新算，不在上次的基础上减
    expect([...sequenceObjectIds(withParticipants(partial, [1, 2]))]).toEqual([1, 2]);
    expect(withParticipants(partial, [1, 2, 3])).toEqual(sequence);
  });
});
