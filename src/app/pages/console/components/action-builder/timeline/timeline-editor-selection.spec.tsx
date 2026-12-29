// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { panel } from "@/app/panel/panel-events";
import { buildSequenceRefBlock } from "@/app/project/action-sequence/sequence-ref";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import { TIMELINE_PAD_LEFT } from "./timeline-data";
import { TimelineEditor } from "./timeline-editor";
import { createTimelineProps, installTimelinePaneWidth } from "./timeline-test-helpers";

const sequence: ActionSequenceConfig = {
  id: 1,
  name: "Seq",
  trajectoryMode: false,
  blocks: [
    { id: "a1", kind: "pose", objectId: 7, atMs: 2000, pose: { v1: 1000, v2: 0, v3: 0 } },
    { id: "a2", kind: "pose", objectId: 7, atMs: 4000, pose: { v1: 2000, v2: 0, v3: 0 } },
    { id: "b1", kind: "pose", objectId: 8, atMs: 2000, pose: { v1: 0, v2: 0, v3: 0 } },
  ],
  segments: [],
};

const mockRect = (element: Element, rect: { left: number; top: number; width: number; height: number }) => {
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue({
    x: rect.left,
    y: rect.top,
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    toJSON() {
      return {};
    },
  } as DOMRect);
};

let restorePaneWidth: (() => void) | undefined;
beforeEach(() => {
  restorePaneWidth = installTimelinePaneWidth();
});
afterEach(() => {
  restorePaneWidth?.();
  cleanup();
});

