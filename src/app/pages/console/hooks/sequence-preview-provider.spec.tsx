// @vitest-environment jsdom

import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MOTION_DEFAULTS } from "@/app/project/configuration-rules";
import {
  reconcileSegmentConfigs,
  resolveActionSequence,
} from "@/app/project/action-sequence/resolve-sequence";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import type { ControlledObjectConfig, ProjectDocument } from "@/app/project/project-document-types";
import { createEmptyDocument } from "@/app/project/project-document-empty";
import { SequencePreviewProvider } from "./sequence-preview-provider";
import { buildSequenceRefBlock } from "@/app/project/action-sequence/sequence-ref";
import { singlePointFixture } from "@/app/project/action-sequence/nearest-start.fixture";
import { useSequencePreview, useSequencePreviewPlaying } from "./use-sequence-preview";

const OBJECT_ID = 1;

const { navState, projectState, toastWarning, clock } = vi.hoisted(() => ({
  navState: { current: { activeNav: "control" as string } },
  projectState: {
    current: {
      currentProject: null as { id: string; document: ProjectDocument } | null,
    },
  },
  toastWarning: vi.fn(),
  clock: { now: 0 },
}));

vi.mock("./use-console-nav", () => ({
  useConsoleNav: () => navState.current,
}));

vi.mock("@/app/project/use-project", () => ({
  useProject: () => ({
    currentProject: projectState.current.currentProject,
  }),
}));

vi.mock("sonner", () => ({
  toast: {
    warning: (...args: unknown[]) => toastWarning(...args),
    success: vi.fn(),
    error: vi.fn(),
    message: vi.fn(),
  },
}));

const makeObject = (id: number): ControlledObjectConfig => ({
  id,
  name: `Obj${id}`,
  controlType: 2,
  enabledVirtualAxes: ["v1"],
  shapePreset: "cube",
  shapeDimensions: { width: 1000, height: 1000, depth: 1000 },
  dimensions: { w: 1000, h: 1000, d: 1000 },
  position: { x: 0, y: 0, z: 0 },
  centerOffset: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0 },
  color: "#869398",
  pulleyDistance: 0,
  modelRunDirection: 1,
  driveAxes: [{ key: "0", mount: { x: 0, z: 0 } }],
  maxAxisVelocity: 200,
  motionParams: { h: { ...MOTION_DEFAULTS.move } },
  params: {},
});

const validSequence = (id: number, atMs = 1000, startV1 = 0): ActionSequenceConfig => ({
  id,
  name: `Seq${id}`,
  trajectoryMode: false,
  // 两个位姿：只有一个就是单帧了
  blocks: [0, atMs].map((at) => ({
    id: `pose-${id}-${at}`,
    kind: "pose",
    objectId: OBJECT_ID,
    atMs: at,
    pose: { v1: startV1, v2: 0, v3: 0 },
  })),
  segments: [],
});

const movingSequence = (id: number): ActionSequenceConfig => {
  const sequence: ActionSequenceConfig = {
    id,
    name: `Move${id}`,
    trajectoryMode: false,
    blocks: [
      { id: `a-${id}`, kind: "pose", objectId: OBJECT_ID, atMs: 0, pose: { v1: 80, v2: 0, v3: 0 } },
      { id: `b-${id}`, kind: "pose", objectId: OBJECT_ID, atMs: 4000, pose: { v1: 160, v2: 0, v3: 0 } },
    ],
    segments: [],
  };
  return {
    ...sequence,
    segments: reconcileSegmentConfigs(resolveActionSequence(sequence).segments, [], {
      minAccelTimeByObject: () => ({ v1: MOTION_DEFAULTS.move.minAccelTime }),
    }),
  };
};

const emptySequence = (id: number): ActionSequenceConfig => ({
  id,
  name: `Empty${id}`,
  trajectoryMode: false,
  blocks: [],
  segments: [],
});

const makeProject = () => {
  const document = createEmptyDocument({ id: "p", name: "P", author: "tester" });
  document.setup.controlledObjects = [makeObject(OBJECT_ID)];
  document.motion.actionSequences = [
    validSequence(1),
    emptySequence(2),
    validSequence(3, 2000),
    movingSequence(4),
  ];
  return { id: document.meta.id, document };
};

const advanceFrames = (count: number) => {
  for (let i = 0; i < count; i += 1) {
    act(() => {
      clock.now += 16;
      vi.advanceTimersByTime(16);
    });
  }
};

beforeEach(() => {
  navState.current.activeNav = "control";
  projectState.current.currentProject = makeProject();
  toastWarning.mockClear();
  clock.now = 0;
  vi.useFakeTimers();
  vi.spyOn(performance, "now").mockImplementation(() => clock.now);
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) =>
    setTimeout(() => cb(clock.now), 16) as unknown as number,
  );
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  navState.current.activeNav = "control";
  projectState.current.currentProject = makeProject();
  toastWarning.mockClear();
});

