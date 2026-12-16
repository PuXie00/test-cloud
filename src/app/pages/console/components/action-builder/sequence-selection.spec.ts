import { describe, expect, it } from "vitest";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import { buildSequenceRefBlock } from "@/app/project/action-sequence/sequence-ref";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import {
  followedObjectIds,
  lookupSequenceSelection,
  pruneSequenceSelection,
  segmentEndpointBlockIds,
  segmentSelection,
  selectedPosesTimeMs,
  selectedSegmentsOf,
  selectionBlockIds,
  selectionFromBlockIds,
  toggleBlockSelection,
  toggleMarkerSelection,
  toggleSegmentSelection,
  type SequenceSelection,
} from "./sequence-selection";

// 物体 1：p0 → p1 → p2 → 静态预设；物体 2：q0 → 静态预设
const sequence: ActionSequenceConfig = {
  id: 1,
  name: "seq",
  trajectoryMode: false,
  blocks: [
    { id: "p0", kind: "pose", objectId: 1, atMs: 0, pose: { v1: 0 } },
    { id: "p1", kind: "pose", objectId: 1, atMs: 1000, pose: { v1: 100 } },
    { id: "p2", kind: "pose", objectId: 1, atMs: 2000, pose: { v1: 200 } },
    {
      id: "flat",
      kind: "static-preset",
      presetId: "static-flat",
      atMs: 3000,
      orderedObjectIds: [1, 2],
      params: { v1: 50 },
    },
    { id: "q0", kind: "pose", objectId: 2, atMs: 0, pose: { v1: 0 } },
  ],
  segments: [],
};
const resolved = resolveActionSequence(sequence);
const segmentFrom = (fromRef: string) => resolved.segments.find((item) => item.fromRef === fromRef)!;
const keys = (blockIds: string[]) => selectedSegmentsOf(resolved, selectionFromBlockIds(blockIds)).map((item) => item.key);

describe("segments follow their end blocks", () => {
  it("maps a segment end to the preset block that produced the key point", () => {
    const toPreset = segmentFrom("p2");
    expect(segmentEndpointBlockIds(resolved, toPreset)).toEqual(["p2", "flat"]);
  });

  it("selects a segment only when both of its end blocks are selected", () => {
    expect(keys(["p0"])).toEqual([]);
    expect(keys(["p0", "p2"])).toEqual([]);
    expect(keys(["p0", "p1", "p2"])).toEqual(["p0->p1", "p1->p2"]);
    expect(keys(["p2", "flat"])).toHaveLength(1);
  });

  it("clicks a segment into its two end blocks", () => {
    expect(segmentSelection(resolved, segmentFrom("p0"))).toEqual({
      kind: "multi-block",
      blockIds: ["p0", "p1"],
      focus: "segments",
    });
  });

  it("looks up the selected blocks together with the segments between them", () => {
    const lookup = lookupSequenceSelection(
      sequence,
      { kind: "multi-block", blockIds: ["p0", "p1", "q0"], focus: "segments" },
      resolved,
    );
    expect(lookup?.kind).toBe("multi-block");
    if (lookup?.kind !== "multi-block") return;
    expect(lookup.blocks.map((block) => block.id)).toEqual(["p0", "p1", "q0"]);
    expect(lookup.segments.map((item) => item.key)).toEqual(["p0->p1"]);
    expect(lookup.focus).toBe("segments");
  });
});

describe("motion between two shared references", () => {
  const pair: ActionSequenceConfig = {
    ...sequence,
    id: 3,
    blocks: [
      buildSequenceRefBlock(sequence, { id: "left", atMs: 0 }),
      buildSequenceRefBlock({ ...sequence, id: 2 }, { id: "right", atMs: 5000 }),
    ],
  };
  const timeline = resolveActionSequence(pair);
  const [first, second] = timeline.segments.filter((segment) => segment.configurable);
  const selected = (selection: SequenceSelection) => selectedSegmentsOf(timeline, selection);

  it("edits only the clicked row, but selecting the reference blocks selects both rows", () => {
    const selection = segmentSelection(timeline, first!);
    expect(selectionBlockIds(selection)).toEqual(["left", "right"]);
    expect(selected(selection)).toEqual([first]);
    expect(followedObjectIds(pair, selection, "replace", [])).toEqual([first!.objectId]);
    expect(lookupSequenceSelection(pair, selection, timeline)).toMatchObject({ segments: [first] });
    const both = selectionFromBlockIds(["left", "right"]);
    expect(selected(both)).toEqual([first, second]);
    expect(selected(toggleSegmentSelection(timeline, both, second!))).toEqual([first]);
  });

  it("toggles rows independently without dropping their shared ends until the last row", () => {
    const onlyFirst = toggleSegmentSelection(timeline, null, first!);
    expect(selected(onlyFirst)).toEqual([first]);
    const both = toggleSegmentSelection(timeline, onlyFirst, second!);
    expect(selected(both)).toEqual([first, second]);
    const onlySecond = toggleSegmentSelection(timeline, both, first!);
    expect(selected(onlySecond)).toEqual([second]);
    expect(toggleSegmentSelection(timeline, onlySecond, second!)).toBeNull();
  });
});

