// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionSequenceConfig, ModelPose, TimelineBlock } from "@/app/project/action-sequence/types";
import { DisplayLengthUnitProvider } from "@/app/project/display-length-unit-provider";
import { Viz3DEngine } from "@/app/viz3d";
import { createPoseEditStore, PoseEditStoreContext } from "../components/action-builder/pose-edit-store";
import { selectionFromBlockIds, type SequenceSelection } from "../components/action-builder/sequence-selection";
import type { ControlledObjectSnapshot } from "../components/monitor-grid/monitor-data";
import { GoReadyProvider, useGoReady } from "../hooks/go-ready-provider";
import { Viz3DGoShadowSync } from "./Viz3DGoShadowSync";
import { Viz3DPoseHandleSync } from "./Viz3DPoseHandleSync";

const state = vi.hoisted(() => ({
  nav: "control",
  mode: "rehearsal",
  manualPanelVisible: true,
  canManual: true,
  liveMode: false,
  cursorMs: 0,
  previewId: null as number | null,
  sequence: null as ActionSequenceConfig | null,
  selection: null as SequenceSelection,
  selectionIds: [1, 2],
  multiSelectedIds: [] as number[],
  snapshots: [] as ControlledObjectSnapshot[],
  poseStart: vi.fn(() => true),
  poseUpdate: vi.fn(),
  poseEnd: vi.fn(),
  shown: new Map<number, ModelPose>(),
  trialStart: vi.fn(() => true),
  trialUpdate: vi.fn(),
  trialEnd: vi.fn(),
  clearPosePreview: vi.fn(),
}));

const engine = new Viz3DEngine();
const setShadows = vi.spyOn(engine, "setGoShadows");
const setHandles = vi.spyOn(engine, "setPoseHandles");
const cancelDrag = vi.spyOn(engine, "cancelPoseHandleDrag");
vi.spyOn(engine, "resolveObjectId").mockImplementation((id) => `engine-${id}`);
vi.spyOn(engine, "resolveSnapshotId").mockImplementation((id) => id.replace("engine-", ""));

const objects = [1, 2].map((id) => ({
  id,
  name: `Lift ${id}`,
  controlType: "singlePointMove" as const,
  enabledAxes: ["v1"],
  motionParams: { h: { minAngle: 0, maxAngle: 200 } },
}));

const snapshot = (id: number): ControlledObjectSnapshot => ({
  descriptor: {
    id, name: `Lift ${id}`, type: "mover", status: "ready",
    dimensions: [{ key: "height", label: "升降", unit: "mm" }],
  },
  values: {}, targets: {}, speed: 0, torquePercent: 0, temperatureC: 0, history: [], live: true,
  positions: { h: 100 }, modelStatus: null,
});

vi.mock("./Viz3DProvider", () => ({ useViz3DContext: () => engine }));
vi.mock("./use-action-preview-poses", () => ({ useActionPreviewPoses: () => state.shown }));
vi.mock("../hooks/use-console-nav", () => ({ useConsoleNav: () => ({ activeNav: state.nav }) }));
vi.mock("../hooks/use-console-mode", () => ({ useConsoleMode: () => ({ mode: state.mode, isLocked: false }) }));
vi.mock("../hooks/use-control-layout", () => ({ useControlLayout: () => ({ manualPanelVisible: state.manualPanelVisible }) }));
vi.mock("../hooks/use-sequence-preview", () => ({ useSequencePreview: () => ({ sequenceId: state.previewId }) }));
vi.mock("../hooks/use-selection", () => ({ useSelection: () => ({ selectedId: 1, multiSelectedIds: state.multiSelectedIds }) }));
vi.mock("../hooks/use-project-store", () => ({ useProjectStore: () => ({ objects }) }));
vi.mock("../hooks/use-controlled-objects", () => ({
  useControlledObjects: () => ({
    snapshots: state.snapshots,
    getById: (id: number) => state.snapshots.find((item) => item.descriptor.id === id),
  }),
}));
vi.mock("@/app/auth/permissions", () => ({
  usePermissions: () => ({ can: (permission: string) => permission === "action.edit" || state.canManual }),
}));
vi.mock("../components/action-builder/use-action-builder", () => ({
  useActionBuilder: () => ({
    sequence: state.sequence,
    selection: state.selection,
    selectedObjectIds: state.selectionIds,
    cursorMs: state.cursorMs,
    liveMode: state.liveMode,
    timelinePlaying: false,
    getTimelineObject: (id: number) => objects.find((item) => item.id === id),
    getLivePose: () => null,
    handlePoseHandleDragStart: state.poseStart,
    handlePoseHandleDrag: state.poseUpdate,
    handlePoseHandleDragEnd: state.poseEnd,
    posePreview: null,
    handlePosePreviewDragStart: state.trialStart,
    handlePosePreviewDrag: state.trialUpdate,
    handlePosePreviewDragEnd: state.trialEnd,
    clearPosePreview: state.clearPosePreview,
  }),
}));

