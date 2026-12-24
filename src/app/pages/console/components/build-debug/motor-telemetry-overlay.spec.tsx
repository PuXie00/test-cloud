// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MotorTagAnchor, MotorTagCell, PickArea } from "@/app/viz3d";
import { DisplayLengthUnitProvider } from "@/app/project/display-length-unit-provider";
import type { DisplayLengthUnit } from "@/app/project/display-length-units";
import type { MotorMonitorSnapshot } from "../monitor-grid/monitor-data";
import { BuildDebugContext, type BuildDebugContextValue } from "./build-debug-context";
import { MotorTelemetryOverlay } from "./motor-telemetry-overlay";

const anchor = (motorId: string, axisIndex: number, x: number): MotorTagAnchor => ({
  motorId, objectId: "5", axisIndex, label: String(axisIndex + 1), hoist: { x, y: 300 }, end: { x, y: 200 },
});
const cell = (...anchors: MotorTagAnchor[]): MotorTagCell => ({
  rect: { left: 0, top: 0, width: 800, height: 600 }, anchors,
});

const engine = {
  getMotorTagCells: vi.fn((): MotorTagCell[] => []),
  setPickAreas: vi.fn((_areas: readonly PickArea[]) => {}),
};
const runtime = vi.hoisted(() => ({ alarmed: [] as number[], snapshots: [] as unknown[] }));

vi.mock("@/app/pages/console/3d/Viz3DProvider", () => ({ useViz3DContext: () => engine }));
vi.mock("@/app/pages/console/3d/use-scene-coupling", () => ({
  useSceneCoupling: () => ({ alarmedMotorIds: new Set(runtime.alarmed) }),
}));
vi.mock("@/app/pages/console/hooks/use-controlled-objects", () => ({
  useControlledObjects: () => ({ motorSnapshots: runtime.snapshots }),
}));
vi.mock("@/app/pages/console/hooks/use-project-store", () => ({
  useProjectStore: () => ({ motors: [11, 12, 13, 14].map((id) => ({ id, axisType: id === 14 ? 1 : 0 })) }),
}));

const snapshot = (id: number, fields: Partial<MotorMonitorSnapshot> = {}) =>
  ({ id, live: true, axisStatus: 2, driveAlarmCode: 0, actualPosition: 0, ...fields });

const overlay = ({ armed = true, selected = [] as number[], inspected = null as number | null, unit = "mm" as DisplayLengthUnit } = {}) => (
  <DisplayLengthUnitProvider initialUnit={unit}>
    <BuildDebugContext.Provider value={{ armed, selectedMotorIds: new Set(selected) } as unknown as BuildDebugContextValue}>
      <MotorTelemetryOverlay inspection={{ focus: inspected === null ? null : { kind: "motor", id: inspected }, inspect: vi.fn() }} />
    </BuildDebugContext.Provider>
  </DisplayLengthUnitProvider>
);
const renderOverlay = (options?: Parameters<typeof overlay>[0]) => render(overlay(options));
const tagOf = (container: HTMLElement, id: number) => container.querySelector<HTMLElement>(`[data-motor-tag="${id}"]`);
const textsOf = (tag: HTMLElement | null) => [...(tag?.children ?? [])].map(({ textContent }) => textContent);

beforeEach(() => {
  runtime.alarmed = [];
  runtime.snapshots = [
    snapshot(11, { actualPosition: 820 }),
    snapshot(12, { axisStatus: 3, actualPosition: 1240 }),
    snapshot(13, { live: false, actualPosition: null }),
    snapshot(14, { actualPosition: 90, driveAlarmCode: 0x7500 }),
  ];
  engine.getMotorTagCells.mockReturnValue([cell(anchor("11", 0, 100), anchor("12", 1, 250), anchor("13", 2, 400), anchor("14", 3, 550))]);
  engine.setPickAreas.mockClear();
  // 只跑一帧：足够把线头位置读进来
  let frames = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames += 1;
    if (frames === 1) callback(0);
    return frames;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("调试标签里的 3D 电机牌子", () => {
  it("只写序号和位置，不写名称；在动的固定小数位，离线的写离线", () => {
    const { container } = renderOverlay();
    expect([11, 12, 13, 14].map((id) => textsOf(tagOf(container, id)))).toEqual([
      ["1", "820"], ["2", "1240.0"], ["3", "离线"], ["4", "90°"],
    ]);
  });

  it("位置随会话单位换算，旋转轴的角度不换算", () => {
    const { container } = renderOverlay({ unit: "m" });
    expect([11, 12, 14].map((id) => textsOf(tagOf(container, id))[1])).toEqual(["0.82", "1.2400", "90°"]);
  });

  it("左边管选中、右边管状态：选中的序号变青，在动绿、报警红，三屏里正在看的是浅色描边", () => {
    const { container } = renderOverlay({ selected: [11, 14], inspected: 12 });
    const classes = (id: number) => [...tagOf(container, id)!.children].map(({ className }) => className);
    expect(classes(11)[0]).toContain("bg-primary");
    expect(classes(11)[1]).toContain("text-foreground");
    expect(classes(12)[0]).not.toContain("bg-primary");
    expect(classes(12)[1]).toContain("bg-show");
    expect(classes(14)[0]).toContain("bg-primary");
    expect(classes(14)[1]).toContain("bg-destructive");
    expect(tagOf(container, 11)!.className).toContain("ring-primary");
    expect(tagOf(container, 12)!.className).toContain("ring-foreground");
    expect(tagOf(container, 13)!.className).not.toContain("ring-");
  });

  it("牌子不接指针，交给画布：单击牌子占的地方就是点这台电机，离开调试后收回", () => {
    const { container, unmount } = renderOverlay();
    expect(container.querySelector("button")).toBeNull();
    const areas = engine.setPickAreas.mock.lastCall![0];
    expect(areas.map(({ target }) => target)).toContainEqual({ kind: "motor", id: "11" });
    const { style } = tagOf(container, 11)!;
    expect(areas.find(({ target }) => target.kind === "motor" && target.id === "11")!.rect).toEqual({
      left: parseInt(style.left), top: parseInt(style.top), width: parseInt(style.width), height: parseInt(style.height),
    });
    unmount();
    expect(engine.setPickAreas).toHaveBeenLastCalledWith([]);
  });

  it("还有电机报警时离开调试，牌子留下报警的那块，但不能再点", () => {
    runtime.alarmed = [14];
    const { container, rerender } = renderOverlay();
    rerender(overlay({ armed: false }));
    expect(textsOf(tagOf(container, 14))).toEqual(["吊4"]);
    expect(engine.setPickAreas).toHaveBeenLastCalledWith([]);
  });
});

describe("控制页的 3D 电机牌子", () => {
  it("只给报警的写明是吊几，不带位置，也不能点", () => {
    runtime.alarmed = [14];
    const { container } = renderOverlay({ armed: false });
    expect([...container.querySelectorAll("[data-motor-tag]")].map((tag) => textsOf(tag as HTMLElement))).toEqual([["吊4"]]);
    expect(tagOf(container, 14)!.children[0]!.className).toContain("bg-destructive");
    expect(engine.setPickAreas).not.toHaveBeenCalled();
  });

  it("没有电机报警时什么都不画，也不逐帧取位置", () => {
    engine.getMotorTagCells.mockClear();
    const { container } = renderOverlay({ armed: false });
    expect(container.querySelector("[data-motor-tag]")).toBeNull();
    expect(engine.getMotorTagCells).not.toHaveBeenCalled();
  });
});
