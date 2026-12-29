import { describe, expect, it } from "vitest";
import type { ActionSequenceConfig, TimelineBlock } from "@/app/project/action-sequence/types";
import {
  nearestPoseBlock,
  POSE_HANDLE_CONFLICT_HINT,
  POSE_HANDLE_PRESET_COMMIT_HINT,
  POSE_HANDLE_PRESET_HINT,
  POSE_HANDLE_REF_COMMIT_HINT,
  POSE_HANDLE_REF_HINT,
  poseBlocksAtCursor,
  poseHandleBlockReason,
  poseTargetsInView,
  poseHandleCommitBlockReason,
  poseHandleStartValues,
  resolvePoseHandleEditTargets,
  selectedPosesInView,
} from "./pose-handle-targets";

const pose = (id: string, objectId: number, atMs: number, values: Record<string, number> = { v1: 100 }): TimelineBlock => ({
  id,
  kind: "pose",
  objectId,
  atMs,
  pose: values,
});

const sequenceOf = (blocks: TimelineBlock[]): Pick<ActionSequenceConfig, "blocks"> => ({ blocks });

const presetAndReferenceBlocks: TimelineBlock[] = [
  { id: "s", kind: "static-preset", presetId: "x", orderedObjectIds: [1], params: {}, atMs: 1000 },
  {
    id: "d",
    kind: "dynamic-preset",
    presetId: "y",
    orderedObjectIds: [2],
    params: {},
    startMs: 1000,
    endMs: 3000,
    profiles: {} as never,
  },
  {
    id: "r",
    kind: "sequence-ref",
    sequenceId: 7,
    atMs: 5000,
    durationMs: 2000,
    orderedObjectIds: [1],
    content: { name: "x", trajectoryMode: "smooth" as never, blocks: [], segments: [] },
  },
];

const info = (objectId: number) =>
  objectId === 9
    ? { controlType: "staticProp" as const, enabledAxes: [] }
    : objectId === 3
      ? { controlType: "multiPointSwing" as const, enabledAxes: ["v1" as const, "v2" as const, "v3" as const] }
      : { controlType: "singlePointMove" as const, enabledAxes: ["v1" as const] };

describe("poseBlocksAtCursor", () => {
  it("picks the poses on the cursor's time step", () => {
    const sequence = sequenceOf([pose("a", 1, 1000), pose("b", 2, 1000), pose("c", 1, 2000)]);
    expect(poseBlocksAtCursor(sequence, [1, 2], 1030).map((block) => block.id)).toEqual(["a", "b"]);
    expect(poseBlocksAtCursor(sequence, [1], 1500)).toEqual([]);
  });
});

describe("nearestPoseBlock", () => {
  it("prefers the earlier pose on a tie", () => {
    const sequence = sequenceOf([pose("a", 1, 1000), pose("b", 1, 3000), pose("c", 2, 2000)]);
    expect(nearestPoseBlock(sequence, 1, 2000)?.id).toBe("a");
    expect(nearestPoseBlock(sequence, 1, 2600)?.id).toBe("b");
    expect(nearestPoseBlock(sequence, 5, 2000)).toBeUndefined();
  });
});

describe("选着的是不是眼前这一下", () => {
  const staggered = sequenceOf([pose("a", 1, 1000), pose("b", 2, 1600), pose("c", 1, 4000)]);
  const both = { kind: "multi-block" as const, blockIds: ["a", "b"] };

  it("错峰的一批，游标在它们到达的这段时间里就是；挪开了、同一台选了两个就不是", () => {
    expect(selectedPosesInView(staggered, both, 1600).map((block) => block.id)).toEqual(["a", "b"]);
    expect(selectedPosesInView(staggered, both, 1000)).toHaveLength(2);
    expect(selectedPosesInView(staggered, both, 3000)).toEqual([]);
    expect(selectedPosesInView(staggered, { kind: "multi-block", blockIds: ["a", "c"] }, 2000)).toEqual([]);
    expect(selectedPosesInView(staggered, null, 1000)).toEqual([]);
  });

  it("手柄写回各自那一个，不在游标处另加", () => {
    const targets = resolvePoseHandleEditTargets({
      sequence: staggered, selection: both, selectedObjectIds: [1, 2], cursorMs: 1600, liveMode: false, objectInfo: info,
    });
    expect(targets.map(({ objectId, blockId, atMs }) => [objectId, blockId, atMs])).toEqual([[1, "a", 1000], [2, "b", 1600]]);
    // 游标挪开了，选着的就不算；一台有位姿、一台没有时各算各的
    expect([...poseTargetsInView(staggered, both, [1, 2], 4000)]).toEqual([
      [1, { blockId: "c", atMs: 4000 }], [2, { blockId: null, atMs: 4000 }],
    ]);
  });
});

