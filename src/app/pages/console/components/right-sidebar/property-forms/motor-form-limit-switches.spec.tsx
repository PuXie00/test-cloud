// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { ReadOnlyScope } from "@/app/components/ics/read-only-scope";
import type { Motor } from "../config-wizard/config-wizard-types";
import { MotorForm } from "./motor-form";

const upper = "驱动器上限位开关";
const lower = "驱动器下限位开关";
const motor: Motor = {
  id: 12, plcId: 1, axisType: 0, busNo: 0, productModel: "SV660", nodeAddress: null,
  selected: true, controlledObjectId: null, axisKey: null, params: {},
};
const updateMotor = vi.fn((_id: number, patch: Partial<Motor>) => Object.assign(motor, patch));
vi.mock("@/app/pages/console/hooks/use-project-store", () => ({
  useProjectStore: () => ({
    findMotor: () => motor, findPlc: () => undefined, objects: [], motors: [motor], plcs: [], updateMotor,
  }),
}));
vi.mock("@/app/pages/console/hooks/use-confirmed-binding", () => ({ useConfirmedBinding: () => ({}) }));
vi.mock("@/app/project/display-length-unit-provider", () => ({ useSessionDisplayLengthUnit: () => "mm" }));
vi.mock("@/app/pages/console/hooks/motor-config", () => ({
  resolveMotorModelName: (id: string) => id,
  loadMotorModelConfig: async (id: string) => ({
    id, variableConfig: [], configAttributes: [
      { id: "xUpperLimitEnable", label: upper, dataType: "enum", DefaultValue: 1 },
      { id: "xLowerLimitEnable", label: lower, dataType: "enum", DefaultValue: 1 },
    ],
  }),
}));

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  motor.params = { xLowerLimitEnable: 0, workingStroke: 1200 };
  updateMotor.mockClear();
});
afterEach(cleanup);

async function openDriveParameters(readOnly = false) {
  await act(async () => {
    render(<ReadOnlyScope readOnly={readOnly}><MotorForm motorId={motor.id} /></ReadOnlyScope>);
  });
  fireEvent.click(screen.getByRole("button", { name: "驱动参数" }));
}

it("shows legacy missing limits as enabled and stores both switch values as numeric drive parameters", async () => {
  await openDriveParameters();
  const high = screen.getByRole("switch", { name: upper });
  const low = screen.getByRole("switch", { name: lower });
  expect(high.getAttribute("aria-checked")).toBe("true");
  expect(low.getAttribute("aria-checked")).toBe("false");
  expect(updateMotor).not.toHaveBeenCalled();
  fireEvent.click(high);
  expect(motor.params).toMatchObject({ xUpperLimitEnable: 0, xLowerLimitEnable: 0, workingStroke: 1200 });
  fireEvent.click(high);
  expect(motor.params).toMatchObject({ xUpperLimitEnable: 1, xLowerLimitEnable: 0 });
  fireEvent.click(low);
  expect(motor.params).toMatchObject({ xUpperLimitEnable: 1, xLowerLimitEnable: 1 });
});

it("shows the current limit switch states inside the read-only property panel", async () => {
  await openDriveParameters(true);
  const high = screen.getByRole("switch", { name: upper });
  expect(high.matches(":disabled")).toBe(true);
  expect(screen.getByRole("switch", { name: lower }).matches(":disabled")).toBe(true);
  act(() => high.click());
  expect(updateMotor).not.toHaveBeenCalled();
});