describe("timeline object list", () => {
  it("shows the shared object selection and reports clicks with the row order", () => {
    const onObjectClick = vi.fn();
    render(
      <TimelineEditor
        {...createTimelineProps(sequence)}
        selectedObjectIds={[8]}
        onObjectClick={onObjectClick}
      />,
    );
    const row7 = screen.getByRole("button", { name: "模型 7" });
    const row8 = screen.getByRole("button", { name: "模型 8" });
    expect(row7.getAttribute("aria-pressed")).toBe("false");
    expect(row8.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(row7, { ctrlKey: true });
    expect(onObjectClick).toHaveBeenCalledWith(7, expect.objectContaining({ ctrlKey: true }), [7, 8]);
  });

  it.each(["ctrlKey", "metaKey"] as const)("adds non-adjacent poses and object rows with %s, and replaces them on a plain tap", (modifier) => {
    const onSelectionChange = vi.fn();
    const onObjectClick = vi.fn();
    render(<TimelineEditor {...createTimelineProps(sequence, onSelectionChange)}
      selection={{ kind: "block", blockId: "a1" }} onObjectClick={onObjectClick} />);
    const pose = screen.getByRole("button", { name: /位姿 b1/ });
    expect(screen.queryByRole("button", { name: "时间轴多选" })).toBeNull();
    fireEvent.click(pose, { [modifier]: true });
    expect(onSelectionChange).toHaveBeenLastCalledWith({ kind: "multi-block", blockIds: ["a1", "b1"] }, "add");
    fireEvent.click(screen.getByRole("button", { name: "模型 8" }), { [modifier]: true });
    expect(onObjectClick).toHaveBeenCalledWith(8, expect.objectContaining({ [modifier]: true }), [7, 8]);
    fireEvent.click(pose);
    expect(onSelectionChange).toHaveBeenLastCalledWith({ kind: "block", blockId: "b1" }, "replace");
  });

  it("reserves a vertical touch drag for a marquee only while a modifier is held in this window", () => {
    render(<TimelineEditor {...createTimelineProps(sequence)} />);
    const tracks = screen.getByTestId("timeline-tracks");
    expect(tracks.classList.contains("touch-pan-y")).toBe(true);
    fireEvent.keyDown(window, { key: "Control", ctrlKey: true });
    expect(tracks.classList.contains("touch-none")).toBe(true);
    fireEvent.keyUp(window, { key: "Control" });
    expect(tracks.classList.contains("touch-pan-y")).toBe(true);
    fireEvent.keyDown(window, { key: "Shift", shiftKey: true });
    expect(tracks.classList.contains("touch-none")).toBe(true);
    fireEvent.blur(window);
    expect(tracks.classList.contains("touch-pan-y")).toBe(true);
  });

  it("adds a touched pose or boxed track row with the physical Select key and no browser modifiers", () => {
    const held = vi.spyOn(panel, "isSelectHeld").mockReturnValue(true);
    try {
      const props = createTimelineProps(sequence);
      const editor = <TimelineEditor {...props} selection={{ kind: "block", blockId: "a2" }} />;
      const { rerender } = render(editor);
      fireEvent.click(screen.getByRole("button", { name: /位姿 a1/ }));
      expect(props.onSelectionChange).toHaveBeenLastCalledWith({ kind: "multi-block", blockIds: ["a2", "a1"] }, "add");
      const tracks = screen.getByTestId("timeline-tracks");
      expect(tracks.classList.contains("touch-none")).toBe(true);
      mockRect(screen.getByTestId("timeline-scroll"), { left: 0, top: 0, width: 800, height: 200 });
      mockRect(tracks, { left: TIMELINE_PAD_LEFT, top: 32, width: 800, height: 160 });
      const finger = { pointerType: "touch", pointerId: 4, button: 0, isPrimary: true };
      fireEvent.pointerDown(tracks, { ...finger, clientX: 185, clientY: 72 });
      fireEvent.pointerMove(window, { ...finger, clientX: 235, clientY: 84 });
      fireEvent.pointerUp(window, { ...finger, clientX: 235, clientY: 84 });
      expect(props.onSelectionChange).toHaveBeenLastCalledWith({ kind: "multi-block", blockIds: ["a2", "b1"] }, "add");
      held.mockReturnValue(false);
      rerender(<TimelineEditor {...props} selection={{ kind: "block", blockId: "a2" }} />);
      expect(tracks.classList.contains("touch-pan-y")).toBe(true);
      fireEvent.click(screen.getByRole("button", { name: /位姿 a1/ }));
      expect(props.onSelectionChange).toHaveBeenLastCalledWith({ kind: "block", blockId: "a1" }, "replace");
    } finally {
      held.mockRestore();
    }
  });

  it("discards a cancelled touch marquee before the next tap", () => {
    const onSelectionChange = vi.fn();
    render(<TimelineEditor {...createTimelineProps(sequence, onSelectionChange)} />);
    const tracks = screen.getByTestId("timeline-tracks");
    const finger = { pointerId: 3, pointerType: "touch", isPrimary: true };
    fireEvent.pointerDown(tracks, { ...finger, button: 0, clientX: 30, clientY: 40 });
    fireEvent.pointerMove(window, { ...finger, clientX: 150, clientY: 60 });
    expect(tracks.querySelector(".z-40")).not.toBeNull();
    fireEvent.pointerCancel(window, finger);
    expect(tracks.querySelector(".z-40")).toBeNull();
    fireEvent.pointerUp(window, { ...finger, clientX: 150, clientY: 60 });
    expect(onSelectionChange).not.toHaveBeenCalled();
  });

  it("tracks the finger that started the pose drag until that finger lifts", () => {
    const onPoseMove = vi.fn();
    render(<TimelineEditor {...createTimelineProps(sequence)} onPoseMove={onPoseMove} />);
    const finger = { pointerId: 4, pointerType: "touch", isPrimary: true };
    fireEvent.pointerDown(screen.getByRole("button", { name: /位姿 a2/ }), { ...finger, button: 0, clientX: 100 });
    fireEvent.pointerMove(window, { pointerId: 5, clientX: 300 });
    fireEvent.pointerUp(window, { pointerId: 5 });
    expect(onPoseMove).not.toHaveBeenCalled();
    fireEvent.pointerMove(window, { ...finger, clientX: 150 });
    fireEvent.pointerUp(window, finger);
    expect(onPoseMove).toHaveBeenLastCalledWith("a2", 4500);
  });

  it("reveals a reported model even when another selected row is visible, including a second visit", () => {
    const draft: ActionSequenceConfig = { ...sequence, blocks: [1, 2, 3, 4, 5].map(id => ({
      id: "pose" + id, kind: "pose", objectId: id, atMs: 6725, pose: { v1: 10 },
    })) };
    const props = { ...createTimelineProps(draft), cursorMs: 6725, selectedObjectIds: [1, 5] };
    const target = { objectId: 5, atMs: 6725, sourceId: "pose5", metricLabel: "升降最大位置" };
    const { rerender } = render(<TimelineEditor {...props} />);
    const labels = screen.getByRole("button", { name: "模型 5" }).parentElement!;
    Object.defineProperty(labels, "clientHeight", { value: 72 });
    const scroll = screen.getByTestId("timeline-scroll");
    rerender(<TimelineEditor {...props} reportLocation={target} />);
    expect(scroll.scrollTop).toBeGreaterThan(0);
    expect(screen.getByRole("status").textContent).toContain("6.725");
    scroll.scrollTop = 0;
    rerender(<TimelineEditor {...props} reportLocation={{ ...target }} />);
    expect(scroll.scrollTop).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "模型 1" }).getAttribute("aria-pressed")).toBe("true");
  });

  /** 一次按下、抬起 */
  const press = (target: Element, at: { clientX: number; clientY: number }, extra: object = {}) => {
    const pointer = { pointerId: 1, button: 0, isPrimary: true, ...at, ...extra };
    fireEvent.pointerDown(target, pointer);
    fireEvent.pointerUp(window, pointer);
  };
  /** 轨道区跟着滚动区走：滚了 scrolledPx，它的上沿就高出这么多 */
  const layOut = (scrolledPx = 0) => {
    const tracks = screen.getByTestId("timeline-tracks");
    mockRect(screen.getByTestId("timeline-scroll"), { left: 0, top: 0, width: 800, height: 120 });
    mockRect(screen.getByTestId("timeline-ruler"), { left: 0, top: 0, width: 800, height: 32 });
    mockRect(tracks, { left: 0, top: 32 - scrolledPx, width: 800, height: 200 });
    screen.getByTestId("timeline-scroll").scrollTop = scrolledPx;
    return tracks;
  };

  it("adds a pose where an empty spot is double-pressed, even though the first press put the playhead there", () => {
    const onCreatePoseAt = vi.fn();
    const props = createTimelineProps(sequence);
    render(<TimelineEditor {...props} onCreatePoseAt={onCreatePoseAt} />);
    const tracks = layOut();
    // 第二行（模型 8），离开左边 100 px
    const at = { clientX: TIMELINE_PAD_LEFT + 100, clientY: 32 + 36 + 10 };
    press(tracks, at);
    expect(props.onCursorChange).toHaveBeenCalledWith(1000);
    expect(onCreatePoseAt).not.toHaveBeenCalled();
    press(screen.getByRole("slider", { name: "播放游标" }), at);
    expect(onCreatePoseAt.mock.calls).toEqual([[[8], 1000]]);
    // 第三下重新数
    press(tracks, at);
    expect(onCreatePoseAt).toHaveBeenCalledOnce();
  });

  it("does not add a pose for a double press on a block, two far presses, or a press after a marquee", () => {
    const onCreatePoseAt = vi.fn();
    render(<TimelineEditor {...createTimelineProps(sequence)} onCreatePoseAt={onCreatePoseAt} />);
    const tracks = layOut();
    const at = { clientX: TIMELINE_PAD_LEFT + 100, clientY: 78 };
    const pose = screen.getAllByRole("button", { name: /位姿/ })[0]!;
    press(pose, at);
    press(pose, at);
    press(tracks, at);
    press(tracks, { ...at, clientX: at.clientX + 40 });
    fireEvent.pointerDown(tracks, { pointerId: 1, button: 0, ...at });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: at.clientX + 30, clientY: at.clientY + 20 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: at.clientX + 30, clientY: at.clientY + 20 });
    press(tracks, at);
    expect(onCreatePoseAt).not.toHaveBeenCalled();
  });

  it("reads the row under the pointer after the tracks have scrolled, for both marquee and double press", () => {
    const rows: ActionSequenceConfig = {
      ...sequence,
      blocks: Array.from({ length: 12 }, (_, i) => ({
        id: `p${i + 1}`, kind: "pose" as const, objectId: i + 1, atMs: 2000, pose: { v1: 0 },
      })),
    };
    const onCreatePoseAt = vi.fn();
    const props = createTimelineProps(rows);
    render(<TimelineEditor {...props} onCreatePoseAt={onCreatePoseAt} />);
    // 滚过 5 行：标尺下面第一行是模型 6
    const tracks = layOut(5 * 36);
    const x = TIMELINE_PAD_LEFT + 200;
    fireEvent.pointerDown(tracks, { pointerId: 1, button: 0, clientX: x - 20, clientY: 32 + 4 });
    const end = { pointerId: 1, clientX: x + 20, clientY: 32 + 36 + 30 };
    fireEvent.pointerMove(window, end);
    fireEvent.pointerUp(window, end);
    expect(props.onSelectionChange).toHaveBeenLastCalledWith({ kind: "multi-block", blockIds: ["p6", "p7"] }, "add");
    const empty = { clientX: TIMELINE_PAD_LEFT + 60, clientY: 32 + 10 };
    press(tracks, empty);
    press(tracks, empty);
    expect(onCreatePoseAt.mock.calls).toEqual([[[6], expect.any(Number)]]);
  });

  it("starts a marquee on the tracks when a finger just below the ruler is pulled onto the ruler", () => {
    const held = vi.spyOn(panel, "isSelectHeld").mockReturnValue(true);
    try {
      const props = createTimelineProps(sequence);
      render(<TimelineEditor {...props} />);
      layOut();
      const ruler = screen.getByRole("slider", { name: "时间标尺（秒）" });
      const finger = { pointerType: "touch", pointerId: 4, button: 0, isPrimary: true };
      fireEvent.pointerDown(ruler, { ...finger, clientX: TIMELINE_PAD_LEFT + 180, clientY: 34 });
      fireEvent.pointerMove(window, { ...finger, clientX: TIMELINE_PAD_LEFT + 230, clientY: 50 });
      expect(screen.queryByTestId("timeline-ruler-range")).toBeNull();
      fireEvent.pointerUp(window, { ...finger, clientX: TIMELINE_PAD_LEFT + 230, clientY: 50 });
      // 只框到第一行；从标尺上起手才是所有模型的一段时间
      expect(props.onSelectionChange).toHaveBeenLastCalledWith({ kind: "block", blockId: "a1" }, "add");
    } finally {
      held.mockRestore();
    }
  });

  it("keeps the ruler above the poses that scroll under it", () => {
    render(<TimelineEditor {...createTimelineProps(sequence)} />);
    expect(screen.getByTestId("timeline-ruler").classList.contains("z-[25]")).toBe(true);
    expect(screen.getAllByRole("button", { name: /位姿/ })[0]!.classList.contains("z-10")).toBe(true);
  });

  it("tints the whole track row of each selected object", () => {
    render(<TimelineEditor {...createTimelineProps(sequence)} selectedObjectIds={[8]} />);
    const stripes = document.querySelectorAll<HTMLElement>("[data-testid='timeline-row-selected']");
    expect(stripes).toHaveLength(1);
    // 模型 8 是第二行
    expect(stripes[0]!.style.top).toBe("36px");
  });
});

