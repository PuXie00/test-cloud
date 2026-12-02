// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { DisplayLengthUnitProvider } from "@/app/project/display-length-unit-provider";
import type { ControlledObjectSnapshot } from "../../monitor-grid/monitor-data";
import { DetailModelInfo } from "./detail-model-info";

afterEach(cleanup);

const wrap =
  (unit: "mm" | "m") =>
  ({ children }: { children: ReactNode }) =>
    createElement(DisplayLengthUnitProvider, { initialUnit: unit }, children);

const snapshot: ControlledObjectSnapshot = {
  descriptor: {
    id: 1,
    name: "Lift",
    type: "lift-truss",
    status: "ready",
    dimensions: [
      { key: "height", label: "升降/旋转", unit: "mm" },
      { key: "pitch", label: "摆动 X", unit: "°" },
    ],
  },
  values: { height: 2000, pitch: 12.5 },
  targets: { height: 2000, pitch: 12.5 },
  speed: 1500,
  torquePercent: 40,
  temperatureC: 36,
  history: [],
  live: true,
  positions: { h: 2000, p: 12.5 },
  modelStatus: 17,
};

describe("detail tab display units", () => {
  it("formats measured dimensions with the same fixed precision as the monitor table", () => {
    render(<DetailModelInfo snapshot={snapshot} />, { wrapper: wrap("m") });
    expect(screen.getByText("2.0000 m")).toBeTruthy();
    expect(screen.getByText("12.5 °")).toBeTruthy();
  });

  it("keeps a missing dimension blank and retains a measured zero", () => {
    render(<DetailModelInfo snapshot={{ ...snapshot, positions: { p: 0 } }} />, { wrapper: wrap("mm") });
    expect(screen.getByText("—")).toBeTruthy();
    expect(screen.getByText("0.0 °")).toBeTruthy();
    expect(screen.queryByText(/2000/)).toBeNull();
  });
});