describe("SequencePreviewProvider", () => {
  it("only notifies playback subscribers on play and pause, across cursor updates", () => {
    let preview: ReturnType<typeof useSequencePreview>;
    const states: boolean[] = [];
    const ReadPreview = () => { preview = useSequencePreview(); return null; };
    const ReadPlaying = () => { states.push(useSequencePreviewPlaying()); return null; };
    render(<SequencePreviewProvider><ReadPreview /><ReadPlaying /></SequencePreviewProvider>);
    act(() => preview.startPreview(1, { autoplay: true }));
    act(() => preview.setCursorMs(100));
    act(() => preview.setCursorMs(200));
    act(() => preview.pause());
    expect(states).toEqual([false, true, false]);
  });

  it("toggle enters preview and toggling the same id exits", () => {
    const { result } = renderHook(() => useSequencePreview(), { wrapper: SequencePreviewProvider });

    act(() => {
      result.current.togglePreview(1, { faderPercent: 40 });
    });

    expect(result.current.sequenceId).toBe(1);
    expect(result.current.cursorMs).toBe(0);
    expect(result.current.totalMs).toBe(1000);
    expect(result.current.faderPercent).toBe(40);

    act(() => {
      result.current.togglePreview(1);
    });

    expect(result.current.sequenceId).toBeNull();
  });

  it("toggling a different id switches sequenceId", () => {
    const { result } = renderHook(() => useSequencePreview(), { wrapper: SequencePreviewProvider });

    act(() => {
      result.current.togglePreview(1);
    });
    expect(result.current.sequenceId).toBe(1);

    act(() => {
      result.current.togglePreview(3);
    });
    expect(result.current.sequenceId).toBe(3);
    expect(result.current.totalMs).toBe(2000);
  });

  it("hold-mode autoplay advances the cursor and stopPreview resets", () => {
    const { result } = renderHook(() => useSequencePreview(), { wrapper: SequencePreviewProvider });

    act(() => {
      result.current.startPreview(1, { autoplay: true, holdMode: true });
    });
    expect(result.current.sequenceId).toBe(1);
    expect(result.current.isPlaying).toBe(true);
    expect(result.current.holdMode).toBe(true);

    advanceFrames(8);
    expect(result.current.cursorMs).toBeGreaterThan(0);

    act(() => {
      result.current.stopPreview();
    });
    expect(result.current.sequenceId).toBeNull();
    expect(result.current.cursorMs).toBe(0);
    expect(result.current.isPlaying).toBe(false);
  });

  it("starts playing at 5× by default; autoplay: false waits", () => {
    const { result } = renderHook(() => useSequencePreview(), { wrapper: SequencePreviewProvider });
    act(() => {
      result.current.startPreview(1);
    });
    expect(result.current.isPlaying).toBe(true);
    expect(result.current.multiplier).toBe(5);

    act(() => {
      result.current.stopPreview();
      result.current.startPreview(1, { autoplay: false });
    });
    expect(result.current.isPlaying).toBe(false);
  });

  it("setMultiplier(10) advances about 10× faster than 1× for the same dt", () => {
    const { result } = renderHook(() => useSequencePreview(), { wrapper: SequencePreviewProvider });
    // 10 倍下 4 帧走 640 ms，还在 1 s 的序列里
    const ticks = 4;

    act(() => {
      result.current.startPreview(1, { autoplay: true });
      result.current.setMultiplier(1);
    });
    advanceFrames(ticks);
    const slow = result.current.cursorMs;
    expect(slow).toBeGreaterThan(0);

    act(() => {
      result.current.stopPreview();
    });

    act(() => {
      result.current.startPreview(1, { autoplay: true });
      result.current.setMultiplier(10);
    });
    advanceFrames(ticks);
    const fast = result.current.cursorMs;

    expect(fast / slow).toBeCloseTo(10, 1);
  });

  it("play at the end rewinds to 0 then plays", () => {
    const { result } = renderHook(() => useSequencePreview(), { wrapper: SequencePreviewProvider });

    act(() => {
      result.current.startPreview(1, { autoplay: false });
    });
    act(() => {
      result.current.setCursorMs(result.current.totalMs);
    });
    expect(result.current.cursorMs).toBe(1000);
    expect(result.current.isPlaying).toBe(false);

    act(() => {
      result.current.play();
    });

    expect(result.current.cursorMs).toBe(0);
    expect(result.current.isPlaying).toBe(true);
  });

  it("invalid empty-blocks sequence toasts and does not start", () => {
    const { result } = renderHook(() => useSequencePreview(), { wrapper: SequencePreviewProvider });

    act(() => {
      result.current.startPreview(2);
    });

    expect(toastWarning).toHaveBeenCalled();
    expect(result.current.sequenceId).toBeNull();
  });

  it("错峰引用保留父动作的预览倍率和等待段，时长包含最后一台的运动", () => {
    const document = projectState.current.currentProject!.document;
    document.setup.controlledObjects = [singlePointFixture(), { ...singlePointFixture(), id: 2 }];
    const ref = buildSequenceRefBlock({
      id: 88, name: "错峰", trajectoryMode: false, segments: [], blocks: [
        { id: "a", kind: "pose", objectId: 1, atMs: 0, pose: { v1: 3000 } },
        { id: "b", kind: "pose", objectId: 2, atMs: 100_000, pose: { v1: 1500 } },
      ],
    }, { id: "ref", atMs: 30_000 });
    document.motion.actionSequences[0] = { ...validSequence(1), blocks: [ref] };
    const { result } = renderHook(() => useSequencePreview(), { wrapper: SequencePreviewProvider });
    act(() => result.current.startPreview(1, { faderPercent: 50 }));
    expect(result.current.totalMs).toBe(162_000);
    expect(result.current.faderPercent).toBe(50);
    expect(result.current.resolved?.posesByObject.get(2)?.map(point => [point.atMs, point.pose.v1])).toContainEqual([130_000, 0]);
  });

  it("推子预览只在就近开启时按动作序列的默认参数计算过渡", () => {
    const sequence = projectState.current.currentProject!.document.motion.actionSequences[3]!;
    sequence.trajectoryMode = true;
    sequence.transitionDefaultsByObject = { 1: { speed: 4, acceleration: 8 } };
    const { result } = renderHook(() => useSequencePreview(), { wrapper: SequencePreviewProvider });

    act(() => result.current.startPreview(4, { nearest: true }));
    const planned = result.current.timeline!;
    expect(planned.plan?.members[0]?.axes[0]).toMatchObject({
      axis: "v1", velocity: 4, acceleration: 8, deceleration: 8,
    });
    expect(planned.transitionMs).toBeCloseTo(20500);
    act(() => result.current.startPreview(4, { nearest: false }));
    expect(result.current.timeline!.transitionMs).toBeLessThan(planned.transitionMs);
  });

  it("prepends a return-to-start transition when the member is off the start pose", () => {
    const { result } = renderHook(() => useSequencePreview(), { wrapper: SequencePreviewProvider });

    act(() => {
      result.current.startPreview(4);
    });

    expect(toastWarning).not.toHaveBeenCalled();
    const timeline = result.current.timeline!;
    expect(timeline.transitionMs).toBeGreaterThan(0);
    expect(timeline.programStartMs).toBe(0);
    expect(result.current.totalMs).toBeCloseTo(timeline.transitionMs + 4000, 6);
  });

  it("follows the reverse option and resumes from the last frame", () => {
    const { result } = renderHook(() => useSequencePreview(), { wrapper: SequencePreviewProvider });

    act(() => {
      result.current.startPreview(4, { reverse: true });
    });

    const timeline = result.current.timeline!;
    expect(timeline.direction).toBe(-1);
    expect(timeline.programStartMs).toBe(4000);
    expect(result.current.totalMs).toBeCloseTo(timeline.transitionMs + 4000, 6);
  });

  it.each(["sequences", "devices"])("exits the preview when switching to %s", (nav) => {
    const { result, rerender } = renderHook(() => useSequencePreview(), {
      wrapper: SequencePreviewProvider,
    });

    act(() => {
      result.current.togglePreview(1);
    });
    expect(result.current.sequenceId).toBe(1);

    navState.current.activeNav = nav;
    rerender();
    expect(result.current.sequenceId).toBeNull();
    expect(result.current.isPlaying).toBe(false);
  });

  it("a preview started on another page also exits when going back to control", () => {
    navState.current.activeNav = "sequences";
    const { result, rerender } = renderHook(() => useSequencePreview(), {
      wrapper: SequencePreviewProvider,
    });

    act(() => {
      result.current.togglePreview(1);
    });
    expect(result.current.sequenceId).toBe(1);

    navState.current.activeNav = "control";
    rerender();
    expect(result.current.sequenceId).toBeNull();
  });

  it("keeps the preview while staying on the same page", () => {
    const { result, rerender } = renderHook(() => useSequencePreview(), {
      wrapper: SequencePreviewProvider,
    });

    act(() => {
      result.current.togglePreview(1);
    });
    rerender();
    expect(result.current.sequenceId).toBe(1);
  });
});
