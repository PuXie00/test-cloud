// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import type { VirtualAxisValues } from "@/app/project/project-document-types";
import type { HoistTravelInput, SceneObjectConfig, TelemetrySnapshotInput } from "@/app/viz3d";
import type { ControlledObjectSnapshot, MotorMonitorSnapshot } from "../components/monitor-grid/monitor-data";
import { classifyModelStatus } from "../components/monitor-grid/monitor-status";
import type { ControlledObject, Motor } from "../components/right-sidebar/config-wizard/config-wizard-types";
import { buildPreviewTimeline } from "../hooks/sequence-preview-timeline";
import { Viz3DActionPreviewSync } from "./Viz3DActionPreviewSync";
import { Viz3DHoistTravelSync } from "./Viz3DHoistTravelSync";
import { Viz3DObjectSync } from "./Viz3DObjectSync";
import { Viz3DSequencePreviewSync } from "./Viz3DSequencePreviewSync";
import { Viz3DTelemetrySync } from "./Viz3DTelemetrySync";
import { Viz3DVirtualAxisLabelSync } from "./Viz3DVirtualAxisLabelSync";

const IDLE = 16;
const UNCOUPLED = 2;
const OVERSPEED = 170;

const state = vi.hoisted(() => ({
  nav: "control",
  liveMode: false,
  isTriple: false,
  previewing: false,
  armed: false,
  treeFocus: null as { kind: "motor"; id: number } | null,
  status: new Map<number, number | null>(),
  alarmed: [] as number[],
}));

/** 场景里现在的样子。和真引擎一样：物体配置一更新，姿态就回到安装位 */
const scene = vi.hoisted(() => ({
  configs: new Map<string, SceneObjectConfig>(),
  poses: new Map<string, VirtualAxisValues>(),
  labels: new Map<string, string | null>(),
  travel: [] as [motorId: string, position: number | null, state: string][],
}));

const engine = {
  events: { on: vi.fn(), off: vi.fn() },
  getMode: () => "select",
  getSelection: () => [],
  resolveObjectId: (id: string) => id,
  setObjects: (configs: SceneObjectConfig[]) => {
    scene.configs = new Map(configs.map((config) => [config.id, config]));
    scene.poses.clear();
  },
  updateObject: (id: string, config: SceneObjectConfig) => {
    scene.configs.set(id, config);
    scene.poses.delete(id);
  },
  applyVirtualAxisPose: (id: string, values: VirtualAxisValues) => scene.poses.set(id, values),
  applyTelemetry: (inputs: TelemetrySnapshotInput[]) => {
    for (const { snapshotId, virtualAxisValues } of inputs) {
      if (virtualAxisValues) scene.poses.set(snapshotId, virtualAxisValues);
    }
  },
  showDriveUnitLabel: (id: string, label: { position: string } | null) => scene.labels.set(id, label?.position ?? null),
  setHoistTravel: (inputs: HoistTravelInput[]) => {
    scene.travel = inputs.map(({ motorId, position, state: motorState }) => [motorId, position, motorState]);
  },
  clearHoistTravel: () => { scene.travel = []; },
  setSequencePreview: vi.fn(),
  clearSequencePreview: vi.fn(),
};

const lift = (id: number): ControlledObject =>
  ({
    id,
    name: `升降 ${id}`,
    controlType: "singlePointMove",
    shapePreset: "cube",
    shapeDimensions: { width: 1000, height: 1000, depth: 1000 },
    dimensions: { w: 1000, h: 1000, d: 1000 },
    position: { x: 0, y: 5000, z: 0 },
    centerOffset: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
    color: "#2286ee",
    maxAxisVelocity: 200,
    pulleyDistance: 0,
    modelRunDirection: 1,
    motionParams: { h: { minAngle: 0, maxAngle: 1000 } },
    axes: [{ key: "a", custom: false, mount: { x: 0, z: 0 } }],
    params: {},
  }) as unknown as ControlledObject;
const objects = [lift(1), lift(2)];
/** 物体 1 用电机 11，物体 2 用电机 21 */
const motors = [11, 21].map((id) => ({
  id, plcId: 1, busNo: 0, productModel: "M", axisType: 0, controlledObjectId: Math.floor(id / 10), axisKey: "a", params: {},
})) as unknown as Motor[];
let motorSnapshots: MotorMonitorSnapshot[] = [];