describe("read-only sequence references", () => {
  const source: ActionSequenceConfig = {
    ...sequence,
    name: "A",
    blocks: [
      { id: "start", kind: "pose", objectId: 7, atMs: 0, pose: { v1: 10 } },
      { id: "end", kind: "pose", objectId: 7, atMs: 1000, pose: { v1: 50 } },
    ],
  };
  const references: ActionSequenceConfig = {
    ...sequence,
    id: 3,
    blocks: [
      buildSequenceRefBlock(source, { id: "left", atMs: 0 }),
      buildSequenceRefBlock({ ...source, id: 2, name: "B" }, { id: "right", atMs: 3000 }),
    ],
  };

  it("allows clicks but only offers drag and double-click in ordinary editing", () => {
    const props = {
      ...createTimelineProps(references),
      sequenceNames: new Map([[1, "A"], [2, "B"]]),
      onOpenSequence: vi.fn(),
    };
    const { rerender } = render(<TimelineEditor {...props} readOnlyRefs />);
    const ref = screen.getByRole("button", { name: "引用 A" });
    const drag = () => {
      fireEvent.pointerDown(ref, { button: 0, clientX: 75 });
      fireEvent.pointerMove(window, { clientX: 125 });
      fireEvent.pointerUp(window, { clientX: 125 });
    };
    expect(ref.title).not.toMatch(/双击|打开|拖/);
    expect(ref.className).not.toContain("cursor-grab");
    drag();
    fireEvent.doubleClick(ref);
    expect(props.onOpenSequence).not.toHaveBeenCalled();
    expect(props.onPresetMove).not.toHaveBeenCalled();
    expect(props.onBlocksShift).not.toHaveBeenCalled();
    expect(props.onCursorChange).not.toHaveBeenCalled();
    expect(props.onSelectionChange).not.toHaveBeenCalled();
    fireEvent.click(ref);
    expect(props.onSelectionChange).toHaveBeenCalledWith({ kind: "block", blockId: "left" }, "replace");

    rerender(<TimelineEditor {...props} />);
    expect(ref.title).toContain("双击打开原序列");
    expect(ref.className).toContain("cursor-grab");
    fireEvent.doubleClick(ref);
    expect(props.onOpenSequence).toHaveBeenCalledWith(1);
    drag();
    expect(props.onPresetMove).toHaveBeenCalledWith("left", 500);
  });

  it("keeps interval clicks separate from scrubbing and disables dragging and marquee selection", () => {
    const props = createTimelineProps(references);
    render(<TimelineEditor {...props} readOnlyRefs />);
    const tracks = screen.getByTestId("timeline-tracks");
    mockRect(screen.getByTestId("timeline-scroll"), { left: 0, top: 0, width: 800, height: 120 });
    const band = screen.getByRole("button", { name: "运动区间 7 2000ms" });
    expect(band.className).not.toContain("cursor-grab");
    const press = { button: 0, clientX: TIMELINE_PAD_LEFT + 200, clientY: 40 };
    const move = { clientX: TIMELINE_PAD_LEFT + 250, clientY: 40 };
    fireEvent.pointerDown(band, press);
    fireEvent.pointerMove(window, move);
    fireEvent.pointerUp(window, move);
    fireEvent.click(band);
    expect(props.onCursorChange).not.toHaveBeenCalled();
    expect(props.onBlocksShift).not.toHaveBeenCalled();
    expect(props.onSelectionChange).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "multi-block", blockIds: ["left", "right"], focus: "segments" }),
      "replace",
    );

    fireEvent.pointerDown(tracks, { ...press, shiftKey: true });
    expect(props.onCursorChange).toHaveBeenLastCalledWith(2000);
    fireEvent.pointerMove(window, move);
    expect(tracks.querySelector(".z-40")).toBeNull();
    fireEvent.pointerUp(window, move);
    expect(props.onCursorChange).toHaveBeenLastCalledWith(2500);
    expect(props.onSelectionChange).toHaveBeenCalledTimes(1);
  });
});