describe("Ctrl/⌘ toggling", () => {
  it("adds or removes a single block", () => {
    expect(toggleBlockSelection({ kind: "block", blockId: "p0" }, "q0")).toEqual({
      kind: "multi-block",
      blockIds: ["p0", "q0"],
    });
    expect(toggleBlockSelection({ kind: "multi-block", blockIds: ["p0", "q0"] }, "p0")).toEqual({
      kind: "block",
      blockId: "q0",
    });
  });

  it("adds both ends of an unselected segment", () => {
    expect(
      toggleSegmentSelection(resolved, { kind: "block", blockId: "q0" }, segmentFrom("p1")),
    ).toEqual({ kind: "multi-block", blockIds: ["q0", "p1", "p2"], focus: "segments" });
  });

  it("keeps the end another selected segment still needs", () => {
    const next = toggleSegmentSelection(
      resolved,
      { kind: "multi-block", blockIds: ["p0", "p1", "p2"] },
      segmentFrom("p0"),
    );
    expect(next).toEqual({ kind: "multi-block", blockIds: ["p1", "p2"], focus: "segments" });
    expect(keys(["p1", "p2"])).toEqual(["p1->p2"]);
  });

  it("drops both ends when the neighbours on each side need them", () => {
    const next = toggleSegmentSelection(
      resolved,
      { kind: "multi-block", blockIds: ["p0", "p1", "p2", "flat"] },
      segmentFrom("p1"),
    );
    expect(next).toEqual({ kind: "multi-block", blockIds: ["p0", "flat"], focus: "segments" });
  });
});

describe("pruning", () => {
  it("keeps the focus while dropping deleted blocks", () => {
    const withoutQ0 = { ...sequence, blocks: sequence.blocks.filter((block) => block.id !== "q0") };
    expect(
      pruneSequenceSelection([withoutQ0], {
        kind: "multi-block",
        blockIds: ["p0", "p1", "q0"],
        focus: "segments",
      }),
    ).toEqual({ kind: "multi-block", blockIds: ["p0", "p1"], focus: "segments" });
  });

  it("returns the same selection when nothing was deleted", () => {
    const selection = { kind: "multi-block" as const, blockIds: ["p0", "p1"] };
    expect(pruneSequenceSelection([sequence], selection)).toBe(selection);
  });
});

describe("marker selection", () => {
  const withMarkers: ActionSequenceConfig = {
    ...sequence,
    markers: [
      { id: "m1", atMs: 500, name: "灯光切换" },
      { id: "m2", atMs: 1500, name: "演员入场" },
    ],
  };

  it("keeps markers apart from blocks", () => {
    expect(selectionBlockIds({ kind: "markers", markerIds: ["m1"] })).toEqual([]);
    expect(toggleMarkerSelection({ kind: "block", blockId: "p0" }, "m1")).toEqual({
      kind: "markers",
      markerIds: ["m1"],
    });
    expect(toggleMarkerSelection({ kind: "markers", markerIds: ["m1", "m2"] }, "m1")).toEqual({
      kind: "markers",
      markerIds: ["m2"],
    });
    expect(toggleMarkerSelection({ kind: "markers", markerIds: ["m1"] }, "m1")).toBeNull();
  });

  it("looks up the selected markers and prunes deleted ones", () => {
    expect(
      lookupSequenceSelection(withMarkers, { kind: "markers", markerIds: ["m2"] }),
    ).toEqual({ kind: "markers", markers: [withMarkers.markers![1]] });
    expect(
      pruneSequenceSelection([sequence], { kind: "markers", markerIds: ["m1"] }),
    ).toBeNull();
    const kept = { kind: "markers" as const, markerIds: ["m1"] };
    expect(pruneSequenceSelection([withMarkers], kept)).toBe(kept);
  });
});

describe("objects following a block click on the tracks", () => {
  const block = (blockId: string) => ({ kind: "block", blockId }) as const;

  it("keeps the selected objects when the block's objects are already among them", () => {
    expect(followedObjectIds(sequence, block("p1"), "replace", [1, 2, 3])).toBeNull();
    expect(followedObjectIds(sequence, block("flat"), "replace", [2, 1])).toBeNull();
  });

  it("replaces them on a plain click, adds on Ctrl or box select", () => {
    expect(followedObjectIds(sequence, block("q0"), "replace", [1, 3])).toEqual([2]);
    expect(followedObjectIds(sequence, block("q0"), "add", [1, 3])).toEqual([1, 3, 2]);
    // 预设块带上它的全部物体
    expect(followedObjectIds(sequence, block("flat"), "replace", [3])).toEqual([1, 2]);
    const box: SequenceSelection = { kind: "multi-block", blockIds: ["p0", "q0"] };
    expect(followedObjectIds(sequence, box, "add", [])).toEqual([1, 2]);
  });

  it("leaves the objects alone when no block is selected any more", () => {
    expect(followedObjectIds(sequence, null, "replace", [1])).toBeNull();
  });
});

describe("selectedPosesTimeMs", () => {
  const seq = {
    blocks: [
      { id: "a", kind: "pose" as const, objectId: 1, atMs: 2000, pose: { v1: 0 } },
      { id: "b", kind: "pose" as const, objectId: 2, atMs: 2000, pose: { v1: 0 } },
      { id: "c", kind: "pose" as const, objectId: 1, atMs: 4000, pose: { v1: 5 } },
      {
        id: "en",
        kind: "instruction" as const,
        presetId: "set-enabled" as const,
        objectId: 1,
        atMs: 2000,
        instr: { enabled: true },
      },
    ],
  };

  it("is the shared time of selected poses", () => {
    expect(selectedPosesTimeMs(seq, { kind: "block", blockId: "c" })).toBe(4000);
    expect(selectedPosesTimeMs(seq, { kind: "multi-block", blockIds: ["a", "b"] })).toBe(2000);
  });

  it("is null for poses at different times, other kinds or nothing selected", () => {
    expect(selectedPosesTimeMs(seq, { kind: "multi-block", blockIds: ["a", "c"] })).toBeNull();
    expect(selectedPosesTimeMs(seq, { kind: "multi-block", blockIds: ["a", "en"] })).toBeNull();
    expect(selectedPosesTimeMs(seq, null)).toBeNull();
    expect(selectedPosesTimeMs(null, { kind: "block", blockId: "a" })).toBeNull();
  });
});