const snapshotOf = (id: number): ControlledObjectSnapshot => {
  const modelStatus = state.status.get(id) ?? null;
  return {
    descriptor: {
      id, name: `升降 ${id}`, type: "mover", dimensions: [],
      status: modelStatus === null ? "offline" : classifyModelStatus(modelStatus),
    },
    values: {}, targets: {}, speed: 0, torquePercent: 0, temperatureC: 0, history: [],
    live: modelStatus !== null, modelStatus,
    positions: modelStatus === null ? null : { h: id * 100 },
    // 断开前最后收到的位置
    lastPositions: modelStatus === null ? { h: id * 100 } : undefined,
  };
};
let snapshots: ControlledObjectSnapshot[] = [];

const resolved = resolveActionSequence({
  id: 1, name: "升降", trajectoryMode: false, segments: [],
  blocks: [
    { id: "start", kind: "pose", objectId: 2, atMs: 0, pose: { v1: 700, v2: 0, v3: 0 } },
    { id: "end", kind: "pose", objectId: 2, atMs: 1000, pose: { v1: 900, v2: 0, v3: 0 } },
  ],
});
const timeline = buildPreviewTimeline(resolved.totalMs, null, false);

vi.mock("./Viz3DProvider", () => ({ useViz3DContext: () => engine }));
vi.mock("@/app/display/console-displays", () => ({ useConsoleDisplays: () => ({ isTriple: state.isTriple }) }));
vi.mock("@/app/project/display-length-unit-provider", () => ({ useSessionDisplayLengthUnit: () => "mm" }));
vi.mock("../hooks/use-console-nav", () => ({ useConsoleNav: () => ({ activeNav: state.nav }) }));
vi.mock("../hooks/use-project-store", () => ({ useProjectStore: () => ({ objects, motors }) }));
vi.mock("../hooks/use-controlled-objects", () => {
  const value = () => ({ snapshots, motorSnapshots });
  return { useControlledObjects: value, useOptionalControlledObjects: value };
});
vi.mock("../hooks/use-selection", () => ({
  useSelection: () => ({ treeFocus: state.treeFocus, multiSelectedMotorIds: [], multiSelectedIds: [] }),
}));
vi.mock("../hooks/go-ready-provider", () => ({ useGoReady: () => ({ state: { entries: [] } }) }));
vi.mock("../hooks/use-sequence-preview", () => ({
  useSequencePreview: () => state.previewing
    ? { sequenceId: 1, cursorMs: 0, resolved, timeline }
    : { sequenceId: null, cursorMs: 0, resolved: null, timeline: null },
}));
vi.mock("../components/action-builder/use-action-builder", () => ({
  useActionBuilder: () => ({
    dockMode: "sequence", sequence: null, cursorMs: 0, liveMode: state.liveMode,
    collisionPreview: null, collisionObjectIds: [], posePreview: null,
  }),
}));
vi.mock("@/app/pages/console/components/build-debug/build-debug-context", () => ({
  useBuildDebugOptional: () => ({
    armed: state.armed,
    primaryMotorId: null,
    selectedMotorIds: new Set<number>(),
    coupledObjectIds: new Set([1, 2].filter((id) => state.status.get(id) === IDLE)),
  }),
}));

// 和控台里的先后一致：先同步物体，再摆姿态、写标签
const Scene = () => (
  <>
    <Viz3DObjectSync />
    <Viz3DTelemetrySync />
    <Viz3DHoistTravelSync />
    <Viz3DSequencePreviewSync />
    <Viz3DActionPreviewSync />
    <Viz3DVirtualAxisLabelSync />
  </>
);

/** 换状态，之后没有新的遥测帧（静止的物体主进程一帧都不转发） */
const show = (next: Partial<typeof state> = {}, status: Record<number, number | null> = {}) => {
  Object.assign(state, next);
  for (const [id, code] of Object.entries(status)) state.status.set(Number(id), code);
  snapshots = [1, 2].map(snapshotOf);
  motorSnapshots = motors.map(({ id }) => ({
    id, live: true, actualPosition: id, axisStatus: state.alarmed.includes(id) ? 1 : 2, driveAlarmCode: 0,
  })) as MotorMonitorSnapshot[];
};
const heightOf = (id: number) => scene.poses.get(String(id))?.v1 ?? 0;
const lookOf = (id: number) => {
  const { uncoupled, offline, showHoistPoints, hoistMotorIds, hoistLabels } = scene.configs.get(String(id))!;
  return {
    body: offline ? "hollow" : uncoupled ? "glass" : "solid",
    points: showHoistPoints ? hoistMotorIds ?? "all" : "none",
    labels: showHoistPoints ? hoistLabels : "none",
    height: heightOf(id),
  };
};
const WHOLE = { body: "solid", points: "none", labels: "none" };
const APART = { body: "glass", points: "all", labels: "none", height: 0 };
const HOLLOW = { body: "hollow", points: "none", labels: "none" };

