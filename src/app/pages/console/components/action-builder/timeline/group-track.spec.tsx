// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionSequenceConfig, TimelineBlock } from "@/app/project/action-sequence/types";
import { createDefaultAxisProfiles } from "@/app/project/action-sequence/motion-profile";
import { TimelineEditor, type TimelineEditorProps } from "./timeline-editor";
import { createTimelineProps, installTimelinePaneWidth } from "./timeline-test-helpers";

const BLUE = "#4a90e2";
const PINK = "#f360b4";
const LED = [1, 2, 3];
const BALLS = [11, 12, 13, 14];
const TURNTABLE = 21;

const pose = (id: string, objectId: number, atMs: number, v1 = atMs / 10): TimelineBlock =>
  ({ id, kind: "pose", objectId, atMs, pose: { v1, v2: 0, v3: 0 } }) as TimelineBlock;
const sequenceOf = (blocks: TimelineBlock[]): ActionSequenceConfig => ({
  id: 1, name: "Seq", trajectoryMode: false, blocks, segments: [],
});
/** LED 0、3 秒；球 0 秒、错峰的 2.0–2.6 秒、5 秒；转台 0、5 秒 */
const show = sequenceOf([
  ...LED.flatMap((id) => [pose(`${id}a`, id, 0), pose(`${id}b`, id, 3000)]),
  ...BALLS.flatMap((id, i) => [pose(`${id}a`, id, 0), pose(`${id}b`, id, 2000 + i * 200), pose(`${id}c`, id, 5000)]),
  pose("t0", TURNTABLE, 0), pose("t5", TURNTABLE, 5000),
]);

const propsOf = (sequence: ActionSequenceConfig, props: Partial<TimelineEditorProps> = {}): TimelineEditorProps => {
  const base = createTimelineProps(sequence);
  return {
    ...base,
    objects: base.objects.map((object) => ({
      ...object,
      name: LED.includes(object.id) ? `LED屏-0${object.id}` : BALLS.includes(object.id) ? `球-${object.id}` : "转台",
      color: LED.includes(object.id) ? BLUE : BALLS.includes(object.id) ? PINK : undefined,
    })),
    snapEnabled: false,
    onPick: vi.fn(),
    ...props,
  };
};
const renderRows = (sequence = show, props: Partial<TimelineEditorProps> = {}) => {
  const all = propsOf(sequence, props);
  const view = render(<TimelineEditor {...all} />);
  return { ...all, onPick: all.onPick as ReturnType<typeof vi.fn>, rerender: (next: Partial<TimelineEditorProps>) => view.rerender(<TimelineEditor {...all} {...next} />) };
};
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const labels = () =>
  [...screen.getByTestId("timeline-labels").querySelectorAll("[data-group-label], button[title]")]
    .filter((element) => !element.closest("[data-group-label]") || element.hasAttribute("data-group-label"))
    .map((element) => element.textContent)
    .filter((text) => text !== "全程");

let restorePaneWidth: (() => void) | undefined;
beforeEach(() => {
  restorePaneWidth = installTimelinePaneWidth();
});
afterEach(() => {
  restorePaneWidth?.();
  vi.unstubAllGlobals();
  cleanup();
});

