// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { singlePointFixture } from "@/app/project/action-sequence/nearest-start.fixture";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import { createEmptyDocument } from "@/app/project/project-document-empty";
import { beginAllStop } from "./all-stop-generation";
import { useChannelTransition } from "./use-channel-transition";
import { toast } from "sonner";
import type { FaderSlotState } from "./use-executor-slots";

const doc = createEmptyDocument({ id: "p", name: "节目", author: "" });
const snapshot = (h: number, modelStatus = 16) => ({
  descriptor: { id: 1, status: modelStatus === 16 ? "ready" : "running" }, live: true, modelStatus, positions: { h },
});
let live = snapshot(100);
const moveTargetModel = vi.fn();
const stopModel = vi.fn();
const actionGo = vi.fn();
/** 离线、报错的模型 */
const away = new Set<number>();
vi.mock("@/app/project/use-project", () => ({ useProject: () => ({ currentProject: { id: "p", document: doc } }) }));
let others: ReturnType<typeof snapshot>[] = [];
vi.mock("./use-controlled-objects", () => ({ useControlledObjects: () => ({ snapshots: [live, ...others] }) }));
vi.mock("@/app/panel/panel-events", () => ({
  panel: { isHardwareEnabled: () => true, getStatus: () => ({ stopBlocked: false }) },
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), warning: vi.fn() } }));

