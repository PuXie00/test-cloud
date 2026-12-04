// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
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

function startDrag() {
  const drop = vi.fn();
  function List() {
    const start = useTouchHtmlDrag();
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
  fireEvent.touchMove(label, { touches: [{ ...point, clientY: 60 }] });
  const end = () => fireEvent.touchEnd(label, { changedTouches: [{ ...point, clientY: 100 }], touches: [] });
  return { drop, label, end };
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