describe("分组行", () => {
  it("放不下时一组一行，点箭头看单台；存过的小组排在所属的组下面", () => {
    renderRows(show, { namedGroups: [{ name: "后排球", objectIds: [13, 14] }] });
    expect(labels()).toEqual(["LED屏3", "球4", "后排球2", "转台"]);
    fireEvent.click(button("展开 LED屏"));
    expect(labels()).toEqual(["LED屏3", "LED屏-01", "LED屏-02", "LED屏-03", "球4", "后排球2", "转台"]);
    expect(document.querySelectorAll("[data-track-object-id]")).toHaveLength(4);
  });

  it("六台以内照旧一台一行，次序不变", () => {
    renderRows(sequenceOf([pose("b", 11, 0), pose("a", 1, 0), pose("c", 2, 0), pose("d", 12, 0)]));
    expect(labels()).toEqual(["LED屏-01", "LED屏-02", "球-11", "球-12"]);
  });

  it("点一格选中这组的这一下，错峰的一次选齐，游标停在最后一台到的时候", () => {
    const { onPick } = renderRows();
    fireEvent.click(button("球 · 2.0–2.6 s"));
    expect(onPick).toHaveBeenLastCalledWith({
      objectIds: BALLS, blockIds: ["11b", "12b", "13b", "14b"], cursorMs: 2600, focusIds: BALLS, shared: null,
    });
  });

  it("Ctrl 点别的格加上，再点一次去掉", () => {
    const { onPick } = renderRows(show, {
      selection: { kind: "multi-block", blockIds: ["1b", "2b", "3b"] }, selectedObjectIds: LED,
    });
    fireEvent.click(button("球 · 2.0–2.6 s"), { ctrlKey: true });
    expect(onPick).toHaveBeenLastCalledWith({
      objectIds: [...LED, ...BALLS], blockIds: ["1b", "2b", "3b", "11b", "12b", "13b", "14b"], focusIds: [...LED, ...BALLS],
    });
    fireEvent.click(button("LED屏 · 3.0 s"), { ctrlKey: true });
    expect(onPick).toHaveBeenLastCalledWith({ objectIds: [], blockIds: [], focusIds: null });
  });

  it("点组名换成这一组，时刻不变", () => {
    const { onPick } = renderRows(show, {
      selection: { kind: "multi-block", blockIds: ["11b", "12b", "13b", "14b"] }, selectedObjectIds: BALLS, cursorMs: 2600,
    });
    fireEvent.click(screen.getByTitle("LED屏"));
    expect(onPick).toHaveBeenLastCalledWith({ objectIds: LED, blockIds: ["1b", "2b", "3b"], focusIds: LED });
  });

  it("点两下之间的运动，选中这组这一段；前后重叠的波浪也一台不漏", () => {
    const wave = sequenceOf([
      ...BALLS.flatMap((id, i) => [pose(`${id}a`, id, i * 1000), pose(`${id}b`, id, 2500 + i * 1000)]),
      ...LED.map((id) => pose(`${id}a`, id, 0)),
    ]);
    const { onPick } = renderRows(wave);
    fireEvent.click(document.querySelector('[data-track-group="球"] [data-group-band]')!);
    const { selection, objectIds } = onPick.mock.lastCall![0];
    expect(selection).toMatchObject({ kind: "multi-block", focus: "segments" });
    expect([...selection.blockIds].sort()).toEqual(["11a", "11b", "12a", "12b", "13a", "13b", "14a", "14b"]);
    expect(objectIds).toEqual(BALLS);
  });

  it("超限的一段画出来，写有几台和原因", () => {
    const key = (id: number) => propsOf(show).resolved.segments.find((segment) => segment.objectId === id && segment.endMs > 2500)!.key;
    renderRows(show, {
      invalidTargets: {
        blockIds: new Set(), blockMessage: new Map(),
        segmentKeys: new Set([key(12), key(13)]), segmentMessage: new Map([[key(12), "速度超限"], [key(13), "速度超限"]]),
      } as unknown as TimelineEditorProps["invalidTargets"],
    });
    expect(screen.getAllByTitle("2 台：速度超限")).toHaveLength(1);
  });
});

describe("在分组行上拖", () => {
  it("拖一格整批挪，没选着的先选中；拖完补的 click 不算点", () => {
    const { onPick, onBlocksShift, onBlocksShiftEnd } = renderRows();
    const cell = button("球 · 2.0–2.6 s");
    fireEvent.pointerDown(cell, { clientX: 230, button: 0 });
    fireEvent.pointerMove(window, { clientX: 280 });
    fireEvent.pointerUp(window);
    fireEvent.click(cell);
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onBlocksShift).toHaveBeenLastCalledWith(["11b", "12b", "13b", "14b"], 500);
    expect(onBlocksShiftEnd).toHaveBeenCalledTimes(1);
  });

  it("选着好几格时一起走；吸附到别的行，跟着走的那些不吸", () => {
    const selected = { kind: "multi-block" as const, blockIds: ["1b", "2b", "3b", "11b", "12b", "13b", "14b"] };
    const { onBlocksShift, rerender } = renderRows(show, { selection: selected, selectedObjectIds: [...LED, ...BALLS], snapEnabled: true });
    const drag = () => {
      fireEvent.pointerDown(button("LED屏 · 3.0 s"), { clientX: 308, button: 0 });
      fireEvent.pointerMove(window, { clientX: 503 });
      fireEvent.pointerUp(window);
    };
    drag();
    // 转台 5 秒的位姿在 5 像素外，吸过去
    expect(onBlocksShift).toHaveBeenLastCalledWith(selected.blockIds, 2000);
    rerender({ followersOf: () => "all" });
    drag();
    expect(onBlocksShift).toHaveBeenLastCalledWith(selected.blockIds, 2000);
    fireEvent.pointerDown(button("LED屏 · 3.0 s"), { clientX: 308, button: 0 });
    fireEvent.pointerMove(window, { clientX: 472 });
    fireEvent.pointerUp(window);
    expect(onBlocksShift).toHaveBeenLastCalledWith(selected.blockIds, 1640);
  });

  it("错峰的一批选中后，拖右端拉开；一起到的没有这个拖柄", () => {
    const onBlocksStretch = vi.fn();
    const { rerender } = renderRows(show, {
      selection: { kind: "multi-block", blockIds: ["11b", "12b", "13b", "14b"] }, selectedObjectIds: BALLS, onBlocksStretch,
    });
    const handle = screen.getByRole("slider", { name: "球 错峰拉开或收拢" });
    fireEvent.pointerDown(handle, { clientX: 268, button: 0 });
    fireEvent.pointerMove(window, { clientX: 328 });
    fireEvent.pointerUp(window);
    expect(onBlocksStretch).toHaveBeenLastCalledWith(["11b", "12b", "13b", "14b"], 1200);
    rerender({ selection: { kind: "multi-block", blockIds: ["11c", "12c", "13c", "14c"] }, selectedObjectIds: BALLS, onBlocksStretch });
    expect(screen.queryByRole("slider", { name: "球 错峰拉开或收拢" })).toBeNull();
  });

  it("手指点的时候抖几个像素不算拖", () => {
    const { onBlocksShift, onPick } = renderRows();
    const cell = button("球 · 2.0–2.6 s");
    fireEvent.pointerDown(cell, { clientX: 230, button: 0, pointerType: "touch" });
    fireEvent.pointerMove(window, { clientX: 240 });
    fireEvent.pointerUp(window);
    fireEvent.click(cell);
    expect(onBlocksShift).not.toHaveBeenCalled();
    expect(onPick).toHaveBeenCalledTimes(1);
  });

  it("双击两下之间，给整组在那一刻加位姿", () => {
    const onCreatePoseAt = vi.fn();
    renderRows(show, { onCreatePoseAt });
    vi.spyOn(screen.getByTestId("timeline-tracks"), "getBoundingClientRect").mockReturnValue({ top: 32 } as DOMRect);
    const band = document.querySelectorAll('[data-track-group="球"] [data-group-band]')[1]!;
    const at = { clientX: 408, clientY: 32 + 36 + 10, button: 0 };
    act(() => {
      fireEvent.pointerDown(band, at);
      fireEvent.pointerUp(window, at);
      fireEvent.pointerDown(band, at);
    });
    expect(onCreatePoseAt).toHaveBeenCalledWith(BALLS, 4000);
  });
});

