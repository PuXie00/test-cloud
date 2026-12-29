// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { state, setUnselectableObjectIds, setUnpickableObjects } = vi.hoisted(() => ({
  state: {
    activeNav: "control",
    objects: [
      { id: 1, controlType: "singlePointMove" },
      { id: 2, controlType: "staticProp" },
    ],
  },
  setUnselectableObjectIds: vi.fn(),
  setUnpickableObjects: vi.fn(),
}));

vi.mock("../hooks/use-console-nav", () => ({ useConsoleNav: () => ({ activeNav: state.activeNav }) }));
vi.mock("../hooks/use-project-store", () => ({ useProjectStore: () => ({ objects: state.objects }) }));
vi.mock("../hooks/use-selection", () => ({ useSelection: () => ({ setUnselectableObjectIds }) }));
vi.mock("./Viz3DProvider", () => ({ useViz3DContext: () => ({ setUnpickableObjects }) }));

import { createPoseEditStore, PoseEditStoreContext } from "../components/action-builder/pose-edit-store";
import { PlaceholderSelectionSync, placeholderIdsForNav } from "./PlaceholderSelectionSync";

afterEach(() => {
  cleanup();
  setUnselectableObjectIds.mockClear();
  setUnpickableObjects.mockClear();
});

describe("placeholder selection", () => {
  it("locks placeholders on the control and action pages only", () => {
    const objects = state.objects as Parameters<typeof placeholderIdsForNav>[1];
    expect(placeholderIdsForNav("control", objects)).toEqual([2]);
    expect(placeholderIdsForNav("sequences", objects)).toEqual([2]);
    expect(placeholderIdsForNav("devices", objects)).toEqual([]);
  });

  it("hands them to the selection state and the 3D picking", () => {
    const { rerender } = render(<PlaceholderSelectionSync />);
    expect([...setUnselectableObjectIds.mock.lastCall![0]]).toEqual([2]);
    expect(setUnpickableObjects).toHaveBeenLastCalledWith(["2"]);

    state.activeNav = "devices";
    rerender(<PlaceholderSelectionSync />);
    expect(setUnselectableObjectIds.mock.lastCall![0].size).toBe(0);
    expect(setUnpickableObjects).toHaveBeenLastCalledWith([]);
    state.activeNav = "control";
  });

  it("动作页正在调一组时，3D 里组外的点不中，时间轴上照常能选；别的页面不受影响", () => {
    const store = createPoseEditStore();
    const sync = () => (
      <PoseEditStoreContext.Provider value={store}><PlaceholderSelectionSync /></PoseEditStoreContext.Provider>
    );
    state.activeNav = "sequences";
    state.objects = [...state.objects, { id: 3, controlType: "singlePointMove" }, { id: 4, controlType: "singlePointMove" }];
    const { rerender } = render(sync());
    act(() => store.set({ focusIds: [1, 3] }));
    expect([...new Set(setUnpickableObjects.mock.lastCall![0])]).toEqual(["2", "4"]);
    expect([...setUnselectableObjectIds.mock.lastCall![0]]).toEqual([2]);
    state.activeNav = "control";
    rerender(sync());
    expect(setUnpickableObjects).toHaveBeenLastCalledWith(["2"]);
  });
});
