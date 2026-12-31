// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import { TIMELINE_PAD_LEFT, msToPx } from "./timeline-data";
import { edgeScrollStepPx, EDGE_SCROLL_ZONE_PX } from "./timeline-edge-scroll";
import { TimelineEditor } from "./timeline-editor";
import { collectTimeRangeBlockIds, columnBlockIds } from "./timeline-marquee";
import { createTimelineProps, installTimelinePaneWidth } from "./timeline-test-helpers";
import { TimelineToolbar } from "./timeline-toolbar";
import {
  pxPerSecondFromZoomSlider,
  viewStartForCursorZoom,
  zoomSliderValue,
  ZOOM_SLIDER_STEPS,
} from "./timeline-view-extent";

const pose = (id: string, objectId: number, atMs: number) =>
  ({ id, kind: "pose", objectId, atMs, pose: { v1: atMs / 10, v2: 0, v3: 0 } }) as const;

const sequence: ActionSequenceConfig = {
  id: 1,
  name: "Seq",
  trajectoryMode: false,
  blocks: [pose("a0", 7, 0), pose("a2", 7, 2000), pose("a4", 7, 4000), pose("b2", 8, 2000), pose("b5", 8, 5000)],
  segments: [],
};

const mockRect = (element: Element, rect: { left: number; width: number; top?: number; height?: number }) => {
  const top = rect.top ?? 0;
  const height = rect.height ?? 120;
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue({
    x: rect.left,
    y: top,
    left: rect.left,
    top,
    width: rect.width,
    height,
    right: rect.left + rect.width,
    bottom: top + height,
    toJSON: () => ({}),
  } as DOMRect);
};

const playheadLeft = () => screen.getByTestId("timeline-playhead-line").style.left;

let restorePaneWidth: (() => void) | undefined;
beforeEach(() => {
  restorePaneWidth = installTimelinePaneWidth();
});
afterEach(() => {
  restorePaneWidth?.();
  vi.useRealTimers();
  cleanup();
});

