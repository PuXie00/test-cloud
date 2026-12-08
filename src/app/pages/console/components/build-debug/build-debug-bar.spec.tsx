// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DisplayLengthUnitProvider } from "@/app/project/display-length-unit-provider";
import type { DisplayLengthUnit } from "@/app/project/display-length-units";
import { BuildDebugBar } from "./build-debug-bar";

vi.mock("@/app/auth/permissions", () => ({
  usePermissions: () => ({ can: () => false }),
}));

vi.mock("@/app/pages/console/hooks/use-project-store", () => ({
  useProjectStore: () => ({ motors: [], findMotor: () => undefined }),
}));

vi.mock("./build-debug-context", () => ({
  useBuildDebug: () => ({
    primaryMotorId: 11,
    selectedMotorIds: new Set([11, 12, 13]),
    isMotorOnline: (id: number) => id !== 13,
    displayPositionOf: (id: number) => id === 11 ? 1200.3 : 300.1,
    stop: vi.fn(),
  }),
}));

const moveAbsMotor = vi.fn(async () => ({ success: true }));

const openRelativeMove = (unit: DisplayLengthUnit) => {
  render(
    <DisplayLengthUnitProvider initialUnit={unit}>
      <BuildDebugBar />
    </DisplayLengthUnitProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "位置移动" }));
  fireEvent.click(screen.getByRole("radio", { name: "相对" }));
  return within(screen.getByRole("group", { name: "相对微调" }));
};

beforeEach(() => {
  moveAbsMotor.mockClear();
  vi.stubGlobal("csocketApi", { moveAbsMotor });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("搭建调试相对移动", () => {
  it("加减快捷位移时累计待执行值，按执行后才移动在线电机", async () => {
    const presets = openRelativeMove("cm");
    const input = screen.getByRole("spinbutton", { name: "待执行位移 cm" }) as HTMLInputElement;
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "2.4" } });
    expect(presets.getAllByRole("button")).toHaveLength(12);
    fireEvent.click(presets.getByRole("button", { name: "相对位移 +0.05 cm" }));
    fireEvent.click(presets.getByRole("button", { name: "相对位移 +1 cm" }));
    fireEvent.click(presets.getByRole("button", { name: "相对位移 −0.01 cm" }));
    expect(input.value).toBe("3.44");
    expect(moveAbsMotor).not.toHaveBeenCalled();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "执行" })));
    expect(moveAbsMotor).toHaveBeenCalledTimes(1);
    expect(moveAbsMotor).toHaveBeenCalledWith([
      { deviceId: 11, rangeProtectEnable: 0, positionSign: 1, position: 1234.7 },
      { deviceId: 12, rangeProtectEnable: 0, positionSign: 1, position: 334.5 },
    ]);

    await waitFor(() => expect(screen.queryByRole("spinbutton", { name: "待执行位移 cm" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "位置移动" }));
    const nextInput = screen.getByRole("spinbutton", { name: "待执行位移 cm" }) as HTMLInputElement;
    expect(nextInput.value).toBe("0");
  });

  it("以英寸显示时仍按毫米档位累计，回车发送待执行值", async () => {
    const presets = openRelativeMove("in");
    const increase = presets.getByRole("button", { name: "相对位移 +0.004 in" });
    fireEvent.click(increase);
    fireEvent.click(increase);
    const input = screen.getByRole("spinbutton", { name: "待执行位移 in" }) as HTMLInputElement;
    expect(input.value).toBe("0.008");
    expect(moveAbsMotor).not.toHaveBeenCalled();

    await act(async () => fireEvent.keyDown(input, { key: "Enter" }));
    expect(moveAbsMotor).toHaveBeenCalledTimes(1);
    expect(moveAbsMotor).toHaveBeenCalledWith([
      { deviceId: 11, rangeProtectEnable: 0, positionSign: 1, position: 1200.5 },
      { deviceId: 12, rangeProtectEnable: 0, positionSign: 1, position: 300.3 },
    ]);
  });
});