let go: ReturnType<typeof useGoReady>;
const Readiness = () => {
  go = useGoReady();
  return null;
};

const scene = () => (
  <DisplayLengthUnitProvider initialUnit="mm">
    <GoReadyProvider>
      <Viz3DPoseHandleSync />
      <Viz3DGoShadowSync />
      <Readiness />
    </GoReadyProvider>
  </DisplayLengthUnitProvider>
);

const start = () => act(() => engine.events.emit("poseHandleDragStart", {
  objectId: "engine-1", objectIds: ["engine-1"], kind: "lift",
}));
const move = (v1: number) => act(() => engine.events.emit("poseHandleDrag", {
  objectId: "engine-1", kind: "lift", updates: [{ objectId: "engine-1", values: { v1 } }],
}));
const finish = (cancelled: boolean) => act(() => engine.events.emit("poseHandleDragEnd", { cancelled }));
const shadow = (v1: number) => [{ objectId: "engine-1", target: { v1 } }];
const setTarget = (v1: number) => act(() => go.arm([{ objectId: "1", current: { v1: 100 }, target: { v1 } }], "abs"));

beforeEach(() => {
  vi.clearAllMocks();
  state.nav = "control";
  state.mode = "rehearsal";
  state.manualPanelVisible = true;
  state.canManual = true;
  state.liveMode = false;
  state.cursorMs = 0;
  state.previewId = null;
  state.sequence = null;
  state.selection = null;
  state.selectionIds = [1, 2];
  state.multiSelectedIds = [];
  state.snapshots = [snapshot(1), snapshot(2)];
  state.shown = new Map();
});
afterEach(cleanup);

