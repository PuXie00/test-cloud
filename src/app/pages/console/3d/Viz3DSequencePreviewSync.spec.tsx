// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { planNearestStart } from "@/app/project/action-sequence/nearest-start";
import {
  fixtureCurrent,
  fixtureNonforcedSequence,
  fixtureObjects,
} from "@/app/project/action-sequence/nearest-start.fixture";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import { Emitter } from "@/app/viz3d/events";
import { buildPreviewTimeline } from "../hooks/sequence-preview-timeline";
import { ConsoleNavProvider } from "../hooks/use-console-nav";
import { Viz3DSequencePreviewSync } from "./Viz3DSequencePreviewSync";

const engine = {
  events: new Emitter<{ ready: void; modelLoaded: { id: string; ok: boolean } }>(),
  setSequencePreview: vi.fn(),
  clearSequencePreview: vi.fn(),
  applyVirtualAxisPose: vi.fn(),
};
const initialObjects = [{ id: 7, modelId: "model", axes: [] }];
const store = { objects: initialObjects };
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
vi.mock("../hooks/use-project-store", () => ({ useProjectStore: () => store }));
vi.mock("../components/action-builder/use-action-builder", () => ({ useActionBuilder: () => ({ liveMode: false }) }));

beforeEach(() => {
  vi.clearAllMocks();
  store.objects = initialObjects;
  preview.cursorMs = 0;
  preview.resolved = resolved;
  preview.timeline = buildPreviewTimeline(resolved.totalMs, null, false);
});
afterEach(cleanup);

const scene = (activeNav: "control" | "sequences" | "devices", project = "A") => (
  <ConsoleNavProvider activeNav={activeNav} navigate={vi.fn()}>
    <Viz3DSequencePreviewSync key={project} />
  </ConsoleNavProvider>
);

it("advances the pose on every frame without rebuilding the path on playback or seek", () => {
  const view = render(scene("control"));
  for (let i = 1; i <= 100; i++) {
    preview.cursorMs = i * 10;
    view.rerender(scene("control"));
  }
  expect(engine.applyVirtualAxisPose).toHaveBeenCalledTimes(101);
  expect(engine.applyVirtualAxisPose).toHaveBeenLastCalledWith("7", endPose);
  preview.cursorMs = 0;
  view.rerender(scene("control"));
  expect(engine.applyVirtualAxisPose).toHaveBeenLastCalledWith("7", startPose);
  expect(engine.setSequencePreview).toHaveBeenCalledTimes(1);
});

it("reapplies a paused preview after engine, model, or project replacement", () => {
  preview.cursorMs = 1000;
  const view = render(scene("control"));
  act(() => engine.events.emit("ready", undefined));
  expect(engine.setSequencePreview).toHaveBeenCalledTimes(2);
  store.objects = [{ id: 7, modelId: "replacement", axes: [] }];
  view.rerender(scene("control"));
  expect(engine.setSequencePreview).toHaveBeenCalledTimes(3);
  act(() => engine.events.emit("modelLoaded", { id: "model", ok: true }));
  expect(engine.setSequencePreview).toHaveBeenCalledTimes(3);
  act(() => engine.events.emit("modelLoaded", { id: "replacement", ok: true }));
  expect(engine.setSequencePreview).toHaveBeenCalledTimes(4);
  expect(engine.applyVirtualAxisPose).toHaveBeenCalledTimes(4);
  view.rerender(scene("control", "B"));
  expect(engine.clearSequencePreview).toHaveBeenCalledTimes(1);
  expect(engine.setSequencePreview).toHaveBeenCalledTimes(5);
  expect(engine.applyVirtualAxisPose).toHaveBeenNthCalledWith(5, "7", { v1: 0, v2: 0, v3: 0 });
  expect(engine.applyVirtualAxisPose).toHaveBeenLastCalledWith("7", endPose);
});

it("replaces changed program paths and drops transition paths on the next loop", () => {
  const view = render(scene("control"));
  preview.resolved = resolveActionSequence(fixtureNonforcedSequence());
  const plan = planNearestStart({
    resolved: preview.resolved,
    objects: fixtureObjects(),
    motors: [],
    telemetryByObjectId: new Map(
      Object.entries(fixtureCurrent).map(([id, pose]) => [Number(id), { h: pose.v1, p: pose.v2, y: pose.v3 }]),
    ),
    forced: false, nearest: true, reverse: false, loopCount: 1,
  });
  preview.timeline = buildPreviewTimeline(preview.resolved.totalMs, plan, false);
  view.rerender(scene("control"));
  const transition = expect.objectContaining({ tone: "transition" });
  expect(engine.setSequencePreview).toHaveBeenLastCalledWith({ paths: expect.arrayContaining([transition]) });
  preview.timeline = buildPreviewTimeline(preview.resolved.totalMs, null, false);
  view.rerender(scene("control"));
  expect(engine.setSequencePreview).toHaveBeenLastCalledWith({ paths: expect.not.arrayContaining([transition]) });
  expect(engine.setSequencePreview).toHaveBeenCalledTimes(3);
});

it("clears the program preview path on switching to the action page and continues previewing poses", () => {
  const view = render(scene("control"));
  expect(engine.setSequencePreview).toHaveBeenLastCalledWith({
    paths: [{ objectId: "7", poses: expect.arrayContaining([startPose, endPose]) }],
  });
  expect(engine.applyVirtualAxisPose).toHaveBeenLastCalledWith("7", startPose);

  preview.cursorMs = 1000;
  view.rerender(scene("sequences"));
  expect(engine.setSequencePreview).toHaveBeenLastCalledWith({ paths: [] });
  expect(engine.applyVirtualAxisPose).toHaveBeenLastCalledWith("7", endPose);
  view.rerender(scene("devices"));
  expect(engine.clearSequencePreview).toHaveBeenCalledTimes(1);
  view.rerender(scene("control"));
  expect(engine.setSequencePreview).toHaveBeenLastCalledWith({
    paths: [{ objectId: "7", poses: expect.arrayContaining([startPose, endPose]) }],
  });
});