describe("pointer on a motion segment", () => {
  const setup = (overrides: Partial<ReturnType<typeof createTimelineProps>> = {}) => {
    const onSelectionChange = vi.fn();
    const onCursorChange = vi.fn();
    const onBlocksShift = vi.fn();
    render(
      <TimelineEditor
        {...createTimelineProps(sequence, onSelectionChange)}
        onCursorChange={onCursorChange}
        onBlocksShift={onBlocksShift}
        {...overrides}
      />,
    );
    const tracks = document.querySelector("[data-testid='timeline-tracks']") as HTMLElement;
    const scroll = document.querySelector("[data-testid='timeline-scroll']") as HTMLElement;
    mockRect(scroll, { left: 0, top: 0, width: 800, height: 120 });
    mockRect(tracks, { left: TIMELINE_PAD_LEFT, top: 32, width: 800, height: 200 });
    const band = screen.getByRole("button", { name: /运动区间 7/ });
    return { onSelectionChange, onCursorChange, onBlocksShift, band };
  };

  it("box-selects blocks with Shift+drag from a segment and ignores the trailing click", () => {
    const { onSelectionChange, onCursorChange, onBlocksShift, band } = setup();
    fireEvent.pointerDown(band, {
      clientX: TIMELINE_PAD_LEFT + 250,
      clientY: 40,
      button: 0,
      shiftKey: true,
    });
    fireEvent.pointerMove(window, { clientX: TIMELINE_PAD_LEFT + 450, clientY: 80 });
    fireEvent.pointerUp(window, { clientX: TIMELINE_PAD_LEFT + 450, clientY: 80 });
    fireEvent.click(band);

    expect(onCursorChange).not.toHaveBeenCalled();
    expect(onBlocksShift).not.toHaveBeenCalled();
    expect(onSelectionChange).toHaveBeenCalledTimes(1);
    expect(onSelectionChange).toHaveBeenCalledWith({ kind: "block", blockId: "a2" }, "add");
  });

  it("selects both end poses on a plain click without moving the playhead", () => {
    const { onSelectionChange, onCursorChange, band } = setup();
    fireEvent.pointerDown(band, { clientX: TIMELINE_PAD_LEFT + 300, clientY: 40, button: 0 });
    fireEvent.pointerUp(window, { clientX: TIMELINE_PAD_LEFT + 300, clientY: 40 });
    fireEvent.click(band);

    expect(onCursorChange).not.toHaveBeenCalled();
    expect(onSelectionChange).toHaveBeenCalledTimes(1);
    expect(onSelectionChange).toHaveBeenCalledWith({
      kind: "multi-block",
      blockIds: ["a1", "a2"],
      focus: "segments",
    }, "replace");
  });

  it("drags both end poses of an unselected segment and keeps them selected afterwards", () => {
    const { onSelectionChange, onBlocksShift, band } = setup({
      selection: { kind: "block", blockId: "b1" },
    });
    fireEvent.pointerDown(band, { clientX: 300, clientY: 40, button: 0 });
    fireEvent.pointerMove(window, { clientX: 350, clientY: 40 });
    fireEvent.pointerUp(window, { clientX: 350, clientY: 40 });
    fireEvent.click(band);

    expect(onSelectionChange).toHaveBeenCalledTimes(1);
    expect(onSelectionChange).toHaveBeenCalledWith({
      kind: "multi-block",
      blockIds: ["a1", "a2"],
      focus: "segments",
    }, "replace");
    expect(onBlocksShift).toHaveBeenLastCalledWith(["a1", "a2"], 500);
  });

  it("drags the whole selection when the segment is part of it", () => {
    const { onSelectionChange, onBlocksShift, band } = setup({
      selection: { kind: "multi-block", blockIds: ["a1", "a2", "b1"] },
    });
    expect(band.getAttribute("aria-pressed")).toBe("true");
    fireEvent.pointerDown(band, { clientX: 300, clientY: 40, button: 0 });
    fireEvent.pointerMove(window, { clientX: 250, clientY: 40 });
    fireEvent.pointerUp(window, { clientX: 250, clientY: 40 });

    expect(onSelectionChange).not.toHaveBeenCalled();
    expect(onBlocksShift).toHaveBeenLastCalledWith(["a1", "a2", "b1"], -500);
  });

  it("snaps whichever end of the dragged segment is closer", () => {
    const { onBlocksShift, band } = setup({ selection: { kind: "block", blockId: "a1" } });
    // 97 px = 0.97 s：起点到 2.97 s、终点到 4.97 s，都在整秒 4 px 内 → 起点吸到 3.0 s
    fireEvent.pointerDown(band, { clientX: 300, clientY: 40, button: 0 });
    fireEvent.pointerMove(window, { clientX: 397, clientY: 40 });
    fireEvent.pointerUp(window, { clientX: 397, clientY: 40 });
    expect(onBlocksShift).toHaveBeenLastCalledWith(["a1", "a2"], 1000);
  });

  it("snaps the end of the dragged segment when it is the closer one", () => {
    const withTarget: ActionSequenceConfig = {
      ...sequence,
      blocks: [
        ...sequence.blocks,
        { id: "b2", kind: "pose", objectId: 8, atMs: 6050, pose: { v1: 0, v2: 0, v3: 0 } },
      ],
    };
    const onBlocksShift = vi.fn();
    render(<TimelineEditor {...createTimelineProps(withTarget)} onBlocksShift={onBlocksShift} />);
    const band = screen.getByRole("button", { name: /运动区间 7/ });
    // 203 px：起点 4.03 s 离整秒 30 ms，终点 6.03 s 离 b2 只有 20 ms → 终点吸到 6.05 s
    fireEvent.pointerDown(band, { clientX: 300, clientY: 40, button: 0 });
    fireEvent.pointerMove(window, { clientX: 503, clientY: 40 });
    fireEvent.pointerUp(window, { clientX: 503, clientY: 40 });
    expect(onBlocksShift).toHaveBeenLastCalledWith(["a1", "a2"], 2050);
  });

  it("adds and removes a segment with Ctrl/⌘+click", () => {
    const { onSelectionChange, band } = setup({ selection: { kind: "block", blockId: "b1" } });
    fireEvent.click(band, { ctrlKey: true });
    expect(onSelectionChange).toHaveBeenLastCalledWith({
      kind: "multi-block",
      blockIds: ["b1", "a1", "a2"],
      focus: "segments",
    }, "add");
    cleanup();

    const second = setup({ selection: { kind: "multi-block", blockIds: ["a1", "a2", "b1"] } });
    fireEvent.click(second.band, { metaKey: true });
    expect(second.onSelectionChange).toHaveBeenLastCalledWith({ kind: "block", blockId: "b1" }, "add");
  });
});

