// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Motor } from "../config-wizard/config-wizard-types";
import { MultiMotorDriveParamsForm } from "./multi-motor-drive-params-form";

const { store } = vi.hoisted(() => ({
  store: { motors: [] as Motor[], updateMotor: vi.fn() },
}));
vi.mock("@/app/pages/console/hooks/use-project-store", () => ({ useProjectStore: () => store }));
vi.mock("@/app/project/display-length-unit-provider", () => ({ useSessionDisplayLengthUnit: () => "mm" }));
vi.mock("@/app/pages/console/hooks/motor-config", () => ({
  loadMotorModelConfig: async () => ({
    id: "SV660",
    configAttributes: [
      { id: "xUpperLimitEnable", label: "驱动器上限位开关", dataType: "enum", DefaultValue: 1 },
      { id: "xLowerLimitEnable", label: "驱动器下限位开关", dataType: "enum", DefaultValue: 1 },
    ],
    variableConfig: [],
  }),
}));

const motor = (id: number, params: Motor["params"]): Motor =>
  ({ id, axisType: 0, productModel: "SV660", params }) as Motor;
const upper = () => screen.findByRole("switch", { name: "驱动器上限位开关" });
const lower = () => screen.findByRole("switch", { name: "驱动器下限位开关" });

afterEach(() => {
  cleanup();
  store.updateMotor.mockClear();
});

describe("multi-motor limit switches", () => {
  it("uses the default for old projects, preserves explicit zero, and writes numeric values", async () => {
    store.motors = [
      motor(7, { xLowerLimitEnable: 0, weightHigh: 120 }),
      motor(8, { xUpperLimitEnable: 1, xLowerLimitEnable: "0" }),
    ];
    render(<MultiMotorDriveParamsForm motorIds={[7, 8]} />);
    const upperSwitch = await upper();
    expect(upperSwitch.getAttribute("aria-checked")).toBe("true");
    expect((await lower()).getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByText("多项不同")).toBeNull();

    fireEvent.click(upperSwitch);
    expect(store.updateMotor.mock.calls).toEqual([
      [7, { params: { xUpperLimitEnable: 0, xLowerLimitEnable: 0, weightHigh: 120 } }],
      [8, { params: { xUpperLimitEnable: 0, xLowerLimitEnable: "0" } }],
    ]);
  });

  it("indicates a mixed selection and enables all selected motors when switched on", async () => {
    store.motors = [motor(7, {}), motor(8, { xUpperLimitEnable: 0 })];
    render(<MultiMotorDriveParamsForm motorIds={[7, 8]} />);
    const control = await upper();
    expect(control.getAttribute("aria-describedby")).toBe(screen.getByText("多项不同").id);
    fireEvent.click(control);
    expect(store.updateMotor.mock.calls).toEqual([
      [7, { params: { xUpperLimitEnable: 1 } }],
      [8, { params: { xUpperLimitEnable: 1 } }],
    ]);
  });
});
