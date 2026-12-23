// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTouchHtmlDrag } from "@/app/pages/console/components/use-touch-html-drag";

const originalHitTest = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
const hit = vi.fn<() => Element | null>();

beforeEach(() => {
  // jsdom lacks the browser's drag payload, DragEvent constructor and layout hit test.
  vi.stubGlobal("DataTransfer", class {
    private data = new Map<string, string>();
    get types() { return [...this.data.keys()]; }
    setData(type: string, value: string) { this.data.set(type, value); }
    getData(type: string) { return this.data.get(type) ?? ""; }
  });
  vi.stubGlobal("DragEvent", class extends MouseEvent {
    readonly dataTransfer: DataTransfer | null;
    constructor(type: string, init: DragEventInit) {
      super(type, init);
      this.dataTransfer = init.dataTransfer ?? null;
    }
  });
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: hit });
});

afterEach(() => {
  cleanup();
  hit.mockReset();
  if (originalHitTest) Object.defineProperty(document, "elementFromPoint", originalHitTest);
  else Reflect.deleteProperty(document, "elementFromPoint");
  vi.unstubAllGlobals();
});

function startDrag({ inList = false, holdMs = 0, dx = 0, dy = 30 } = {}) {
  const drop = vi.fn();
  function List() {
    const start = useTouchHtmlDrag({ inList });
    return <>
      <div draggable onTouchStart={start} onDragStart={e => e.dataTransfer.setData("text/plain", "序列 A")}>
        <span>序列 A</span>
      </div>
      {["F1", "F2"].map(channel => (
        <div key={channel} onDragOver={e => e.preventDefault()}
          onDrop={e => drop(channel, e.dataTransfer.getData("text/plain"))}>{channel}</div>
      ))}
    </>;
  }
  render(<List />);
  const label = screen.getByText("序列 A");
  const point = { identifier: 1, clientX: 40, clientY: 30, target: label };
  hit.mockReturnValue(screen.getByText("F1"));
  fireEvent.touchStart(label, { touches: [point] });
  if (holdMs) vi.advanceTimersByTime(holdMs);
  const scrolls = fireEvent.touchMove(label, { touches: [{ ...point, clientX: 40 + dx, clientY: 30 + dy }] });
  const end = () => fireEvent.touchEnd(label, { changedTouches: [{ ...point, clientY: 100 }], touches: [] });
  return { drop, label, end, scrolls };
}

it("drags immediately from the label and drops its original payload on the row under the release", () => {
  const { drop, end } = startDrag();
  hit.mockReturnValue(screen.getByText("F2"));
  end();
  end();
  expect(drop.mock.calls).toEqual([["F2", "序列 A"]]);
});

it.each(["cancel", "disabled", "outside"])("clears the active drag without dropping after %s", reason => {
  const { drop, label, end } = startDrag();
  if (reason === "cancel") fireEvent.touchCancel(label);
  if (reason === "disabled") label.parentElement!.draggable = false;
  if (reason === "outside") hit.mockReturnValue(document.body);
  end();
  expect(drop).not.toHaveBeenCalled();
});

describe("可滚动列表里的行", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); });
  afterEach(() => { vi.useRealTimers(); });

  it("上下滑交给列表滚动，途经别的行也不会放下", () => {
    const { drop, label, end, scrolls } = startDrag({ inList: true });
    expect(scrolls).toBe(true);
    vi.advanceTimersByTime(400);
    expect(fireEvent.touchMove(label, { touches: [{ identifier: 1, clientX: 120, clientY: 60, target: label }] })).toBe(true);
    end();
    expect(drop).not.toHaveBeenCalled();
    expect(label.parentElement!.dataset.touchHeld).toBeUndefined();
  });

  it.each([
    ["横着拖立即拿起", { dx: 30, dy: 8 }],
    ["按住片刻后可以上下拖", { holdMs: 250 }],
  ])("%s，列表不跟着滚", (_name, gesture) => {
    const { drop, end, scrolls } = startDrag({ inList: true, ...gesture });
    expect(scrolls).toBe(false);
    end();
    expect(drop.mock.calls).toEqual([["F1", "序列 A"]]);
  });

  it("按住片刻后行亮起，没移动就松手不算拖动", () => {
    const { drop, label, end } = startDrag({ inList: true, holdMs: 250, dy: 2 });
    expect(label.parentElement!.dataset.touchHeld).toBe("");
    end();
    expect(drop).not.toHaveBeenCalled();
    expect(label.parentElement!.dataset.touchHeld).toBeUndefined();
  });

  it("系统长按菜单还没弹就松手，立即弹出一次", () => {
    const { label, end } = startDrag({ inList: true, holdMs: 500, dy: 0 });
    const openMenu = vi.fn();
    label.parentElement!.parentElement!.addEventListener("contextmenu", openMenu);
    fireEvent.contextMenu(label);
    expect(openMenu).not.toHaveBeenCalled();
    end();
    vi.advanceTimersByTime(500);
    expect(openMenu).toHaveBeenCalledOnce();
  });
});
