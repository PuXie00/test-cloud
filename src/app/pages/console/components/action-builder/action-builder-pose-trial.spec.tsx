// @vitest-environment jsdom
import { act, cleanup, fireEvent } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BALLS, LEDS, rowOf } from "./rehearsal-stage.fixture";
import {
  builder, changedSince, closeStage, openStage, panel, poseAt, poses, selectedBlockIds, selection, undo,
} from "./rehearsal-stage.harness";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/app/viz3d", () => ({ getViz3DEngine: () => ({}) }));

/** 「花开」里球一排比一排晚 0.5 秒到：前排 16 秒，后排 17.5 秒 */
const [front, frontNext] = BALLS.filter((id) => rowOf(id) === 0) as [number, number];
const back = BALLS.find((id) => rowOf(id) === 3)!;
const middle = BALLS.find((id) => rowOf(id) === 1)!;

/** 像 3D 里点一台：全局选中先变，再告诉动作编辑器点到了谁 */
const pick = (...ids: number[]) =>
  act(() => {
    selection().replaceSelection(ids);
    builder().handleViewportObjectsPick(ids, true);
  });
/** 在 3D 里拖这几台的手柄，都停到 to */
const drag = (ids: readonly number[], to: number) => {
  act(() => void builder().handlePosePreviewDragStart(new Map(ids.map((id) => [id, { v1: 100 }]))));
  act(() => builder().handlePosePreviewDrag(ids.map((objectId) => ({ objectId, values: { v1: to } }))));
  act(() => builder().handlePosePreviewDragEnd(true));
};
const pending = () => [...(builder().posePreview?.values.keys() ?? [])];

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  closeStage();
});

describe("3D 里改着位姿时点别的模型", () => {
  it("点到到得早晚不同的模型，游标跟过去，修改不丢；更新时各写回自己那一个，一步撤销", async () => {
    await openStage({ sequence: "花开" });
    const before = poses();
    act(() => builder().handleCursorChange(16000));
    pick(front);
    drag([front], 3000);
    for (const [id, cursorMs] of [[frontNext, 16000], [middle, 16500], [back, 17500], [front, 16000], [back, 17500]] as const) {
      pick(id);
      expect([selectedBlockIds(), builder().cursorMs]).toEqual([[`s16-${id}`], cursorMs]);
      expect(pending()).toEqual([front]);
    }
    expect(panel().getByRole("button", { name: "更新 1 个位姿" })).toBeTruthy();
    drag([back], 2500);
    expect(pending()).toEqual([front, back]);
    fireEvent.click(panel().getByRole("button", { name: "更新 2 个位姿" }));
    expect(builder().posePreview).toBeNull();
    expect(changedSince(before)).toEqual([`s16-${front}`, `s16-${back}`].sort());
    expect([poseAt("s16", front).pose.v1, poseAt("s16", back).pose.v1]).toEqual([3000, 2500]);
    expect(toast.success).toHaveBeenCalledWith("已更新 2 个物体的位姿");
    // 选中的还是 3D 里正选着的那台：不把先改的那台带进来一起拖
    expect(selectedBlockIds()).toEqual([`s16-${back}`]);
    undo();
    expect(changedSince(before)).toEqual([]);
  });

  it("错峰的一批一起改着，点别的模型后还是更新它们，不变成在游标处添加", async () => {
    await openStage({ sequence: "花开" });
    const before = poses();
    act(() => builder().handleCursorChange(17500));
    pick(front, back);
    drag([front, back], 2800);
    pick(middle);
    expect(builder().cursorMs).toBe(16500);
    expect(panel().getByRole("button", { name: "更新 2 个位姿" })).toBeTruthy();
    act(() => builder().handleCreatePose([]));
    expect(changedSince(before)).toEqual([`s16-${front}`, `s16-${back}`].sort());
    expect([selectedBlockIds(), builder().cursorMs]).toEqual([[`s16-${middle}`], 16500]);
  });

  it("要新加的，点别的模型后仍加在开始拖的那一刻", async () => {
    await openStage({ sequence: "花开" });
    act(() => builder().handleCursorChange(16500));
    act(() => selection().replaceSelection([LEDS[0]!]));
    drag([LEDS[0]!], 2000);
    pick(back);
    expect(builder().cursorMs).toBe(17500);
    drag([back], 2500);
    fireEvent.click(panel().getByRole("button", { name: "更新 1 个、添加 1 个位姿" }));
    const added = builder().sequence!.blocks.filter(
      (block) => block.kind === "pose" && block.objectId === LEDS[0] && block.atMs > 10000 && block.atMs < 26000,
    );
    expect(added).toMatchObject([{ atMs: 16500, pose: { v1: 2000 } }]);
    expect(poseAt("s16", back).pose.v1).toBe(2500);
  });

  it("双击模型不跳走；挪了游标才放弃", async () => {
    await openStage({ sequence: "花开" });
    act(() => builder().handleCursorChange(20000));
    pick(front);
    drag([front], 3000);
    act(() => builder().handleViewportObjectDoubleClick(back));
    expect([builder().cursorMs, pending()]).toEqual([20000, [front]]);
    act(() => builder().handleCursorChange(21000));
    expect(builder().posePreview).toBeNull();
    act(() => builder().handleViewportObjectDoubleClick(back));
    expect(builder().cursorMs).toBe(17500);
  });

  it("拖了又拖回原处，更新就是收起，不留一步撤销", async () => {
    await openStage({ sequence: "花开" });
    act(() => builder().handleCursorChange(16000));
    pick(front);
    drag([front], 100);
    const before = builder().sequence;
    act(() => builder().handleCreatePose([front]));
    expect(builder().posePreview).toBeNull();
    expect(builder().sequence).toBe(before);
    expect(builder().canUndoEdit).toBe(false);
  });
});
