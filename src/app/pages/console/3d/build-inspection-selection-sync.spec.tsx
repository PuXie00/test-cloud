// @vitest-environment jsdom
import { EventEmitter } from "node:events";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SelectionManager } from "@/app/viz3d/state/SelectionManager";
import { MotorSelectionManager } from "@/app/viz3d/state/MotorSelectionManager";
import type { ReactNode } from "react";
import { SelectionProvider } from "../hooks/selection-provider";
import { useSelection } from "../hooks/use-selection";
import { useBuildInspection } from "../components/build-debug/use-build-inspection";
import { PropertySection } from "../components/right-sidebar/property-panel";
import { StructureSelectionBridge } from "./StructureSelectionBridge";
import { Viz3DMotorSelectionSync } from "./Viz3DMotorSelectionSync";
import { Viz3DSelectionSync } from "./Viz3DSelectionSync";

const events = new EventEmitter();
const objects = new SelectionManager((ids) => events.emit("selectionChange", ids));
const motors = new MotorSelectionManager((ids) => events.emit("motorSelectionChange", ids));
const engine = {
  events, setPickMode: vi.fn(), resolveSnapshotId: (id: string) => id, resolveObjectId: (id: string) => id,
  getSelection: () => objects.getSelection(), getMotorSelectionIds: () => motors.getSelection(),
  getMotorSelection: () => motors.getSelection()[0] ?? null,
  setSelection: (ids: string[]) => objects.set(ids), clearSelection: () => objects.clear(),
  setMotorSelectionIds: (ids: string[]) => { if (ids.length) objects.clear(); motors.set(ids); },
  setMotorSelection: (id: string) => { objects.clear(); motors.set([id]); }, clearMotorSelection: () => motors.clear(),
};
const display = { isTriple: true };
const debug = {
  armed: true, primaryMotorId: 90, selectedMotorIds: new Set([90]),
  isMotorSelectable: () => true, selectMotors: vi.fn(), clearSelection: vi.fn(),
};
vi.mock("@/app/display/console-displays", () => ({ useConsoleDisplays: () => display }));
vi.mock("../hooks/use-console-nav", () => ({ useConsoleNav: () => ({ activeNav: "devices" }) }));
vi.mock("@/app/pages/console/components/build-debug/build-debug-context", () => ({ useBuildDebugOptional: () => debug }));
vi.mock("./Viz3DProvider", () => ({ useViz3DContext: () => engine }));

const motor = { id: 5, plcId: 7, busNo: 0, productModel: "M" };
vi.mock("../hooks/use-project-store", () => ({ useProjectStore: () => ({
  findObject: (id: number) => ({ id, name: `物体 ${id}` }), findMotor: () => motor,
  findPlc: (id: number) => ({ id }), motors: [motor], plcs: [{ id: 7 }],
}) }));
vi.mock("../hooks/axis-motion", () => ({ useSetupEditState: () => ({ readOnly: false }) }));
vi.mock("../components/right-sidebar/project-edit-boundary", () => ({
  ProjectEditBoundary: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../components/right-sidebar/property-forms/controlled-object-form", () => ({
  ControlledObjectForm: ({ objectId }: { objectId: number }) => <p>物体配置 {objectId}</p>,
}));
vi.mock("../components/right-sidebar/property-forms/motor-form", () => ({
  MotorForm: ({ motorId }: { motorId: number }) => <p>轴配置 {motorId}</p>,
}));
vi.mock("../components/right-sidebar/property-forms/plc-form", () => ({
  PlcForm: ({ plcId }: { plcId: number }) => <p>主控配置 {plcId}</p>,
}));