describe("zoom around the playhead", () => {
  it("keeps the playhead where it is on screen when zooming", () => {
    const props = { ...createTimelineProps(sequence), cursorMs: 2000 };
    const { rerender } = render(<TimelineEditor {...props} />);
    expect(playheadLeft()).toBe(`${TIMELINE_PAD_LEFT + msToPx(2000, 100)}px`);
    rerender(<TimelineEditor {...props} timelinePxPerSecond={200} />);
    expect(playheadLeft()).toBe(`${TIMELINE_PAD_LEFT + msToPx(2000, 100)}px`);
    rerender(<TimelineEditor {...props} timelinePxPerSecond={50} />);
    // 往回缩时视图起点到 0 就停：游标回到按 50 px/s 的位置
    expect(playheadLeft()).toBe(`${TIMELINE_PAD_LEFT + msToPx(2000, 50)}px`);
  });

  it("puts an off-screen playhead in the middle after zooming", () => {
    const props = { ...createTimelineProps(sequence), cursorMs: 30_000 };
    const { rerender } = render(<TimelineEditor {...props} />);
    rerender(<TimelineEditor {...props} timelinePxPerSecond={50} />);
    // 800 px 宽、50 px/s：视野 15.84 s，游标放在中间
    expect(playheadLeft()).toBe(`${TIMELINE_PAD_LEFT + msToPx(7920, 50)}px`);
  });

  it("fits from zero without anchoring on the playhead", () => {
    const onTimelinePxPerSecondChange = vi.fn();
    const props = { ...createTimelineProps(sequence), cursorMs: 4000, onTimelinePxPerSecondChange };
    const { rerender } = render(<TimelineEditor {...props} />);
    rerender(<TimelineEditor {...props} fitRequestId={1} />);
    const fitted = onTimelinePxPerSecondChange.mock.calls[0]?.[0] as number;
    rerender(<TimelineEditor {...props} fitRequestId={1} timelinePxPerSecond={fitted} />);
    expect(playheadLeft()).toBe(`${TIMELINE_PAD_LEFT + msToPx(4000, fitted)}px`);
  });

  it("缩放到给定的一段并从它的开头显示，不按游标对齐", () => {
    const onTimelinePxPerSecondChange = vi.fn();
    const props = { ...createTimelineProps(sequence), cursorMs: 4000, onTimelinePxPerSecondChange };
    const { rerender } = render(<TimelineEditor {...props} />);
    const range = { id: 1, startMs: 2000, endMs: 6000 };
    rerender(<TimelineEditor {...props} focusRange={range} />);
    const focused = onTimelinePxPerSecondChange.mock.calls[0]?.[0] as number;
    expect(focused).toBeGreaterThan(props.timelinePxPerSecond);
    rerender(<TimelineEditor {...props} focusRange={range} timelinePxPerSecond={focused} />);
    expect(playheadLeft()).toBe(`${TIMELINE_PAD_LEFT + msToPx(2000, focused)}px`);
    // 同一个请求不重复缩放
    rerender(<TimelineEditor {...props} focusRange={{ ...range }} timelinePxPerSecond={focused} />);
    expect(onTimelinePxPerSecondChange).toHaveBeenCalledTimes(1);
  });

  it("computes the anchored view start", () => {
    expect(
      viewStartForCursorZoom({
        cursorMs: 3000,
        viewStartMs: 1000,
        viewportWidthPx: 808,
        previousPxPerSecond: 100,
        nextPxPerSecond: 200,
      }),
    ).toBe(2000);
    expect(
      viewStartForCursorZoom({
        cursorMs: 20_000,
        viewStartMs: 0,
        viewportWidthPx: 808,
        previousPxPerSecond: 100,
        nextPxPerSecond: 100,
      }),
    ).toBe(16_000);
  });

  it("maps the slider on a log scale over the whole zoom range", () => {
    expect(zoomSliderValue(2)).toBe(0);
    expect(zoomSliderValue(200)).toBe(ZOOM_SLIDER_STEPS);
    expect(zoomSliderValue(20)).toBe(ZOOM_SLIDER_STEPS / 2);
    expect(pxPerSecondFromZoomSlider(ZOOM_SLIDER_STEPS / 2)).toBeCloseTo(20);
    expect(pxPerSecondFromZoomSlider(-5)).toBe(2);
  });
});

describe("timeline toolbar zoom", () => {
  it("zooms with a slider and − + instead of showing the tick seconds", () => {
    const onPxPerSecondChange = vi.fn();
    render(<TimelineToolbar canDelete pxPerSecond={20} onPxPerSecondChange={onPxPerSecondChange} />);
    expect(screen.queryByTitle("自适应主刻度（秒）")).toBeNull();
    const slider = screen.getByRole("slider", { name: "时间轴缩放" });
    expect(slider.getAttribute("aria-valuenow")).toBe(String(ZOOM_SLIDER_STEPS / 2));
    fireEvent.keyDown(slider, { key: "End" });
    expect(onPxPerSecondChange).toHaveBeenLastCalledWith(200);
    fireEvent.click(screen.getByRole("button", { name: "放大时间轴" }));
    expect(onPxPerSecondChange).toHaveBeenLastCalledWith(25);
    fireEvent.click(screen.getByRole("button", { name: "缩小时间轴" }));
    expect(onPxPerSecondChange).toHaveBeenLastCalledWith(16);
  });
});

it("pans from a pose with two fingers without also dragging the pose", () => {
  const props = createTimelineProps(sequence);
  render(<TimelineEditor {...props} />);
  const pose = screen.getByRole("button", { name: /位姿 a2/ });
  const finger = { pointerId: 7, pointerType: "touch", isPrimary: true };
  fireEvent.pointerDown(pose, { ...finger, clientX: 200, button: 0 });
  const touches = (x: number) => [x, x + 40].map(clientX => ({ target: pose, clientX }));
  fireEvent.touchStart(pose, { touches: touches(200) });
  fireEvent.touchMove(pose, { touches: touches(150) });
  fireEvent.pointerMove(window, { ...finger, clientX: 150 });
  fireEvent.touchEnd(pose);
  fireEvent.pointerUp(window, finger);
  expect(playheadLeft()).toBe(`${TIMELINE_PAD_LEFT - 50}px`);
  expect(props.onPoseMove).not.toHaveBeenCalled();
});