const fixture = () => {
  const slot = (id: number) => ({
    chapterId: "chapter", index: 0, itemKey: String(id), entryId: String(id),
    queuePosition: id - 1, sequence: { id }, runOptions: { nearest: true, reverse: false },
  }) as FaderSlotState;
  const [source, target] = doc.motion.actionSequences;
  const request = {
    from: slot(1), to: slot(2), source: source!, target: target!, previous: { reverse: false }, isCurrent: vi.fn(() => true),
    isAway: (id: number) => away.has(id), awayReason: vi.fn((): string | null => null),
    beforeMove: vi.fn(async () => true), confirmReplan: vi.fn(async () => true),
  };
  const { result, rerender, unmount } = renderHook(() => useChannelTransition());
  const run = async () => {
    let done!: Promise<boolean>;
    await act(async () => {
      done = result.current.run(request);
      await vi.advanceTimersByTimeAsync(0);
    });
    return { done };
  };
  return { result, request, run, rerender, unmount };
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  const pose = (id: number, v1: number): ActionSequenceConfig => ({
    id, name: String(id), trajectoryMode: true, segments: [],
    blocks: [{ kind: "pose", objectId: 1, id: "p", atMs: 0, pose: { v1 } }],
  });
  doc.setup.controlledObjects = [singlePointFixture()];
  doc.motion.actionSequences = [pose(1, 100), pose(2, 500)];
  live = snapshot(100);
  away.clear();
  vi.stubGlobal("csocketApi", { moveTargetModel, stopModel, actionGo });
  moveTargetModel.mockResolvedValue({ success: true });
  stopModel.mockResolvedValue({ success: true });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("推子下一条独立过渡", () => {
  it("应答后等实位到达并停稳，不自动 GO，重复点击不能重复发送", async () => {
    const { run, result, rerender } = fixture();
    const { done } = await run();
    expect(moveTargetModel).toHaveBeenCalledTimes(1);
    expect(await (await run()).done).toBe(false);
    expect(moveTargetModel).toHaveBeenCalledTimes(1);
    live = snapshot(500, 17);
    rerender();
    await act(() => vi.advanceTimersByTimeAsync(1500));
    expect(result.current.active?.phase).toBe("moving");
    live = snapshot(500);
    rerender();
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(await done).toBe(true);
    expect(result.current.active).toBeNull();
    expect(actionGo).not.toHaveBeenCalled();
  });

  it("首尾相同直接到位，不发零速目标", async () => {
    doc.motion.actionSequences[1]!.blocks = structuredClone(doc.motion.actionSequences[0]!.blocks);
    const { run } = fixture();
    expect(await (await run()).done).toBe(true);
    expect(moveTargetModel).not.toHaveBeenCalled();
  });

  it("偏离终点取消后不撤销原准备也不运动，撤销准备期间位置变化不擅自移动", async () => {
    const { run, request, rerender } = fixture();
    live = snapshot(200);
    rerender();
    request.confirmReplan.mockResolvedValue(false);
    expect(await (await run()).done).toBe(false);
    expect(request.beforeMove).not.toHaveBeenCalled();
    live = snapshot(100);
    rerender();
    let released!: (ok: boolean) => void;
    request.beforeMove.mockReturnValue(new Promise((resolve) => { released = resolve; }));
    const { done } = await run();
    live = snapshot(205);
    rerender();
    await act(async () => { released(true); });
    expect(await done).toBe(false);
    expect(moveTargetModel).not.toHaveBeenCalled();
  });

  it.each(["停止", "总停", "主控切换", "未到位超时", "指令失败", "卸载"])("%s 时不会准备下一条", async (reason) => {
    if (reason === "指令失败") moveTargetModel.mockResolvedValue({ success: false });
    const { run, request, result, unmount } = fixture();
    const { done } = await run();
    await act(async () => {
      if (reason === "停止") result.current.stop();
      if (reason === "总停") beginAllStop()();
      if (reason === "主控切换") request.isCurrent.mockReturnValue(false);
      if (reason === "卸载") unmount();
      await vi.advanceTimersByTimeAsync(16000);
    });
    expect(await done).toBe(false);
    if (reason === "总停") expect(stopModel).not.toHaveBeenCalled();
    else expect(stopModel).toHaveBeenCalledWith([{ deviceId: 1 }]);
    expect(actionGo).not.toHaveBeenCalled();
  });

  it("D 应答后仍在减速时保持占用，静止后才退出且不进入已准备", async () => {
    const { run, result, rerender } = fixture();
    const { done } = await run();
    live = snapshot(200, 17);
    rerender();
    await act(async () => {
      result.current.stop();
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(result.current.active?.phase).toBe("stopping");
    expect(await (await run()).done).toBe(false);
    live = snapshot(250);
    rerender();
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(await done).toBe(false);
    expect(result.current.active).toBeNull();
  });

  describe("过渡中有一台离线、报错", () => {
    const second = (h: number, state: { live?: boolean; modelStatus?: number } = {}) =>
      ({ ...snapshot(h), descriptor: { id: 2, status: "ready" }, ...state });
    beforeEach(() => {
      doc.setup.controlledObjects = [singlePointFixture(), { ...singlePointFixture(), id: 2, name: "景片 B" }];
      doc.motion.actionSequences = doc.motion.actionSequences.map((sequence) => ({
        ...sequence, blocks: [...sequence.blocks, { ...sequence.blocks[0]!, id: "q", objectId: 2 } as never],
      }));
      others = [second(100)];
    });
    afterEach(() => { others = []; });

    it("不等它到位，其余到位就算过渡完成", async () => {
      const { run, rerender } = fixture();
      const { done } = await run();
      expect(moveTargetModel).toHaveBeenCalledWith([
        expect.objectContaining({ deviceId: 1 }), expect.objectContaining({ deviceId: 2 }),
      ]);
      away.add(2);
      others = [second(300, { live: false })];
      live = snapshot(500);
      rerender();
      await act(() => vi.advanceTimersByTimeAsync(100));
      expect(await done).toBe(true);
      expect(stopModel).not.toHaveBeenCalled();
    });

    it("安全组开着就中止，停下已经发出去的并写明是哪台；报错的等不到静止也不占着通道", async () => {
      const { run, request, result, rerender } = fixture();
      const { done } = await run();
      away.add(2);
      others = [second(300, { modelStatus: 160 })];
      request.isCurrent.mockReturnValue(false);
      request.awayReason.mockReturnValue("安全组开着，景片 B 报警");
      rerender();
      await act(() => vi.advanceTimersByTimeAsync(2000));
      expect(await done).toBe(false);
      expect(toast.error).toHaveBeenCalledWith("安全组开着，景片 B 报警，已中止过渡");
      expect(stopModel).toHaveBeenCalledWith([{ deviceId: 1 }, { deviceId: 2 }]);
      expect(result.current.active).toBeNull();
    });
  });
});