const Tree = () => {
  const { treeFocus, multiSelectedMotorIds, multiSelectedIds, setTreeFocus, replaceMotorSelection, select, clearSelection } = useSelection();
  const { inspect } = useBuildInspection();
  return <>
    <button onClick={() => { select(1); setTreeFocus({ kind: "controlled-object", id: 1 }); }}>物体</button>
    <button onClick={() => { clearSelection(); setTreeFocus({ kind: "master", id: 7 }); }}>主控</button>
    <button onClick={() => inspect({ kind: "motor", id: 5 })}>查看列表轴</button>
    <button onClick={() => { replaceMotorSelection([3, 4]); setTreeFocus({ kind: "motor", id: 4 }); }}>两根轴</button>
    <output>{JSON.stringify([treeFocus, multiSelectedIds, multiSelectedMotorIds])}</output>
  </>;
};
const setup = () => render(<SelectionProvider>
  <Viz3DMotorSelectionSync /><Viz3DSelectionSync /><StructureSelectionBridge /><Tree />
</SelectionProvider>);
const selection = () => JSON.parse(screen.getByRole("status").textContent!);
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  display.isTriple = true;
  objects.clear();
  motors.clear();
  vi.clearAllMocks();
});
afterEach(cleanup);

describe("搭建 3D 属性选区", () => {
  it("原属性栏随工程树、调试列表和 3D 切换表单，关闭只清除属性选择", () => {
    render(<SelectionProvider>
      <Viz3DMotorSelectionSync /><Viz3DSelectionSync /><StructureSelectionBridge /><Tree /><PropertySection />
    </SelectionProvider>);
    click("主控");
    expect(screen.getByText("主控配置 7")).toBeTruthy();
    click("查看列表轴");
    expect(screen.getByText("轴配置 5")).toBeTruthy();
    act(() => { motors.clear(); objects.set(["1"]); });
    expect(screen.getByText("物体配置 1")).toBeTruthy();
    click("关闭属性");
    expect(screen.getByRole("region", { name: "属性" })).toBeTruthy();
    expect(selection()).toEqual([null, [], []]);
    expect(debug.clearSelection).not.toHaveBeenCalled();
    expect(debug.selectMotors).not.toHaveBeenCalled();
  });

  it("三屏即使已武装，树中从物体切到多根轴后仍保留多选，且不会改写调试目标", () => {
    setup();
    expect(engine.setPickMode).toHaveBeenCalledWith("object");
    expect(motors.getSelection()).toEqual([]);
    click("物体");
    expect(objects.getSelection()).toEqual(["1"]);
    click("两根轴");
    expect(objects.getSelection()).toEqual([]);
    expect(motors.getSelection()).toEqual(["3", "4"]);
    expect(selection()).toEqual([{ kind: "motor", id: 4 }, [], [3, 4]]);
    act(() => { events.emit("ready"); });
    expect(debug.selectMotors).not.toHaveBeenCalled();
    expect(debug.clearSelection).not.toHaveBeenCalled();
  });

  it("3D 可以从主控转到物体、查看电机并清空，右键空白仍保留主控", () => {
    setup();
    click("主控");
    act(() => objects.set(["1", "2"]));
    expect(selection()).toEqual([{ kind: "controlled-object", id: 1 }, [1, 2], []]);
    act(() => engine.setMotorSelectionIds(["5"]));
    expect(selection()).toEqual([{ kind: "motor", id: 5 }, [], [5]]);
    act(() => motors.clear());
    expect(selection()).toEqual([null, [], []]);
    click("主控");
    act(() => { events.emit("pickClick", { target: null, mode: "single", clearOnMiss: false }); });
    expect(selection()[0]).toEqual({ kind: "master", id: 7 });
    act(() => { events.emit("pickClick", { target: null, mode: "single", clearOnMiss: true }); });
    expect(selection()).toEqual([null, [], []]);
    expect(debug.selectMotors).not.toHaveBeenCalled();
    expect(debug.clearSelection).not.toHaveBeenCalled();
  });

  it("单屏已武装时仍以 3D 电机选择设置调试目标", () => {
    display.isTriple = false;
    setup();
    expect(engine.setPickMode).toHaveBeenCalledWith("motor");
    expect(motors.getSelection()).toEqual(["90"]);
    act(() => engine.setMotorSelectionIds(["5"]));
    expect(debug.selectMotors).toHaveBeenCalledWith([5], 5);
  });
});