describe("poseHandleBlockReason", () => {
  const sequence = sequenceOf(presetAndReferenceBlocks);

  it("blocks while a preset or a referenced sequence drives the object", () => {
    expect(poseHandleBlockReason(sequence, 1, 1000)).toBe(POSE_HANDLE_PRESET_HINT);
    expect(poseHandleBlockReason(sequence, 1, 1100)).toBeNull();
    expect(poseHandleBlockReason(sequence, 2, 3000)).toBe(POSE_HANDLE_PRESET_HINT);
    expect(poseHandleBlockReason(sequence, 2, 3100)).toBeNull();
    expect(poseHandleBlockReason(sequence, 1, 6000)).toBe(POSE_HANDLE_REF_HINT);
    expect(poseHandleBlockReason(sequence, 3, 6000)).toBeNull();
  });

  it("explains why an object cannot save its trial pose, including both interval endpoints", () => {
    expect(poseHandleCommitBlockReason(sequence, 1, 1000)).toBe(POSE_HANDLE_PRESET_COMMIT_HINT);
    expect(poseHandleCommitBlockReason(sequence, 2, 1000)).toBe(POSE_HANDLE_PRESET_COMMIT_HINT);
    expect(poseHandleCommitBlockReason(sequence, 2, 3000)).toBe(POSE_HANDLE_PRESET_COMMIT_HINT);
    expect(poseHandleCommitBlockReason(sequence, 1, 5000)).toBe(POSE_HANDLE_REF_COMMIT_HINT);
    expect(poseHandleCommitBlockReason(sequence, 1, 7000)).toBe(POSE_HANDLE_REF_COMMIT_HINT);
    expect(poseHandleCommitBlockReason(sequence, 2, 3100)).toBeNull();
    expect(poseHandleCommitBlockReason(sequence, 3, 6000)).toBeNull();
  });
});

describe("resolvePoseHandleEditTargets", () => {
  const base = {
    selection: null,
    selectedObjectIds: [] as number[],
    cursorMs: 1000,
    liveMode: false,
    objectInfo: info,
  };

  it("points trial handles to the cursor and identifies the normal pose to update if present", () => {
    const sequence = sequenceOf([pose("a", 1, 1000)]);
    expect(resolvePoseHandleEditTargets({ ...base, sequence, selectedObjectIds: [1, 2, 9] })).toEqual([
      { objectId: 1, blockId: "a", atMs: 1000, kinds: ["lift"], blockedReason: null },
      { objectId: 2, blockId: null, atMs: 1000, kinds: ["lift"], blockedReason: null },
    ]);
  });

  it("uses the cursor instead of the selected pose's time in ordinary editing", () => {
    const sequence = sequenceOf([pose("a", 1, 1000), pose("b", 1, 2000)]);
    const selection = { kind: "block" as const, blockId: "b" };
    expect(resolvePoseHandleEditTargets({ ...base, sequence, selection })[0]).toMatchObject({
      blockId: "a",
      atMs: 1000,
      blockedReason: null,
    });
    expect(resolvePoseHandleEditTargets({ ...base, sequence, selection, liveMode: true })[0]).toMatchObject({
      blockId: "b",
      atMs: 2000,
      blockedReason: null,
    });
  });

  it("allows a trial for an object with multiple selected poses and still blocks that selection in live mode", () => {
    const sequence = sequenceOf([pose("a", 1, 1000), pose("b", 1, 2000)]);
    const selection = { kind: "multi-block" as const, blockIds: ["a", "b"] };
    expect(resolvePoseHandleEditTargets({ ...base, sequence, selection })).toEqual([
      { objectId: 1, blockId: "a", atMs: 1000, kinds: ["lift"], blockedReason: null },
    ]);
    expect(resolvePoseHandleEditTargets({ ...base, sequence, selection, liveMode: true })[0]?.blockedReason).toBe(
      POSE_HANDLE_CONFLICT_HINT,
    );
  });

  it("shows trial handles for frames controlled by presets or a referenced sequence", () => {
    const sequence = sequenceOf(presetAndReferenceBlocks);
    for (const [objectId, cursorMs] of [[1, 1000], [2, 3000], [1, 7000]] as const) {
      expect(resolvePoseHandleEditTargets({ ...base, sequence, selectedObjectIds: [objectId], cursorMs }))
        .toEqual([{ objectId, blockId: null, atMs: cursorMs, kinds: ["lift"], blockedReason: null }]);
    }
  });

  it("gives a multi-point swing its lift, swing X and heading handles", () => {
    const sequence = sequenceOf([]);
    expect(resolvePoseHandleEditTargets({ ...base, sequence, selectedObjectIds: [3] })[0]?.kinds).toEqual([
      "lift",
      "tiltX",
      "heading",
    ]);
  });
});

describe("poseHandleStartValues", () => {
  const block = { id: "a", kind: "pose" as const, objectId: 1, atMs: 1000, pose: { v1: 500 } };

  it("starts from the visible cursor frame in ordinary editing", () => {
    expect(
      poseHandleStartValues({
        block,
        liveMode: false,
        shadow: undefined,
        shown: { v1: 480, v2: 3, v3: 40 },
        evaluated: { v1: 481, v2: 3, v3: 99 },
        live: null,
      }),
    ).toEqual({ values: { v1: 480, v2: 3, v3: 40 }, onShadow: false });
  });

  it("sits on the GO shadow when live", () => {
    expect(
      poseHandleStartValues({
        block,
        liveMode: true,
        shadow: { v1: 500, v2: 7 },
        shown: { v1: 0, v2: 0, v3: 0 },
        evaluated: { v1: 500, v2: 1, v3: 2 },
        live: { v1: 0, v2: 7, v3: 9 },
      }),
    ).toEqual({ values: { v1: 500, v2: 7, v3: 2 }, onShadow: true });
  });
});
