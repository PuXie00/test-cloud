// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import type { VirtualAxisValues } from "@/app/project/project-document-types";
import { buildPreviewTimeline } from "../hooks/sequence-preview-timeline";
import { Viz3DActionPreviewSync } from "./Viz3DActionPreviewSync";

const { state, applyVirtualAxisPose } = vi.hoisted(() => ({
  state: {
    cursorMs: 0,
    liveMode: false,
    programPreview: false,
    posePreview: null as { atMs: number; values: ReadonlyMap<number, VirtualAxisValues> } | null,
  },
  applyVirtualAxisPose: vi.fn(),
}));

const sequence: ActionSequenceConfig = {
  id: 1,
  name: "试调",
  trajectoryMode: false,
  blocks: [
    { id: "begin", kind: "pose", objectId: 7, atMs: 0, pose: { v1: 100, v2: 5, v3: 0 } },
    { id: "end", kind: "pose", objectId: 7, atMs: 1000, pose: { v1: 300, v2: 10, v3: 0 } },
  ],
  segments: [],
};

const engine = { applyVirtualAxisPose };
const resolvedProgram = resolveActionSequence(sequence);
const programTimeline = buildPreviewTimeline(resolvedProgram.totalMs, null, false);
const snapshots = [
  { descriptor: { id: 7 }, positions: { h: 80, p: 2, y: 0 } },
  { descriptor: { id: 8 }, positions: { h: 420, p: 7, y: 0 } },
];
const objects = [
  { id: 7, controlType: "dualTiltFourPointSwing", axes: [{ key: "a" }] },
  { id: 8, controlType: "dualTiltFourPointSwing", axes: [{ key: "a" }] },
];

vi.mock("./Viz3DProvider", () => ({ useViz3DContext: () => engine }));
vi.mock("../hooks/use-console-nav", () => ({ useConsoleNav: () => ({ activeNav: "sequences" }) }));
vi.mock("../hooks/use-sequence-preview", () => ({
  useSequencePreview: () => state.programPreview
    ? { sequenceId: sequence.id, resolved: resolvedProgram, timeline: programTimeline }
    : { sequenceId: null },
}));
vi.mock("../hooks/use-controlled-objects", () => ({ useControlledObjects: () => ({ snapshots, motorSnapshots: [] }) }));
vi.mock("../hooks/use-project-store", () => ({ useProjectStore: () => ({ objects }) }));
vi.mock("../components/action-builder/use-action-builder", () => ({
  useActionBuilder: () => ({
    ...state,
    sequence,
    dockMode: "sequence",
    collisionPreview: null,
    collisionObjectIds: [],
  }),
}));

beforeEach(() => {
  state.cursorMs = 0;
  state.liveMode = false;
  state.programPreview = false;
  state.posePreview = null;
  applyVirtualAxisPose.mockClear();
});
afterEach(cleanup);

it("shows the changed axes, then shows the original sequence at the new playhead", () => {
  const view = render(<Viz3DActionPreviewSync />);
  expect(applyVirtualAxisPose).toHaveBeenLastCalledWith("7", { v1: 100, v2: 5, v3: 0 });

  state.posePreview = { atMs: 0, values: new Map([[7, { v1: 135 }]]) };
  view.rerender(<Viz3DActionPreviewSync />);
  expect(applyVirtualAxisPose).toHaveBeenLastCalledWith("7", { v1: 135, v2: 5, v3: 0 });

  state.posePreview = null;
  state.cursorMs = 1000;
  view.rerender(<Viz3DActionPreviewSync />);
  expect(applyVirtualAxisPose).toHaveBeenLastCalledWith("7", { v1: 300, v2: 10, v3: 0 });
});

it("restores a model outside the sequence after its trial ends", () => {
  const view = render(<Viz3DActionPreviewSync />);
  expect(applyVirtualAxisPose).not.toHaveBeenCalledWith("8", expect.anything());

  state.posePreview = { atMs: 0, values: new Map([[8, { v1: 480 }]]) };
  view.rerender(<Viz3DActionPreviewSync />);
  expect(applyVirtualAxisPose).toHaveBeenLastCalledWith("8", { v1: 480, v2: 7, v3: 0 });

  applyVirtualAxisPose.mockClear();
  state.posePreview = null;
  view.rerender(<Viz3DActionPreviewSync />);
  expect(applyVirtualAxisPose).toHaveBeenCalledWith("8", { v1: 420, v2: 7, v3: 0 });
  expect(applyVirtualAxisPose).not.toHaveBeenCalledWith("8", { v1: 480, v2: 7, v3: 0 });
});

it("keeps the live view on the live pose", () => {
  state.liveMode = true;
  state.posePreview = { atMs: 0, values: new Map([[7, { v1: 135 }]]) };
  render(<Viz3DActionPreviewSync />);
  expect(applyVirtualAxisPose).toHaveBeenCalledWith("7", { v1: 80, v2: 2, v3: 0 });
  expect(applyVirtualAxisPose).not.toHaveBeenCalledWith("7", { v1: 135, v2: 5, v3: 0 });
});

it("restores a trial model outside the program without overwriting program participants", () => {
  state.posePreview = { atMs: 0, values: new Map([[7, { v1: 135 }], [8, { v1: 480 }]]) };
  const view = render(<Viz3DActionPreviewSync />);
  expect(applyVirtualAxisPose).toHaveBeenCalledWith("8", { v1: 480, v2: 7, v3: 0 });

  applyVirtualAxisPose.mockClear();
  state.programPreview = true;
  state.posePreview = null;
  view.rerender(<Viz3DActionPreviewSync />);
  expect(applyVirtualAxisPose.mock.calls).toEqual([["8", { v1: 420, v2: 7, v3: 0 }]]);
});
