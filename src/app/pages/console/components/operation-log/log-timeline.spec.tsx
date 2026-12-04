// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LogTimeline } from "./log-timeline";

afterEach(cleanup);

function renderTimeline() {
  const onCursorChange = vi.fn();
  const onViewChange = vi.fn();
  render(<LogTimeline
    records={[]} view={{ start: 0, end: 8000 }} maxSpan={16000} cursor={null}
    selectedId={null} highlight={null} onFit={vi.fn()} onSelect={vi.fn()}
    onCursorChange={onCursorChange} onViewChange={onViewChange}
  />);
  const ruler = screen.getByRole("slider", { name: "游标时刻" });
  vi.spyOn(ruler.parentElement!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 100));
  return { ruler, lanes: ruler.previousElementSibling!, onCursorChange, onViewChange };
}

const finger = (pointerId: number, clientX: number) => ({
  pointerId, clientX, pointerType: "touch", isPrimary: pointerId === 1, button: 0,
});

it("拖游标时，第二指按下、移动、抬起或取消都不影响第一指", () => {
  const { ruler, onCursorChange } = renderTimeline();
  fireEvent.pointerDown(ruler, finger(1, 100));
  fireEvent.pointerDown(ruler, finger(2, 500));
  fireEvent.pointerMove(ruler, finger(2, 600));
  fireEvent.pointerUp(ruler, finger(2, 600));
  fireEvent.pointerCancel(ruler, finger(2, 600));
  fireEvent.lostPointerCapture(ruler, finger(2, 600));
  fireEvent.pointerMove(ruler, finger(1, 200));
  fireEvent.pointerUp(ruler, finger(1, 200));
  fireEvent.pointerMove(ruler, finger(1, 300));
  expect(onCursorChange.mock.calls).toEqual([[1000], [2000]]);
});

it.each(["pointerCancel", "lostPointerCapture"] as const)("平移只接受原指针，%s 后鼠标可重新平移", (end) => {
  const { ruler, lanes, onCursorChange, onViewChange } = renderTimeline();
  fireEvent.pointerDown(lanes, finger(1, 100));
  fireEvent.pointerDown(ruler, finger(2, 500));
  fireEvent.pointerMove(ruler, finger(2, 600));
  fireEvent.pointerUp(ruler, finger(2, 600));
  fireEvent.pointerMove(lanes, finger(1, 200));
  fireEvent[end](lanes, finger(1, 200));
  fireEvent.pointerMove(lanes, finger(1, 250));
  const mouse = { pointerType: "mouse", pointerId: 3, isPrimary: true, button: 0 };
  fireEvent.pointerDown(lanes, { ...mouse, clientX: 400 });
  fireEvent.pointerMove(lanes, { ...mouse, clientX: 200 });
  fireEvent.pointerUp(lanes, { ...mouse, clientX: 200 });
  expect(onCursorChange).not.toHaveBeenCalled();
  expect(onViewChange.mock.calls).toEqual([[{ start: -1000, end: 7000 }], [{ start: 2000, end: 10000 }]]);
});