describe("3D manual GO axis handles", () => {
  it("only shows handles on selected objects with a target, including a target of zero", () => {
    state.multiSelectedIds = [1, 2];
    render(scene());
    expect(setHandles.mock.lastCall![0]).toEqual([]);
    start();
    move(150);
    finish(false);
    expect(go.state.entries).toEqual([]);
    setTarget(0);
    expect(setHandles.mock.lastCall![0]).toEqual([expect.objectContaining({
      objectId: "engine-1", values: { v1: 0 }, kinds: ["lift"], onShadow: true,
    })]);
    start();
    move(230);
    expect(setShadows).toHaveBeenLastCalledWith(shadow(200));
    expect(go.state.entries[0]?.target).toEqual({ v1: 0 });
    finish(false);
    expect(go.state.entries).toEqual([expect.objectContaining({ objectId: "1", target: { v1: 200 } })]);
    expect(go.state.phase).toBe("armed");
    expect(setShadows).toHaveBeenLastCalledWith(shadow(200));
    act(() => go.cancel(["1"]));
    expect(setHandles.mock.lastCall![0]).toEqual([]);
  });

  it("选中的有未耦合的就不出手柄，耦合后再出来", () => {
    state.multiSelectedIds = [1, 2];
    const view = render(scene());
    setTarget(150);
    expect(setHandles.mock.lastCall![0]).toEqual([expect.objectContaining({ objectId: "engine-1" })]);
    state.snapshots = [snapshot(1), { ...snapshot(2), modelStatus: 2 }];
    view.rerender(scene());
    expect(setHandles.mock.lastCall![0]).toEqual([]);
    state.snapshots = [snapshot(1), { ...snapshot(2), modelStatus: 16 }];
    view.rerender(scene());
    expect(setHandles.mock.lastCall![0]).toEqual([expect.objectContaining({ objectId: "engine-1" })]);
  });

  it("restores the earlier target when a drag is cancelled", () => {
    render(scene());
    act(() => go.arm([{ objectId: "1", current: { v1: 100 }, target: { v1: 130 } }], "abs"));
    start();
    move(180);
    expect(setShadows).toHaveBeenLastCalledWith(shadow(180));
    expect(go.state.entries[0]?.target).toEqual({ v1: 130 });
    finish(true);
    expect(go.state.entries[0]?.target).toEqual({ v1: 130 });
    expect(setShadows).toHaveBeenLastCalledWith(shadow(130));
  });

  it("preserves a newer panel target entered before the drag is released", () => {
    render(scene());
    setTarget(130);
    start();
    move(180);
    act(() => go.arm([{ objectId: "1", current: { v1: 100 }, target: { v1: 150 } }], "abs"));
    finish(false);
    expect(go.state.entries[0]?.target).toEqual({ v1: 150 });
    expect(setShadows).toHaveBeenLastCalledWith(shadow(150));
  });

  it("clearing the target during a drag hides the handle and prevents release from re-arming it", () => {
    render(scene());
    setTarget(130);
    start();
    move(180);
    act(() => go.cancel(["1"]));
    expect(setHandles.mock.lastCall![0]).toEqual([]);
    finish(false);
    expect(go.state.entries).toEqual([]);
  });

  it("edits an existing manual target on the action page when no pose is selected", () => {
    state.nav = "sequences";
    state.liveMode = true;
    state.sequence = { blocks: [], segments: [] } as unknown as ActionSequenceConfig;
    render(scene());
    expect(setHandles.mock.lastCall![0]).toEqual([]);
    setTarget(130);
    start();
    move(170);
    finish(false);
    expect(go.state.entries[0]?.target).toEqual({ v1: 170 });
    expect(state.poseStart).not.toHaveBeenCalled();
  });

  it("routes a live drag only to the selected pose when the action panel is editing a pose", () => {
    state.nav = "sequences";
    state.liveMode = true;
    state.sequence = {
      blocks: [{ id: "selected", kind: "pose", atMs: 0, objectId: 1, pose: { v1: 115 } }],
      segments: [],
    } as unknown as ActionSequenceConfig;
    state.selection = selectionFromBlockIds(["selected"]);
    render(scene());
    expect(setHandles.mock.lastCall![0]).toEqual([]);
    start();
    expect(state.poseStart).not.toHaveBeenCalled();
    act(() => go.bind(new Map([["1", { current: { v1: 100 }, target: { v1: 115 } }]])));
    expect(setHandles.mock.lastCall![0]).toEqual([expect.objectContaining({ objectId: "engine-1", onShadow: true })]);
    start();
    move(190);
    finish(false);
    expect(state.poseStart).toHaveBeenCalledWith([{ objectId: 1, blockId: "selected", atMs: 0 }]);
    expect(state.poseUpdate).toHaveBeenCalledWith([{ objectId: 1, values: { v1: 190 } }]);
    expect(state.poseEnd).toHaveBeenCalledWith(true);
    expect(state.trialStart).not.toHaveBeenCalled();
    expect(go.state.entries[0]?.target).toEqual({ v1: 115 });
  });

  it.each([
    ["hidden dimension panel", () => { state.manualPanelVisible = false; }],
    ["show mode", () => { state.mode = "show"; }],
    ["permission missing", () => { state.canManual = false; }],
    ["active program preview", () => { state.previewId = 7; }],
  ] as const)("withholds manual handles with %s", (_name, block) => {
    block();
    render(scene());
    setTarget(130);
    expect(setHandles.mock.lastCall![0]).toEqual([]);
  });

  it("离线编程时手柄照样拖影子，设的目标标成离线", () => {
    Object.assign(state.snapshots[0]!, { live: false, positions: null });
    state.snapshots[0]!.descriptor.status = "offline";
    render(scene());
    setTarget(130);
    expect(setHandles.mock.lastCall![0]).toEqual([expect.objectContaining({ objectId: "engine-1", values: { v1: 130 } })]);
    start();
    move(170);
    finish(false);
    expect(go.state.entries).toEqual([expect.objectContaining({ target: { v1: 170 }, dispatched: false, offline: true })]);
  });
});