beforeEach(() => {
  Object.assign(state, {
    nav: "control", liveMode: false, isTriple: false, previewing: false, armed: false, treeFocus: null, alarmed: [],
  });
  scene.configs.clear();
  scene.poses.clear();
  scene.labels.clear();
  scene.travel = [];
  show({}, { 1: IDLE, 2: UNCOUPLED });
});
afterEach(cleanup);

describe("3D 里按耦合、在线状态换画法", () => {
  it("控制页：未耦合的停在安装位、画成玻璃、露出不带编号的吊环，不写标签；已耦合的照旧", () => {
    render(<Scene />);
    expect(lookOf(1)).toEqual({ ...WHOLE, height: 100 });
    expect(lookOf(2)).toEqual(APART);
    expect(scene.labels.get("1")).toContain("100");
    expect(scene.labels.get("2")).toBeNull();
    expect(scene.travel).toEqual([["11", null, "idle"], ["21", 21, "idle"]]);
  });

  it("控制页：已耦合的有电机报警时只露出那一台，物体留在实际位置；恢复后收起", () => {
    const view = render(<Scene />);
    show({ alarmed: [11] });
    view.rerender(<Scene />);
    expect(lookOf(1)).toEqual({ ...WHOLE, points: ["11"], height: 100 });
    expect(scene.travel).toContainEqual(["11", null, "alarm"]);
    show({ alarmed: [] });
    view.rerender(<Scene />);
    expect(lookOf(1)).toEqual({ ...WHOLE, height: 100 });
  });

  it("没有未耦合的物体时，报警的电机照样露出来并变红", () => {
    show({ alarmed: [21] }, { 2: IDLE });
    const view = render(<Scene />);
    expect(lookOf(2)).toEqual({ ...WHOLE, points: ["21"], height: 200 });
    expect(scene.travel).toContainEqual(["21", null, "alarm"]);
    show({ alarmed: [] });
    view.rerender(<Scene />);
    expect(scene.travel).toEqual([]);
  });

  it("「当前位置」里报警的也露出来、不跳回安装位；预览、编排时不画", () => {
    show({ nav: "sequences", liveMode: true });
    const view = render(<Scene />);
    show({ alarmed: [11] });
    view.rerender(<Scene />);
    expect(lookOf(1)).toEqual({ ...WHOLE, points: ["11"], height: 100 });
    show({ liveMode: false });
    view.rerender(<Scene />);
    expect(lookOf(1)).toMatchObject(WHOLE);
    show({ nav: "control", previewing: true });
    view.rerender(<Scene />);
    expect(lookOf(1)).toMatchObject(WHOLE);
  });

  it("耦合、解耦当场换过来，不用等下一帧遥测", () => {
    const view = render(<Scene />);
    show({}, { 2: IDLE });
    view.rerender(<Scene />);
    expect(lookOf(2)).toEqual({ ...WHOLE, height: 200 });
    expect(scene.labels.get("2")).toContain("200");
    expect(scene.travel).toEqual([]);
    show({}, { 1: UNCOUPLED });
    view.rerender(<Scene />);
    expect(lookOf(1)).toEqual(APART);
    expect(scene.labels.get("1")).toBeNull();
  });

  it("超速解耦仍写出报警", () => {
    const view = render(<Scene />);
    show({}, { 2: OVERSPEED });
    view.rerender(<Scene />);
    expect(lookOf(2)).toEqual(APART);
    expect(scene.labels.get("2")).toBe("超速解耦");
  });

  it("控制页：断线的只剩虚线空壳，停在断开前最后的位置、不写标签；连上后当场恢复", () => {
    const view = render(<Scene />);
    show({}, { 1: null, 2: null });
    view.rerender(<Scene />);
    expect(lookOf(1)).toEqual({ ...HOLLOW, height: 100 });
    // 断开前未耦合的，现在不知道还耦没耦合：收起吊点，不再当成未耦合
    expect(lookOf(2)).toEqual({ ...HOLLOW, height: 200 });
    expect([scene.labels.get("1"), scene.labels.get("2")]).toEqual([null, null]);
    show({}, { 1: IDLE, 2: UNCOUPLED });
    view.rerender(<Scene />);
    expect(lookOf(1)).toEqual({ ...WHOLE, height: 100 });
    expect(lookOf(2)).toEqual(APART);
  });

  it("离线只在看实际状态时画成空壳：预览、编排、搭建照样画实体，「当前位置」和控制页一样", () => {
    show({ previewing: true }, { 1: null });
    const view = render(<Scene />);
    expect(lookOf(1)).toMatchObject(WHOLE);
    show({ previewing: false });
    view.rerender(<Scene />);
    expect(lookOf(1)).toEqual({ ...HOLLOW, height: 100 });
    show({ nav: "sequences" });
    view.rerender(<Scene />);
    expect(lookOf(1)).toMatchObject(WHOLE);
    show({ liveMode: true });
    view.rerender(<Scene />);
    expect(lookOf(1)).toEqual({ ...HOLLOW, height: 100 });
    show({ nav: "devices", liveMode: false });
    view.rerender(<Scene />);
    expect(lookOf(1)).toMatchObject({ body: "solid", points: "all" });
  });

  it("调试标签：离线的画成空壳，吊点还在，能认出是哪几台电机", () => {
    show({ nav: "devices", armed: true }, { 1: null });
    render(<Scene />);
    expect(lookOf(1)).toEqual({ body: "hollow", points: "all", labels: "unbound", height: 0 });
  });

  it("预览动作时一律按整机画，结束后回到未耦合的样子", () => {
    const view = render(<Scene />);
    show({ previewing: true });
    view.rerender(<Scene />);
    expect(lookOf(2)).toEqual({ ...WHOLE, height: 700 });
    show({ previewing: false });
    view.rerender(<Scene />);
    expect(lookOf(2)).toEqual(APART);
    expect(lookOf(1)).toEqual({ ...WHOLE, height: 100 });
  });

  it("动作页编排时按整机画，打开「当前位置」和控制页一样", () => {
    show({ nav: "sequences" });
    const view = render(<Scene />);
    expect(lookOf(2)).toMatchObject(WHOLE);
    expect(scene.travel).toEqual([]);
    show({ liveMode: true });
    view.rerender(<Scene />);
    expect(lookOf(2)).toEqual(APART);
    expect(lookOf(1)).toEqual({ ...WHOLE, height: 100 });
    expect(scene.labels.get("2")).toBeNull();
  });

  it("调试标签：已耦合的收起吊点、跟着实际姿态，报警的那台露出来；离开后都回到安装位、全带编号", () => {
    show({ nav: "devices", armed: true });
    const view = render(<Scene />);
    expect(lookOf(1)).toEqual({ ...WHOLE, height: 100 });
    // 绑好的电机由带位置的牌子标序号，3D 里只给没绑的留空框
    expect(lookOf(2)).toEqual({ ...APART, labels: "unbound" });
    expect(scene.travel).toEqual([["11", null, "idle"], ["21", 21, "idle"]]);
    show({ alarmed: [11] });
    view.rerender(<Scene />);
    expect(lookOf(1)).toEqual({ body: "solid", points: ["11"], labels: "unbound", height: 100 });
    show({ armed: false });
    view.rerender(<Scene />);
    for (const id of [1, 2]) expect(lookOf(id)).toEqual({ body: "solid", points: "all", labels: "all", height: 0 });
  });

  it("工程树里选中的电机在搭建页变青，换到控制页就不再标", () => {
    show({ nav: "devices", treeFocus: { kind: "motor", id: 21 } });
    const view = render(<Scene />);
    expect(scene.configs.get("2")).toMatchObject({ selectedMotorIds: ["21"], inspectedMotorIds: [] });
    show({ nav: "control" });
    view.rerender(<Scene />);
    expect(scene.configs.get("2")!.selectedMotorIds).toEqual([]);
  });

  it("三屏里查看已耦合物体的电机：露出它的吊点，物体不会跳回安装位", () => {
    show({ nav: "devices", armed: true, isTriple: true });
    const view = render(<Scene />);
    expect(lookOf(1)).toMatchObject({ points: "none", height: 100 });
    show({ treeFocus: { kind: "motor", id: 11 } });
    view.rerender(<Scene />);
    expect(lookOf(1)).toEqual({ body: "solid", points: ["11"], labels: "unbound", height: 100 });
    // 正在看属性的画浅色圈，青色只给勾选要动的
    expect(scene.configs.get("1")).toMatchObject({ selectedMotorIds: [], inspectedMotorIds: ["11"] });
    expect(scene.configs.get("2")).toMatchObject({ selectedMotorIds: [], inspectedMotorIds: [] });
  });
});