describe("pointer on a block", () => {
  it("adds and removes a pose with Ctrl/⌘+click", () => {
    const onSelectionChange = vi.fn();
    render(
      <TimelineEditor
        {...createTimelineProps(sequence, onSelectionChange)}
        selection={{ kind: "block", blockId: "a1" }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /位姿 b1/ }), { ctrlKey: true });
    expect(onSelectionChange).toHaveBeenLastCalledWith({
      kind: "multi-block",
      blockIds: ["a1", "b1"],
    }, "add");
    fireEvent.click(screen.getByRole("button", { name: /位姿 a1/ }), { ctrlKey: true });
    expect(onSelectionChange).toHaveBeenLastCalledWith(null, "add");
  });

  it("keeps a group selected after dragging one of its poses", () => {
    const onSelectionChange = vi.fn();
    const onBlocksShift = vi.fn();
    render(
      <TimelineEditor
        {...createTimelineProps(sequence, onSelectionChange)}
        selection={{ kind: "multi-block", blockIds: ["a1", "b1"] }}
        onBlocksShift={onBlocksShift}
      />,
    );
    const pose = screen.getByRole("button", { name: /位姿 a1/ });
    fireEvent.pointerDown(pose, { clientX: 100, button: 0 });
    fireEvent.pointerMove(window, { clientX: 150 });
    fireEvent.pointerUp(window);
    fireEvent.click(pose);
    expect(onBlocksShift).toHaveBeenCalledWith(["a1", "b1"], 500);
    expect(onSelectionChange).not.toHaveBeenCalled();
  });

  it("selects an unselected pose when dragging it", () => {
    const onSelectionChange = vi.fn();
    const onPoseMove = vi.fn();
    render(
      <TimelineEditor
        {...createTimelineProps(sequence, onSelectionChange)}
        selection={{ kind: "block", blockId: "b1" }}
        onPoseMove={onPoseMove}
      />,
    );
    const pose = screen.getByRole("button", { name: /位姿 a2/ });
    fireEvent.pointerDown(pose, { clientX: 100, button: 0 });
    fireEvent.pointerMove(window, { clientX: 150 });
    fireEvent.pointerMove(window, { clientX: 160 });
    fireEvent.pointerUp(window);
    fireEvent.click(pose);
    expect(onSelectionChange).toHaveBeenCalledTimes(1);
    expect(onSelectionChange).toHaveBeenCalledWith({ kind: "block", blockId: "a2" }, "replace");
    expect(onPoseMove).toHaveBeenLastCalledWith("a2", 4600);
  });

  it("treats a press that barely moves as a click", () => {
    const onSelectionChange = vi.fn();
    const onPoseMove = vi.fn();
    render(
      <TimelineEditor
        {...createTimelineProps(sequence, onSelectionChange)}
        onPoseMove={onPoseMove}
      />,
    );
    const pose = screen.getByRole("button", { name: /位姿 a2/ });
    fireEvent.pointerDown(pose, { clientX: 100, button: 0 });
    fireEvent.pointerMove(window, { clientX: 102 });
    fireEvent.pointerUp(window);
    fireEvent.click(pose, { ctrlKey: true });
    expect(onPoseMove).not.toHaveBeenCalled();
    expect(onSelectionChange).toHaveBeenCalledWith({ kind: "block", blockId: "a2" }, "add");
  });
});
