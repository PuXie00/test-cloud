// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import type { SingleFramePlan } from "@/app/project/action-sequence/single-frame";
import type { ActionSequenceConfig, TimelineBlock } from "@/app/project/action-sequence/types";
import type { VirtualAxisValues } from "@/app/project/project-document-types";
import { buildPreviewTimeline } from "../hooks/sequence-preview-timeline";
import { createPoseEditStore, PoseEditStoreContext, type PoseEditStore } from "../components/action-builder/pose-edit-store";
import type { SequenceSelection } from "../components/action-builder/sequence-selection";
import { Viz3DActionPreviewSync } from "./Viz3DActionPreviewSync";

let store: PoseEditStore;

const { state, applyVirtualAxisPose } = vi.hoisted(() => ({
  state: {
    cursorMs: 0,
    liveMode: false,
    programPreview: false,
    posePreview: null as { atMs: number; values: ReadonlyMap<number, VirtualAxisValues> } | null,
    selection: null as SequenceSelection,
    draft: null as ActionSequenceConfig | null,
    savedSequence: null as ActionSequenceConfig | null,
    timelinePlaying: false,
    single: null as { sequence: ActionSequenceConfig; estimate: SingleFramePlan } | null,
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
vi.mock("../hooks/use-single-frame-estimate", () => ({ useSingleFrameEstimate: () => state.single?.estimate ?? null, useReferencePreview: () => null }));
vi.mock("../hooks/use-project-store", () => ({ useProjectStore: () => ({ objects }) }));
vi.mock("../components/action-builder/use-action-builder", () => ({
  useActionBuilder: () => ({
    ...state,
    sequence: state.single?.sequence ?? state.draft ?? sequence,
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
  state.selection = null;
  state.draft = null;
  state.savedSequence = null;
  state.timelinePlaying = false;
  state.single = null;
  store = createPoseEditStore();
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

const pose = (id: string, objectId: number, atMs: number, v1: number): TimelineBlock => ({ id, kind: "pose", objectId, atMs, pose: { v1 } });
/** 7 从 80 走到 300，8 从 420 走到 900，各走 2 s；8 在 departMs 出发 */
const showSingle = (departMs: number) => {
  const authored: ActionSequenceConfig = { id: 2, name: "就位", trajectoryMode: false, segments: [],
    blocks: [pose("t7", 7, 0, 300), pose("t8", 8, departMs, 900)] };
  const expanded: ActionSequenceConfig = { ...authored, blocks: [
    pose("a0", 7, 0, 80), pose("a1", 7, 2000, 300),
    ...(departMs > 0 ? [pose("b0", 8, 0, 420)] : []), pose("b1", 8, departMs, 420), pose("b2", 8, departMs + 2000, 900),
  ] };
  state.single = { sequence: authored, estimate: { status: "ready", run: { sequence: expanded } } as unknown as SingleFramePlan };
};
const shown = (id: string) => (applyVirtualAxisPose.mock.calls.filter(([object]) => object === id).at(-1)?.[1] as { v1: number }).v1;

it("全部同一时刻的编排时一直停在位姿上，挪游标编第二个位姿时不会跑到半路；播放才按时刻走，停下时画面不跳", () => {
  showSingle(0);
  const view = render(<Viz3DActionPreviewSync />);
  expect([shown("7"), shown("8")]).toEqual([300, 900]);
  state.cursorMs = 1000;
  view.rerender(<Viz3DActionPreviewSync />);
  expect([shown("7"), shown("8")]).toEqual([300, 900]);

  state.timelinePlaying = true;
  view.rerender(<Viz3DActionPreviewSync />);
  expect([shown("7"), shown("8")]).toEqual([190, 660]);
  state.timelinePlaying = false;
  view.rerender(<Viz3DActionPreviewSync />);
  expect([shown("7"), shown("8")]).toEqual([190, 660]);
  state.cursorMs = 1100;
  view.rerender(<Viz3DActionPreviewSync />);
  expect([shown("7"), shown("8")]).toEqual([300, 900]);
  // 再挪回刚才停下的时刻，也还是编排时的样子
  state.cursorMs = 1000;
  view.rerender(<Viz3DActionPreviewSync />);
  expect([shown("7"), shown("8")]).toEqual([300, 900]);
});

it("单帧从现在的位置按先后走；编排时选中的位姿直接显示，播放时不跳", () => {
  showSingle(5000);

  const view = render(<Viz3DActionPreviewSync />);
  expect([shown("7"), shown("8")]).toEqual([80, 420]);
  state.selection = { kind: "block", blockId: "t8" };
  view.rerender(<Viz3DActionPreviewSync />);
  expect([shown("7"), shown("8")]).toEqual([80, 900]);

  state.timelinePlaying = true;
  view.rerender(<Viz3DActionPreviewSync />);
  expect([shown("7"), shown("8")]).toEqual([80, 420]);
  state.cursorMs = 6000;
  view.rerender(<Viz3DActionPreviewSync />);
  expect(shown("7")).toBe(300);
  expect(shown("8")).toBeCloseTo(660, 6);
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

const inStore = () => (
  <PoseEditStoreContext.Provider value={store}>
    <Viz3DActionPreviewSync />
  </PoseEditStoreContext.Provider>
);

it("选着错峰的一批时画它们摆成的样子，后排刚到、前排已经往下走也一样；挪开游标就按游标那一刻", () => {
  state.draft = { id: 3, name: "错峰", trajectoryMode: false, segments: [], blocks: [
    pose("a1", 7, 1000, 300), pose("a2", 7, 5000, 700), pose("b1", 8, 2000, 900), pose("b2", 8, 5000, 100),
  ] };
  state.selection = { kind: "multi-block", blockIds: ["a1", "b1"] };
  state.cursorMs = 2000;
  const view = render(inStore());
  expect([shown("7"), shown("8")]).toEqual([300, 900]);
  state.cursorMs = 3000;
  view.rerender(inStore());
  expect(shown("7")).toBeGreaterThan(300);
});

it("拖着小图、指着造型时先画试出来的样子，撤掉就回去", () => {
  state.selection = { kind: "block", blockId: "begin" };
  render(inStore());
  act(() => store.set({ trial: new Map([[7, { v1: 222 }]]) }));
  expect(applyVirtualAxisPose).toHaveBeenLastCalledWith("7", { v1: 222, v2: 5, v3: 0 });
  act(() => store.set({ trial: null }));
  expect(applyVirtualAxisPose).toHaveBeenLastCalledWith("7", { v1: 100, v2: 5, v3: 0 });
});

it("看已保存的那版：整条动作换过去；没有未保存的修改时不换", () => {
  state.draft = { ...sequence, blocks: [{ id: "begin", kind: "pose", objectId: 7, atMs: 0, pose: { v1: 500, v2: 5, v3: 0 } }] };
  state.savedSequence = sequence;
  state.selection = { kind: "block", blockId: "begin" };
  const view = render(inStore());
  expect(shown("7")).toBe(500);
  act(() => store.set({ comparing: true }));
  expect(shown("7")).toBe(100);
  state.savedSequence = null;
  view.rerender(inStore());
  expect(shown("7")).toBe(500);
});
