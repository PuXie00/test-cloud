// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import { buildPreviewTimeline } from "../hooks/sequence-preview-timeline";
import { ConsoleNavProvider } from "../hooks/use-console-nav";
import { Viz3DSequencePreviewSync } from "./Viz3DSequencePreviewSync";

const engine = {
  setSequencePreview: vi.fn(),
  clearSequencePreview: vi.fn(),
  applyVirtualAxisPose: vi.fn(),
};
const startPose = { v1: 100, v2: 0, v3: 0 };
const endPose = { v1: 300, v2: 0, v3: 0 };
const resolved = resolveActionSequence({
  id: 1,
  name: "升降",
  trajectoryMode: false,
  blocks: [
    { id: "start", kind: "pose", objectId: 7, atMs: 0, pose: startPose },
    { id: "end", kind: "pose", objectId: 7, atMs: 1000, pose: endPose },
  ],
  segments: [],
});
const preview = {
  sequenceId: 1,
  cursorMs: 0,
  resolved,
  timeline: buildPreviewTimeline(resolved.totalMs, null, false),
};

vi.mock("./Viz3DProvider", () => ({ useViz3DContext: () => engine }));
vi.mock("../hooks/use-controlled-objects", () => ({ useControlledObjects: () => ({ snapshots: [], motorSnapshots: [] }) }));
vi.mock("../hooks/use-sequence-preview", () => ({ useSequencePreview: () => preview }));
vi.mock("../hooks/use-project-store", () => ({ useProjectStore: () => ({ objects: [] }) }));
vi.mock("../components/action-builder/use-action-builder", () => ({ useActionBuilder: () => ({ liveMode: false }) }));

afterEach(cleanup);

it("clears the program preview path on switching to the action page and continues previewing poses", () => {
  const navigate = vi.fn();
  const scene = (activeNav: "control" | "sequences") => (
    <ConsoleNavProvider activeNav={activeNav} navigate={navigate}>
      <Viz3DSequencePreviewSync />
    </ConsoleNavProvider>
  );

  const view = render(scene("control"));
  expect(engine.setSequencePreview).toHaveBeenLastCalledWith({
    paths: [{ objectId: "7", poses: expect.arrayContaining([startPose, endPose]) }],
  });
  expect(engine.applyVirtualAxisPose).toHaveBeenLastCalledWith("7", startPose);

  preview.cursorMs = 1000;
  view.rerender(scene("sequences"));
  expect(engine.setSequencePreview).toHaveBeenLastCalledWith({ paths: [] });
  expect(engine.applyVirtualAxisPose).toHaveBeenLastCalledWith("7", endPose);
});
