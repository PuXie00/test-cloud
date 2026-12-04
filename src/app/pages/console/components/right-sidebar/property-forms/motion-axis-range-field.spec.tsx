// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { MOTION_DEFAULTS } from "@/app/project/configuration-rules";
import type { MotionAxisParams } from "@/app/project/configuration-types";
import { DisplayLengthUnitProvider } from "@/app/project/display-length-unit-provider";
import { STROKE_LIMITS } from "@/app/project/stroke-limits";
import { MotionAxisRangeField } from "./motion-axis-range-field";

beforeAll(() => {
  Object.defineProperties(HTMLElement.prototype, {
    setPointerCapture: { configurable: true, value: vi.fn() },
    hasPointerCapture: { configurable: true, value: vi.fn(() => true) },
    releasePointerCapture: { configurable: true, value: vi.fn() },
  });
});

afterEach(cleanup);

const LOWER = "旋转行程下限";
const UPPER = "旋转行程上限";

const RotationRange = ({ initial }: { initial: MotionAxisParams }) => {
  const [value, setValue] = useState(initial);
  return (
    <DisplayLengthUnitProvider>
      <MotionAxisRangeField
        axis="rotation"
        value={value}
        onChange={setValue}
        limits={STROKE_LIMITS.singlePointRotation.h}
      />
    </DisplayLengthUnitProvider>
  );
};

const pressValue = (label: string) => {
  const field = screen.getByLabelText(label);
  const pointer = { pointerId: 1, button: 0, clientX: 100 };
  fireEvent.pointerDown(field, pointer);
  fireEvent.pointerUp(field, pointer);
};

it("locks the rotation minimum and steps the maximum one full turn at a time", () => {
  render(<RotationRange initial={MOTION_DEFAULTS.rotation} />);
  expect(screen.getByLabelText(LOWER).textContent).toBe("0.0°");
  pressValue(LOWER);
  expect(screen.queryByRole("textbox", { name: LOWER })).toBeNull();

  fireEvent.mouseDown(screen.getByRole("button", { name: "减少" }));
  expect(screen.getByLabelText(UPPER).textContent).toBe("360.0°");
  fireEvent.mouseDown(screen.getByRole("button", { name: "增加" }));
  expect(screen.getByLabelText(UPPER).textContent).toBe("720.0°");
  fireEvent.mouseDown(screen.getByRole("button", { name: "增加" }));
  expect(screen.getByLabelText(UPPER).textContent).toBe("1080.0°");
  fireEvent.mouseDown(screen.getByRole("button", { name: "减少" }));
  expect(screen.getByLabelText(UPPER).textContent).toBe("720.0°");
});

it("applies the full-turn limits when an older rotation range is edited", () => {
  render(<RotationRange initial={{ ...MOTION_DEFAULTS.rotation, minAngle: 720, maxAngle: 950 }} />);
  expect(screen.getByLabelText(LOWER).textContent).toBe("720.0°");
  expect(screen.getByLabelText(UPPER).textContent).toBe("950.0°");

  pressValue(UPPER);
  const input = screen.getByRole("textbox", { name: UPPER });
  fireEvent.change(input, { target: { value: "400" } });
  fireEvent.blur(input);
  expect(screen.getByLabelText(LOWER).textContent).toBe("0.0°");
  expect(screen.getByLabelText(UPPER).textContent).toBe("360.0°");
});