it.each([
  ["上下滑只翻行", { dx: 12, dy: -60 }, { scrollTop: 160, left: TIMELINE_PAD_LEFT }],
  ["左右滑只挪时间", { dx: -60, dy: 12 }, { scrollTop: 100, left: TIMELINE_PAD_LEFT - 60 }],
] as const)("双指%s", (_, { dx, dy }, expected) => {
  const props = createTimelineProps(sequence);
  render(<TimelineEditor {...props} />);
  const scroll = screen.getByTestId("timeline-scroll");
  scroll.scrollTop = 100;
  const pose = screen.getByRole("button", { name: /位姿 a2/ });
  const finger = { pointerId: 7, pointerType: "touch", isPrimary: true };
  fireEvent.pointerDown(pose, { ...finger, clientX: 200, button: 0 });
  const touches = (x: number, y: number) => [x, x + 40].map(clientX => ({ target: pose, clientX, clientY: y }));
  fireEvent.touchStart(pose, { touches: touches(200, 100) });
  // 分两步走，方向在第一步就锁定
  fireEvent.touchMove(pose, { touches: touches(200 + dx / 2, 100 + dy / 2) });
  fireEvent.touchMove(pose, { touches: touches(200 + dx, 100 + dy) });
  fireEvent.touchEnd(pose);
  expect(scroll.scrollTop).toBe(expected.scrollTop);
  expect(playheadLeft()).toBe(`${expected.left}px`);
  expect(props.onPoseMove).not.toHaveBeenCalled();
});

describe("edge auto-scroll", () => {
  it("scrolls faster the further the pointer goes past an edge", () => {
    const bounds = { left: 100, right: 900 };
    expect(edgeScrollStepPx(500, bounds)).toBe(0);
    expect(edgeScrollStepPx(900 - EDGE_SCROLL_ZONE_PX, bounds)).toBe(0);
    const near = edgeScrollStepPx(895, bounds);
    const far = edgeScrollStepPx(960, bounds);
    expect(near).toBeGreaterThan(0);
    expect(far).toBeGreaterThan(near);
    expect(edgeScrollStepPx(90, bounds)).toBeLessThan(0);
  });

  it("scrolls the view while the playhead is dragged past the right edge", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
    const onCursorChange = vi.fn();
    render(<TimelineEditor {...createTimelineProps(sequence)} onCursorChange={onCursorChange} snapEnabled={false} />);
    const scroll = screen.getByTestId("timeline-scroll");
    mockRect(scroll, { left: 0, width: 800 });
    const pose = screen.getByRole("button", { name: /位姿 a2/ });
    expect(pose.style.left).toBe(`${msToPx(2000, 100)}px`);
    fireEvent.pointerDown(screen.getByRole("slider", { name: "播放游标" }), { clientX: 200, button: 0 });
    fireEvent.pointerMove(window, { clientX: 900 });
    // 游标停在右边上
    expect(onCursorChange).toHaveBeenLastCalledWith(7900);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    fireEvent.pointerUp(window);
    const shiftedPx = msToPx(2000, 100) - Number.parseFloat(pose.style.left);
    expect(shiftedPx).toBeGreaterThan(0);
    const lastCursor = onCursorChange.mock.calls.at(-1)?.[0] as number;
    expect(lastCursor).toBeGreaterThan(7900);
    // 松手后不再滚
    const leftAfterUp = pose.style.left;
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(pose.style.left).toBe(leftAfterUp);
  });

  it("keeps a dragged pose under the pointer while the view scrolls", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"] });
    const onPoseMove = vi.fn();
    render(<TimelineEditor {...createTimelineProps(sequence)} onPoseMove={onPoseMove} snapEnabled={false} />);
    mockRect(screen.getByTestId("timeline-scroll"), { left: 0, width: 800 });
    const pose = screen.getByRole("button", { name: /位姿 a4/ });
    fireEvent.pointerDown(pose, { clientX: 400, button: 0 });
    fireEvent.pointerMove(window, { clientX: 790 });
    expect(onPoseMove).toHaveBeenLastCalledWith("a4", 7900);
    act(() => {
      vi.advanceTimersByTime(100);
    });
    fireEvent.pointerUp(window);
    expect(onPoseMove.mock.calls.at(-1)?.[1]).toBeGreaterThan(7900);
  });
});

