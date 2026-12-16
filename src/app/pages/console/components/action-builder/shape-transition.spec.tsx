// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActionSequenceConfig, KeyframePose } from "@/app/project/action-sequence/types";
import { ContentLibraryPanel } from "./content-library/content-library-panel";
import { FALLBACK_TRANSITION_MS, planShapeTransition } from "./shape-transition";
import type { ControlledObject } from "./timeline/timeline-data";

const { builderState } = vi.hoisted(() => ({ builderState: { current: {} as Record<string, unknown> } }));

vi.mock("./use-action-builder", () => ({ useActionBuilder: () => builderState.current }));
vi.mock("@/app/project/use-project", () => ({ useProject: () => ({ currentProject: null }) }));

// 速度上限 1000、最短加速 0.5 s（加速度上限 2000）、默认加速度 1000：最快 = 950 速度、1900 加速度
const limited = (id: number, name: string): ControlledObject => ({
  id,
  name,
  currentPosition: 0,
  unit: "mm",
  axisLabel: "H",
  enabled: true,
  enabledAxes: ["v1"],
  maxSpeedByAxis: { v1: 1000 },
  minAccelTimeByAxis: { v1: 0.5 },
  defaultSpeedByAxis: { v1: 500 },
  defaultAccelByAxis: { v1: 1000 },
});

const objects = new Map<number, ControlledObject>([
  [1, limited(1, "升降-1")],
  [2, limited(2, "升降-2")],
  [3, { ...limited(3, "升降-3"), maxSpeedByAxis: {}, minAccelTimeByAxis: {} }],
  [4, { ...limited(4, "升降-4"), maxSpeedByAxis: {}, defaultSpeedByAxis: {}, defaultAccelByAxis: {} }],
]);
const objectOf = (id: number) => objects.get(id);
const shape = (entries: Array<[number, KeyframePose]>) => new Map(entries);

describe("planShapeTransition", () => {
  const from = shape([
    [1, { v1: 0 }],
    [2, { v1: 0 }],
    [5, { v1: 0 }],
  ]);
  const to = shape([
    [1, { v1: 1000 }],
    [2, { v1: 500 }],
    [6, { v1: 0 }],
  ]);

  it("makes everyone arrive with the slowest one at its fastest", () => {
    const plan = planShapeTransition({ from, to, objectOf, timing: "sync" });
    // 1000 走最快：加减速各 0.5 s 走 475，匀速 525 / 950 → 1.55 s，取到 1.6 s
    expect(plan.totalMs).toBe(1600);
    expect(plan.slowestObjectId).toBe(1);
    expect(plan.objects.map((object) => object.durationMs)).toEqual([1600, 1600]);
    expect(plan.objects[1]?.fastestMs).toBe(1100);
    expect(plan.onlyFrom).toEqual([5]);
    expect(plan.onlyTo).toEqual([6]);
    // 慢的那台等比放慢：变速时间同比例拉长
    const stretched = plan.objects[1]?.profiles.v1;
    expect(stretched?.kind === "trapezoid" ? stretched.params.accelMs : 0).toBeGreaterThan(500);
  });

  it("lets each one go at its own fastest", () => {
    const plan = planShapeTransition({ from, to, objectOf, timing: "each" });
    expect(plan.objects.map((object) => object.durationMs)).toEqual([1600, 1100]);
    expect(plan.totalMs).toBe(1600);
  });

  it("falls back to the default speed, then to a fixed time, without limits", () => {
    const plan = planShapeTransition({
      from: shape([
        [3, { v1: 0 }],
        [4, { v1: 0 }],
      ]),
      to: shape([
        [3, { v1: 500 }],
        [4, { v1: 500 }],
      ]),
      objectOf,
      timing: "each",
    });
    expect(plan.objects.map((object) => object.basis)).toEqual(["default", "unknown"]);
    expect(plan.objects[1]?.durationMs).toBe(FALLBACK_TRANSITION_MS);
  });

});

describe("sequence references in the library", () => {
  const single = (id: number, name: string, v1: number): ActionSequenceConfig => ({
    id,
    name,
    trajectoryMode: false,
    blocks: [{ id: `p${id}`, kind: "pose", objectId: 1, atMs: 0, pose: { v1 } }],
    segments: [],
  });
  const shapes = [single(1, "造型 1", 0), single(2, "造型 2", 1000)];

  afterEach(cleanup);

  const setup = (selectedSequenceId: number | null = null) => {
    const handleReferencePair = vi.fn(() => true);
    const handleSequenceSelect = vi.fn();
    builderState.current = {
      sequences: shapes,
      draftSequenceIds: new Set<number>(),
      dockMode: selectedSequenceId === null ? "empty" : "sequence",
      selectedSequenceId,
      programs: [],
      selectedObjectIds: [],
      handleSequenceSelect,
      handleReferencePair,
    };
    render(<ContentLibraryPanel />);
    return { handleSequenceSelect, handleReferencePair };
  };

  it.each(["Ctrl-click", "touch"])("opens both references immediately in selection order with %s", (input) => {
    const { handleSequenceSelect, handleReferencePair } = setup(input === "touch" ? 1 : null);
    if (input === "touch") fireEvent.click(screen.getByRole("button", { name: "引用两个序列" }));
    fireEvent.click(screen.getByText("造型 2"), { ctrlKey: input === "Ctrl-click" });
    expect(screen.getByRole("status").textContent).toContain("选择第二条序列");
    expect(handleReferencePair).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("造型 1"), { ctrlKey: input === "Ctrl-click" });
    expect(handleSequenceSelect).not.toHaveBeenCalled();
    expect(handleReferencePair).toHaveBeenCalledTimes(1);
    expect(handleReferencePair).toHaveBeenCalledWith(2, 1);
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("button", { name: "生成过渡" })).toBeNull();
  });

  it("uses the open sequence on Ctrl-click and keeps the first choice when cancelled or rejected", () => {
    const { handleReferencePair, handleSequenceSelect } = setup(1);
    fireEvent.click(screen.getByText("造型 2"), { ctrlKey: true });
    expect(handleReferencePair).toHaveBeenCalledWith(1, 2);
    fireEvent.click(screen.getByRole("button", { name: "引用两个序列" }));
    fireEvent.click(screen.getByText("造型 2"));
    handleReferencePair.mockReturnValueOnce(false);
    fireEvent.click(screen.getByText("造型 1"));
    expect(screen.getByRole("status").textContent).toContain("造型 2");
    fireEvent.click(screen.getByRole("button", { name: "取消引用" }));
    fireEvent.click(screen.getByText("造型 2"));
    expect(handleSequenceSelect).toHaveBeenCalledWith(2);
    expect(handleReferencePair).toHaveBeenCalledTimes(2);
  });
});
