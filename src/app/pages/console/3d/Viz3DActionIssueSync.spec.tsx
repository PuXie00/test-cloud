// @vitest-environment jsdom

import { render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { Viz3DActionIssueSync } from "./Viz3DActionIssueSync";

const state = vi.hoisted(() => ({
  engine: {
    resolveObjectId: (id: string) => id === "1" ? "model-1" : null,
    setActionIssueOutlines: vi.fn(),
  },
  sequence: {},
  cursorMs: 1500,
  programPreviewId: null as string | null,
  collisionObjectIds: [2, 3],
  shown: new Map([[2, { v1: 650, v2: 4, v3: 0 }]]),
}));

vi.mock("./Viz3DProvider", () => ({ useViz3DContext: () => state.engine }));
vi.mock("../hooks/use-console-nav", () => ({ useConsoleNav: () => ({ activeNav: "sequences" }) }));
vi.mock("../hooks/use-sequence-preview", () => ({
  useSequencePreview: () => ({ sequenceId: state.programPreviewId }),
}));
vi.mock("./use-action-preview-poses", () => ({ useActionPreviewPoses: () => state.shown }));
vi.mock("../components/action-builder/use-action-builder", () => ({
  useActionBuilder: () => ({
    sequence: state.sequence,
    cursorMs: state.cursorMs,
    sequenceIssues: [{ severity: "error", segmentKey: "a->b", message: "Invalid segment" }],
    collisionObjectIds: state.collisionObjectIds,
  }),
}));
vi.mock("@/app/project/action-sequence/resolve-sequence", () => ({
  resolveActionSequence: () => {
    const fromPose = { v1: 0, v2: 0, v3: 0 };
    const toPose = { v1: 1000, v2: 0, v3: 0 };
    return {
      posesByObject: new Map([[1, [{ atMs: 1000, pose: fromPose }, { atMs: 2000, pose: toPose }]]]),
      segments: [{
        key: "a->b",
        objectId: 1,
        startMs: 1000,
        endMs: 2000,
        durationMs: 1000,
        fromPose,
        toPose,
        settings: {
          profiles: {
            v1: { kind: "trapezoid", params: { accelMs: 5000, decelMs: 5000 } },
            v2: { kind: "idle" },
            v3: { kind: "idle" },
          },
        },
      }],
    };
  },
}));

it("outlines models at the error cursor and clears the outlines in program preview", () => {
  const view = render(<Viz3DActionIssueSync />);
  const contacts = [{ objectId: "2", values: state.shown.get(2) }, { objectId: "3", values: {} }];
  expect(state.engine.setActionIssueOutlines).toHaveBeenLastCalledWith([
    ...contacts,
    { objectId: "model-1", values: { v1: 500, v2: 0, v3: 0 } },
  ]);

  state.cursorMs = 2500;
  view.rerender(<Viz3DActionIssueSync />);
  expect(state.engine.setActionIssueOutlines).toHaveBeenLastCalledWith(contacts);

  state.programPreviewId = "program-sequence";
  view.rerender(<Viz3DActionIssueSync />);
  expect(state.engine.setActionIssueOutlines).toHaveBeenLastCalledWith([]);
  view.unmount();
});