describe("标尺上的时刻", () => {
  it("lists the poses at a time and in a range", () => {
    expect(columnBlockIds(sequence, 2000)).toEqual(["a2", "b2"]);
    expect(collectTimeRangeBlockIds(sequence, { startMs: 4500, endMs: 1500 })).toEqual(["a2", "a4", "b2"]);
  });

  const moment = (name: string) => screen.getByRole("button", { name: `时刻 ${name}` });
  const renderPicking = (props: Partial<Parameters<typeof TimelineEditor>[0]> = {}) => {
    const onPick = vi.fn();
    render(<TimelineEditor {...createTimelineProps(sequence)} onPick={onPick} snapEnabled={false} {...props} />);
    return onPick;
  };

  it("没选模型时点一下是这一下的全部，游标停在最后一台到的时候；相隔一秒内的算一下", () => {
    const onPick = renderPicking();
    fireEvent.click(moment("2.0 s"));
    expect(onPick).toHaveBeenLastCalledWith({
      objectIds: [7, 8], blockIds: ["a2", "b2"], cursorMs: 2000, focusIds: null, shared: null,
    });
    fireEvent.click(moment("4.0–5.0 s"));
    expect(onPick).toHaveBeenLastCalledWith(expect.objectContaining({ blockIds: ["a4", "b5"], cursorMs: 5000 }));
  });

  it("选着模型时只画它们的时刻，点了也只换时刻", () => {
    const onPick = renderPicking({ selectedObjectIds: [8] });
    expect(screen.getAllByTestId("timeline-ruler-moment").map((item) => item.getAttribute("data-at-ms"))).toEqual(["2000", "5000"]);
    fireEvent.click(moment("5.0 s"));
    expect(onPick).toHaveBeenLastCalledWith({ objectIds: [8], blockIds: ["b5"], cursorMs: 5000, shared: null });
  });

  it("选着的亮起来；Ctrl 点加上，已经选着的再点去掉", () => {
    const onPick = renderPicking({ selection: { kind: "multi-block", blockIds: ["a2", "b2"] } });
    expect(moment("2.0 s").getAttribute("aria-pressed")).toBe("true");
    expect(moment("0.0 s").getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(moment("0.0 s"), { ctrlKey: true });
    expect(onPick).toHaveBeenLastCalledWith({ objectIds: [7, 8], blockIds: ["a2", "b2", "a0"] });
    fireEvent.click(moment("2.0 s"), { ctrlKey: true });
    expect(onPick).toHaveBeenLastCalledWith({ objectIds: [], blockIds: [] });
  });

  it("拖一下整批挪：没选着的先选中，拖完补的 click 不算点", () => {
    const onBlocksShift = vi.fn();
    const onBlocksShiftEnd = vi.fn();
    const onPick = renderPicking({ onBlocksShift, onBlocksShiftEnd });
    fireEvent.pointerDown(moment("2.0 s"), { clientX: 208, button: 0 });
    fireEvent.pointerMove(window, { clientX: 258 });
    fireEvent.pointerUp(window);
    fireEvent.click(moment("2.0 s"));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ blockIds: ["a2", "b2"] }));
    expect(onBlocksShift).toHaveBeenLastCalledWith(["a2", "b2"], 500);
    expect(onBlocksShiftEnd).toHaveBeenCalledTimes(1);
  });

  it("全程：选着的模型从头到尾，没选就是全部", () => {
    const onPick = renderPicking({ selectedObjectIds: [7] });
    fireEvent.click(screen.getByRole("button", { name: "全程" }));
    expect(onPick).toHaveBeenLastCalledWith({ objectIds: [7], blockIds: ["a0", "a2", "a4"] });
    cleanup();
    const pickAll = renderPicking({ selection: { kind: "multi-block", blockIds: ["a0", "a2", "a4", "b2", "b5"] } });
    const whole = screen.getByRole("button", { name: "全程" });
    expect(whole.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(whole);
    expect(pickAll).toHaveBeenLastCalledWith({ objectIds: [7, 8], blockIds: ["a0", "a2", "a4", "b2", "b5"] });
  });
});