describe("3D pose trial handles", () => {
  const previousPose: TimelineBlock = {
    id: "previous", kind: "pose", atMs: 0, objectId: 1, pose: { v1: 115 },
  };
  const nextPose: TimelineBlock = {
    id: "later", kind: "pose", atMs: 2000, objectId: 1, pose: { v1: 180 },
  };
  const prepareTrial = (blocks: TimelineBlock[], selectedBlockIds: string[] = []) => {
    state.nav = "sequences";
    state.cursorMs = 1000;
    state.selectionIds = selectedBlockIds.length > 0 ? [] : [1];
    state.sequence = { blocks, segments: [] } as unknown as ActionSequenceConfig;
    state.selection = selectionFromBlockIds(selectedBlockIds);
    state.shown = new Map([[1, { v1: 137.5, v2: 3, v3: 0 }]]);
  };

  it("starts at the visible cursor frame with offline devices and off-cursor poses selected", () => {
    prepareTrial([previousPose, nextPose], ["previous", "later"]);
    state.snapshots[0]!.descriptor.status = "offline";
    render(scene());
    expect(setHandles.mock.lastCall![0]).toEqual([
      expect.objectContaining({
        objectId: "engine-1", onShadow: false, values: { v1: 137.5, v2: 3, v3: 0 }, blockedReason: null,
      }),
    ]);

    start();
    move(150);
    finish(false);
    expect(state.trialStart).toHaveBeenCalledWith(new Map([[1, { v1: 137.5, v2: 3, v3: 0 }]]));
    expect(state.trialUpdate).toHaveBeenCalledWith([{ objectId: 1, values: { v1: 150 } }]);
    expect(state.trialEnd).toHaveBeenCalledWith(true);
    expect(state.poseStart).not.toHaveBeenCalled();
    expect(state.poseUpdate).not.toHaveBeenCalled();
    expect(state.poseEnd).not.toHaveBeenCalled();
    expect(go.state.entries).toEqual([]);
  });

  it("整批只出一个手柄；看着已保存的那版时没有手柄", () => {
    prepareTrial([previousPose, nextPose]);
    state.manualPanelVisible = false;
    const store = createPoseEditStore();
    render(<PoseEditStoreContext.Provider value={store}>{scene()}</PoseEditStoreContext.Provider>);
    expect(setHandles.mock.lastCall).toEqual([[expect.objectContaining({ objectId: "engine-1" })], { shared: true }]);
    act(() => store.set({ comparing: true }));
    expect(setHandles.mock.lastCall![0]).toEqual([]);
  });

  it.each([
    ["preset", {
      id: "preset", kind: "static-preset", presetId: "fixture", orderedObjectIds: [1], params: {}, atMs: 1000,
    }],
    ["reference", {
      id: "reference", kind: "sequence-ref", sequenceId: 7, atMs: 500, durationMs: 1000, orderedObjectIds: [1],
      content: { name: "fixture", trajectoryMode: "smooth" as never, blocks: [], segments: [] },
    }],
  ] satisfies [string, TimelineBlock][])("allows a trial on a frame controlled by a %s", (_source, block) => {
    prepareTrial([block]);
    render(scene());
    expect(setHandles.mock.lastCall![0]).toEqual([
      expect.objectContaining({ objectId: "engine-1", values: { v1: 137.5, v2: 3, v3: 0 }, blockedReason: null }),
    ]);
    start();
    move(150);
    finish(true);
    expect(state.trialStart).toHaveBeenCalledTimes(1);
    expect(state.trialUpdate).toHaveBeenCalledWith([{ objectId: 1, values: { v1: 150 } }]);
    expect(state.trialEnd).toHaveBeenCalledWith(false);
    expect(state.poseStart).not.toHaveBeenCalled();
  });

  it("cancels an active trial drag and displays the next cursor frame when the time changes", () => {
    prepareTrial([previousPose, nextPose], ["previous"]);
    const { rerender } = render(scene());
    start();
    move(150);
    expect(cancelDrag).not.toHaveBeenCalled();

    state.cursorMs = 2000;
    state.shown = new Map([[1, { v1: 180, v2: 0, v3: 0 }]]);
    rerender(scene());
    expect(cancelDrag).toHaveBeenCalled();
    expect(setHandles.mock.lastCall![0]).toEqual([
      expect.objectContaining({ objectId: "engine-1", values: { v1: 180, v2: 0, v3: 0 } }),
    ]);
  });
});
