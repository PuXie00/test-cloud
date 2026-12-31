// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NumericInput } from "@/app/components/ics/numeric-input";
import { enableTwoFingerScroll } from "@/app/display/two-finger-scroll";

let stop: () => void;
beforeEach(() => {
  stop = enableTwoFingerScroll(window);
  // jsdom 没有指针捕获，也不算高度
  Object.assign(HTMLElement.prototype, { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn(), hasPointerCapture: () => false });
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(900);
});
afterEach(() => { stop(); cleanup(); vi.restoreAllMocks(); });

const renderPanel = (touchAction: string, hold = false) => {
  const cancelled = vi.fn();
  render(
    <>
      <div data-testid="panel" style={{ overflowY: "auto" }}>
        <button type="button" style={{ touchAction }} data-hold-to-move={hold || undefined} onPointerCancel={cancelled}>控件</button>
        <p>空白</p>
      </div>
      <p>面板外</p>
    </>,
  );
  const panel = screen.getByTestId("panel");
  panel.scrollTop = 100;
  return { cancelled, panel, control: screen.getByRole("button"), blank: screen.getByText("空白"), outside: screen.getByText("面板外") };
};

/** 两根手指先后落下 */
const press = (a: Element, b: Element) => {
  const touches = (x: number, y: number) => [a, b].map((target, i) => ({ identifier: i, target, clientX: 40 + i * 50 + x, clientY: 200 + y }));
  [a, b].forEach((target, i) => fireEvent.pointerDown(target, { pointerType: "touch", pointerId: i + 1, isPrimary: i === 0, button: 0 }));
  fireEvent.touchStart(b, { touches: touches(0, 0) });
  return {
    /** 返回浏览器还能不能自己处理这次移动 */
    move: (x: number, y: number) => fireEvent.touchMove(a, { touches: touches(x, y) }),
    end: () => fireEvent.touchEnd(a, { touches: [] }),
  };
};

it("双指上下滑滚动面板，斜一点也跟手，抬手就停", () => {
  const { panel, control, blank } = renderPanel("auto");
  const fingers = press(control, blank);
  expect(fingers.move(5, -12)).toBe(false);
  expect(fingers.move(30, -60)).toBe(false);
  expect(panel.scrollTop).toBe(160);
  fingers.move(30, -40);
  expect(panel.scrollTop).toBe(140);
  fingers.end();
  fingers.move(30, 0);
  expect(panel.scrollTop).toBe(140);
});

it("滚动位置取整时，慢慢滑也能滚，走多少滚多少", () => {
  const { panel, control, blank } = renderPanel("auto");
  let top = 100;
  Object.defineProperty(panel, "scrollTop", { get: () => top, set: (value: number) => { top = Math.round(value); } });
  const fingers = press(control, blank);
  for (let y = 0; y >= -50; y -= 0.4) fingers.move(0, y);
  fingers.move(0, -50);
  expect(top).toBe(150);
});

it("双指横着滑不滚动，交还给浏览器", () => {
  const { panel, control, blank } = renderPanel("auto");
  const fingers = press(control, blank);
  expect(fingers.move(-20, 4)).toBe(true);
  fingers.move(-20, 60);
  expect(panel.scrollTop).toBe(100);
});

it("普通按钮要真滑起来才撤掉按下，单指有自己操作的地方第二指一落就撤", () => {
  const plain = renderPanel("auto");
  const fingers = press(plain.control, plain.blank);
  expect(plain.cancelled).not.toHaveBeenCalled();
  fingers.move(0, -20);
  expect(plain.cancelled).toHaveBeenCalledOnce();
  cleanup();

  const own = renderPanel("pan-y");
  press(own.control, own.blank);
  expect(own.cancelled).toHaveBeenCalledOnce();
});

it.each([
  ["推子、滑杆", "none", false],
  ["点动键", "auto", true],
] as const)("一根手指在%s上时不滚动，也不打断它", (_, touchAction, hold) => {
  const { cancelled, panel, control, blank } = renderPanel(touchAction, hold);
  press(blank, control).move(0, -60);
  press(control, blank).move(0, -60);
  expect(panel.scrollTop).toBe(100);
  expect(cancelled).not.toHaveBeenCalled();
});

it("另一根手指在面板外，不滚动也不撤", () => {
  const { cancelled, panel, control, outside } = renderPanel("pan-y");
  press(control, outside).move(0, -60);
  expect(panel.scrollTop).toBe(100);
  expect(cancelled).not.toHaveBeenCalled();
});

it("正在拖的数值，第二根手指落下就退回原值，之后也不再改", () => {
  const onChange = vi.fn();
  const onCommit = vi.fn();
  render(
    <div style={{ overflowY: "auto" }}>
      <NumericInput aria-label="高度" value={10} step={1} onChange={onChange} onCommit={onCommit} />
    </div>,
  );
  const surface = screen.getByLabelText("高度").closest<HTMLElement>(".numeric-input-value")!;
  // jsdom 不读样式表，补上 touch-pan-y 的效果
  expect(surface.classList.contains("touch-pan-y")).toBe(true);
  surface.style.touchAction = "pan-y";
  const finger = { pointerType: "touch", pointerId: 1, isPrimary: true, button: 0, clientY: 40 };
  fireEvent.pointerDown(surface, { ...finger, clientX: 40 });
  fireEvent.pointerMove(surface, { ...finger, clientX: 100 });
  expect(surface.dataset.scrubbing).toBe("true");
  fireEvent.touchStart(surface, { touches: [0, 1].map((identifier) => ({ identifier, target: surface, clientX: 100, clientY: 40 })) });
  expect(surface.dataset.scrubbing).toBeUndefined();
  fireEvent.pointerMove(surface, { ...finger, clientX: 160 });
  fireEvent.pointerUp(surface, { ...finger, clientX: 160 });
  expect(onChange).not.toHaveBeenCalled();
  expect(onCommit).not.toHaveBeenCalled();
});
