// @vitest-environment jsdom
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolMode, Viz3DEventMap } from "@/app/viz3d";
import { Emitter } from "@/app/viz3d/events";
import { coupledSetupLock, CoupledSetupLockContext } from "../hooks/coupled-setup-lock";
import { Viz3DConsoleNavSync } from "./Viz3DConsoleNavSync";
import { Viz3DTransformSync } from "./Viz3DTransformSync";
import { useSceneBuildActions } from "./use-scene-build-actions";

let mode: ToolMode;
let selection: number[];
let activeNav: string;
let debugging: boolean;
let readOnly: boolean;
const engine = {
  events: new Emitter<Viz3DEventMap>(),
  getSelection: () => selection.map(String),
  getMode: () => mode,
  setMode: vi.fn((next: ToolMode) => { mode = next; }),
  setSceneEditEnabled: vi.fn(),
  abortTransformDrag: vi.fn(() => engine.events.emit("transformCancel", undefined)),
  align: vi.fn(() => []),
  distribute: vi.fn(() => []),
  setTransformCenter: vi.fn(),
};
const project = {
  currentProject: { id: "p" },
  documentRevision: { value: 0 },
  beginTrackedEdit: vi.fn(() => true),
  commitTrackedEdit: vi.fn(),
  cancelTrackedEdit: vi.fn(),
};
const store = { updateObject: vi.fn(), updateObjectsBatch: vi.fn(), findObject: vi.fn() };
vi.mock("./Viz3DProvider", () => ({ useViz3DContext: () => engine }));
vi.mock("../hooks/use-project-store", () => ({ useProjectStore: () => store }));
vi.mock("../hooks/axis-motion", () => ({ useSetupEditState: () => ({ readOnly }) }));
vi.mock("../hooks/use-console-nav", () => ({ useConsoleNav: () => ({ activeNav }) }));
vi.mock("../hooks/use-selection", () => ({ useSelection: () => ({ multiSelectedIds: selection }) }));
vi.mock("../components/build-debug/build-debug-context", () => ({ useBuildDebugOptional: () => ({ armed: debugging }) }));
vi.mock("@/app/project/use-project", () => ({ useProject: () => project }));

const scene = (ids: number[]) => (
  <CoupledSetupLockContext.Provider value={coupledSetupLock(new Set(ids), [])}>
    <Viz3DConsoleNavSync />
    <Viz3DTransformSync />
  </CoupledSetupLockContext.Provider>
);
const pose = (id: string) => ({
  id, position: { x: 1, y: 2, z: 3 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 },
});

beforeEach(() => {
  vi.clearAllMocks();
  mode = "translate";
  activeNav = "devices";
  debugging = false;
  readOnly = false;
  selection = [1, 2];
});
afterEach(cleanup);

describe("搭建视口的默认工具", () => {
  it("调试标签用选择工具，其他标签默认平移，换标签前手动选的工具不被打断", () => {
    const view = render(scene([]));
    expect(mode).toBe("translate");
    mode = "rotate";
    selection = [1];
    view.rerender(scene([]));
    expect(mode).toBe("rotate");
    debugging = true;
    view.rerender(scene([]));
    expect(mode).toBe("select");
    debugging = false;
    view.rerender(scene([]));
    expect(mode).toBe("translate");
  });

  it("只读或离开搭建页时只能选择，恢复后回到平移", () => {
    const view = render(scene([]));
    readOnly = true;
    view.rerender(scene([]));
    expect(mode).toBe("select");
    readOnly = false;
    view.rerender(scene([]));
    expect(mode).toBe("translate");
    activeNav = "control";
    view.rerender(scene([]));
    expect(mode).toBe("select");
  });

  it("进来时选中的就是耦合物体：先用选择，改选未耦合的再给平移", () => {
    const view = render(scene([2]));
    expect(mode).toBe("select");
    selection = [1];
    view.rerender(scene([2]));
    expect(mode).toBe("translate");
  });
});

describe("搭建视口的耦合限制", () => {
  it("拖动中耦合会还原整批并保留选区，改选未耦合物体可继续编辑", () => {
    const view = render(scene([]));
    act(() => engine.events.emit("transformStart", { id: "1" }));
    view.rerender(scene([2]));
    expect(engine.abortTransformDrag).toHaveBeenCalledWith(true);
    expect(project.cancelTrackedEdit).toHaveBeenCalledOnce();
    expect(mode).toBe("select");
    expect(selection).toEqual([1, 2]);
    act(() => engine.events.emit("transformEndBatch", [pose("1"), pose("2")]));
    expect(store.updateObjectsBatch).not.toHaveBeenCalled();
    selection = [1];
    view.rerender(scene([2]));
    expect(engine.setSceneEditEnabled).toHaveBeenLastCalledWith(true);
    expect(mode).toBe("translate");
    act(() => {
      engine.events.emit("transformStart", { id: "1" });
      engine.events.emit("transformEnd", pose("1"));
    });
    expect(store.updateObject).toHaveBeenCalledOnce();
    expect(project.commitTrackedEdit).toHaveBeenCalledOnce();
  });

  it("耦合中保留测量，解耦后恢复工具，动作页不随耦合变化重设模式", () => {
    const view = render(scene([]));
    mode = "measure";
    view.rerender(scene([2]));
    expect(engine.setSceneEditEnabled).toHaveBeenLastCalledWith(false);
    expect(mode).toBe("measure");
    view.rerender(scene([]));
    expect(engine.setSceneEditEnabled).toHaveBeenLastCalledWith(true);
    activeNav = "sequences";
    view.rerender(scene([]));
    engine.setMode.mockClear();
    view.rerender(scene([1]));
    expect(engine.setMode).not.toHaveBeenCalled();
  });

  it("实际选区含耦合物体时，排列和设置中心不会提前改动渲染节点", () => {
    const { result } = renderHook(() => useSceneBuildActions(), {
      wrapper: ({ children }) => (
        <CoupledSetupLockContext.Provider value={coupledSetupLock(new Set([2]), [])}>
          {children}
        </CoupledSetupLockContext.Provider>
      ),
    });
    selection = [1, 2, 3];
    result.current.alignSelection("x", "center");
    result.current.distributeSelection("y");
    result.current.setTransformCenter("2", "top");
    expect(engine.align).not.toHaveBeenCalled();
    expect(engine.distribute).not.toHaveBeenCalled();
    expect(engine.setTransformCenter).not.toHaveBeenCalled();
    selection = [1, 3];
    result.current.alignSelection("x", "center");
    expect(engine.align).toHaveBeenCalledWith(["1", "3"], "x", "center");
  });
});