describe("预设和引用", () => {
  const arc: TimelineBlock = {
    id: "arc", kind: "static-preset", presetId: "static-flat", atMs: 7000, orderedObjectIds: [...LED, ...BALLS], params: { v1: 100, v2: 0, v3: 0 },
  } as TimelineBlock;

  it("和别的组共用的预设：点一格先问一起改还是拆开；只挑了几台时画成选了一部分", () => {
    const { onPick, rerender } = renderRows(sequenceOf([...show.blocks, arc]));
    fireEvent.click(button("球 · 7.0 s"));
    expect(onPick.mock.lastCall![0]).toMatchObject({
      objectIds: BALLS, blockIds: ["arc"], shared: { blockId: "arc", objectIds: BALLS, startMs: 7000, endMs: 7000 },
    });
    rerender({ selection: { kind: "block", blockId: "arc" }, selectedObjectIds: [11, 12] });
    expect(button("球 · 7.0 s").getAttribute("aria-pressed")).toBe("true");
  });

  it("动态预设写名字，点它选中这组", () => {
    const level = {
      id: "level", kind: "dynamic-preset", presetId: "dynamic-level", startMs: 5500, endMs: 6500, orderedObjectIds: BALLS,
      params: { startV1: 0, targetV1: 100, v2: 0, v3: 0 }, profiles: createDefaultAxisProfiles(1000), label: "一起升",
    } as TimelineBlock;
    const { onPick } = renderRows(sequenceOf([...show.blocks, level]));
    expect(screen.getByText("一起升")).toBeTruthy();
    fireEvent.click(button("动态预设 一起升"));
    expect(onPick).toHaveBeenLastCalledWith({ objectIds: BALLS, blockIds: ["level"], focusIds: BALLS, shared: null });
  });

  it("引用里的一下：点它带上引用和这一刻，先问改原动作还是拆开", () => {
    const content = { name: "花开", trajectoryMode: false, blocks: BALLS.flatMap((id) => [pose(`r${id}a`, id, 0), pose(`r${id}b`, id, 1000)]), segments: [] };
    const ref = {
      id: "ref", kind: "sequence-ref", sequenceId: 9, atMs: 6000, durationMs: 1000, orderedObjectIds: BALLS, content,
    } as unknown as TimelineBlock;
    const { onPick } = renderRows(sequenceOf([...show.blocks, ref]), { sequenceNames: new Map([[9, "第二场"]]) });
    fireEvent.click(button("球 引用里 7.0 s"));
    expect(onPick).toHaveBeenLastCalledWith({
      objectIds: BALLS, blockIds: ["ref"], cursorMs: 7000, focusIds: BALLS,
      shared: { blockId: "ref", objectIds: BALLS, startMs: 7000, endMs: 7000, label: "第二场" },
    });
  });
});