describe("column selection", () => {
  it("selects the column of a double-clicked pose", () => {
    const onSelectionChange = vi.fn();
    render(<TimelineEditor {...createTimelineProps(sequence, onSelectionChange)} />);
    fireEvent.doubleClick(screen.getByRole("button", { name: /位姿 b2/ }));
    expect(onSelectionChange).toHaveBeenLastCalledWith({ kind: "multi-block", blockIds: ["a2", "b2"] }, "replace");
  });

  it("selects every object's blocks in a Shift-dragged ruler range", () => {
    const onSelectionChange = vi.fn();
    const onCursorChange = vi.fn();
    render(
      <TimelineEditor
        {...createTimelineProps(sequence, onSelectionChange)}
        onCursorChange={onCursorChange}
      />,
    );
    const ruler = screen.getByRole("slider", { name: "时间标尺（秒）" });
    mockRect(ruler, { left: 0, width: 2000, height: 32 });
    fireEvent.pointerDown(ruler, { clientX: 150, button: 0, shiftKey: true });
    fireEvent.pointerMove(window, { clientX: 450 });
    expect(screen.getByTestId("timeline-ruler-range")).toBeTruthy();
    fireEvent.pointerUp(window);
    expect(onSelectionChange).toHaveBeenCalledWith(
      { kind: "multi-block", blockIds: ["a2", "a4", "b2"] },
      "replace",
    );
    expect(onCursorChange).not.toHaveBeenCalled();
    expect(screen.queryByTestId("timeline-ruler-range")).toBeNull();
  });
});

describe("scale handle", () => {
  it("frames two selected segments and scales them by dragging the right edge", () => {
    const onScaleSelection = vi.fn();
    const onScaleSelectionEnd = vi.fn();
    const props = {
      ...createTimelineProps(sequence),
      selection: { kind: "multi-block" as const, blockIds: ["a0", "a2", "a4", "b2", "b5"] },
      snapEnabled: false,
      onScaleSelection,
      onScaleSelectionEnd,
    };
    render(<TimelineEditor {...props} />);
    const frame = screen.getByTestId("timeline-scale-frame");
    expect(frame.style.left).toBe(`${TIMELINE_PAD_LEFT}px`);
    expect(frame.style.width).toBe(`${msToPx(5000, 100)}px`);
    const handle = screen.getByRole("slider", { name: "整体缩放选中的区间" });
    fireEvent.pointerDown(handle, { clientX: 508, button: 0 });
    fireEvent.pointerMove(window, { clientX: 608 });
    expect(onScaleSelection).toHaveBeenLastCalledWith(["a0", "a2", "a4", "b2", "b5"], 6000);
    expect(screen.getByTestId("timeline-scale-readout").textContent).toContain("5.0 s → 5.0 s");
    fireEvent.pointerUp(window);
    expect(onScaleSelectionEnd).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("timeline-scale-readout")).toBeNull();
  });

  it("has no frame for a single segment or without the scale handler", () => {
    const one = { kind: "multi-block" as const, blockIds: ["a0", "a2"] };
    const { rerender } = render(
      <TimelineEditor {...createTimelineProps(sequence)} selection={one} onScaleSelection={vi.fn()} />,
    );
    expect(screen.queryByTestId("timeline-scale-frame")).toBeNull();
    rerender(
      <TimelineEditor
        {...createTimelineProps(sequence)}
        selection={{ kind: "multi-block", blockIds: ["a0", "a2", "a4"] }}
      />,
    );
    expect(screen.queryByTestId("timeline-scale-frame")).toBeNull();
  });
});
