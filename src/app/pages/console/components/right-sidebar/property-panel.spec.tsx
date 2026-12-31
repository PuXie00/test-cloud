// @vitest-environment jsdom
import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { coupledSetupLock, CoupledSetupLockContext } from "../../hooks/coupled-setup-lock";
import { PropertySection } from "./property-panel";

const motors = [{ id: 12, controlledObjectId: 1 }, { id: 13, controlledObjectId: 2 }];
let globalLock = false;
let selected: number[] = [];
let selectedMotors: number[] = [];
vi.mock("../../hooks/axis-motion", () => ({
  useSetupEditState: () => ({ readOnly: globalLock, reason: globalLock ? "轴运动中" : null }),
}));
vi.mock("../../hooks/use-selection", () => ({
  useSelection: () => ({ treeFocus: null, multiSelectedIds: selected, multiSelectedMotorIds: selectedMotors }),
}));
vi.mock("../../hooks/use-project-store", () => ({
  useProjectStore: () => ({
    motors, plcs: [], findObject: (id: number) => ({ id, name: String(id) }),
    findMotor: (id: number) => motors.find(motor => motor.id === id),
  }),
}));
vi.mock("../../hooks/motor-mid", () => ({ formatMotorDisplayName: () => "电机" }));
vi.mock("./project-edit-boundary", () => ({ ProjectEditBoundary: ({ children }: { children: ReactNode }) => children }));
vi.mock("./property-forms/controlled-object-form", () => ({ ControlledObjectForm: () => <input /> }));
vi.mock("./property-forms/motor-form", () => ({ MotorForm: () => <input /> }));
vi.mock("./property-forms/multi-motor-drive-params-form", () => ({ MultiMotorDriveParamsForm: () => <input /> }));
vi.mock("./property-forms/plc-form", () => ({ PlcForm: () => null }));
vi.mock("./multi-select-summary-panel", () => ({ MultiSelectSummaryPanel: () => <input /> }));

afterEach(() => {
  cleanup();
  globalLock = false;
});

const panel = (ids: number[]) => (
  <CoupledSetupLockContext.Provider value={coupledSetupLock(new Set(ids), motors)}>
    <PropertySection />
  </CoupledSetupLockContext.Provider>
);

it.each([
  { objects: [1], axes: [] },
  { objects: [2, 1], axes: [] },
  { objects: [], axes: [12] },
  { objects: [], axes: [13, 12] },
])("物体及所属电机的单选、混选叠加全局只读，解耦后恢复 $objects $axes", ({ objects, axes }) => {
  selected = objects;
  selectedMotors = axes;
  const view = render(panel([1]));
  const input = screen.getByRole("textbox");
  expect(input.matches(":disabled")).toBe(true);
  expect(screen.getByText(/耦合/).classList.contains("text-warning")).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "关闭属性" }).disabled).toBe(false);
  globalLock = true;
  view.rerender(panel([]));
  expect(input.matches(":disabled")).toBe(true);
  expect(screen.getByText("轴运动中")).toBeTruthy();
  globalLock = false;
  view.rerender(panel([3]));
  expect(input.matches(":disabled")).toBe(false);
  expect(screen.getByRole("textbox")).toBe(input);
});
