// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ControlledObjectSnapshot } from "./monitor-data";
import { ObjectMonitorCard } from "./object-monitor-card";

vi.mock("@/app/project/display-length-unit-provider", () => ({ useSessionDisplayLengthUnit: () => "mm" }));

const UNCOUPLED = 2;

const snapshot = (unit: string, modelStatus: number, positions: ControlledObjectSnapshot["positions"]): ControlledObjectSnapshot => ({
  descriptor: { id: 1, name: "物体", type: "mover", status: "ready", dimensions: [{ key: "h", label: "H", unit }] },
  values: {}, targets: {}, speed: 0, torquePercent: 0, temperatureC: 0, history: [], live: true, positions, modelStatus,
});

type CardProps = Parameters<typeof ObjectMonitorCard>[0];
const show = (props: Pick<CardProps, "snapshot" | "uncoupledMotors"> & { controlType: CardProps["object"]["controlType"] }) => {
  const { controlType, ...rest } = props;
  const object = {
    controlType, color: "#2286ee", modelRunDirection: 2, motionParams: { h: { minAngle: 0, maxAngle: 1000 } },
  } as unknown as CardProps["object"];
  render(<ObjectMonitorCard {...rest} object={object} isSelected={false} onSelect={vi.fn()} onShowMotors={vi.fn()} />);
  return screen.getByText("物体").closest<HTMLElement>("[aria-pressed]")!;
};

afterEach(cleanup);

describe("物体监控卡片 · 未耦合", () => {
  it("只有一台电机时直接写它在哪；没有读数写 —", () => {
    const card = show({
      controlType: "singlePointMove", snapshot: snapshot("mm", UNCOUPLED, null), uncoupledMotors: { count: 1, positions: [420] },
    });
    expect(card.textContent).toBe("物体未耦合420.0 mm1 台电机");
    cleanup();
    expect(show({
      controlType: "singlePointMove", snapshot: snapshot("mm", UNCOUPLED, null), uncoupledMotors: { count: 1, positions: [] },
    }).textContent).toBe("物体未耦合—1 台电机");
  });

  it("多台里不足两台有读数时，高低差写 —", () => {
    expect(show({
      controlType: "dualTiltFourPointSwing", snapshot: snapshot("mm", UNCOUPLED, null), uncoupledMotors: { count: 4, positions: [420] },
    }).textContent).toBe("物体未耦合高低差 —4 台电机");
  });

  it("转台没有高低：不写高低差，左边只分整条和断开", () => {
    const card = show({
      controlType: "continuousRotation", snapshot: snapshot("°", UNCOUPLED, null), uncoupledMotors: { count: 2, positions: [10, 90] },
    });
    expect(card.textContent).toBe("物体未耦合2 台电机");
    expect(card.querySelector<HTMLElement>("[data-coupling]")!.dataset.coupling).toBe("split");
    cleanup();
    const coupled = show({ controlType: "continuousRotation", snapshot: snapshot("°", 16, { h: 90, p: 0, y: 0 }) });
    expect(coupled.textContent).toBe("物体静止90.0 °— / —");
    expect(coupled.querySelector<HTMLElement>("[data-coupling]")!.dataset.coupling).toBe("whole");
  });
});
