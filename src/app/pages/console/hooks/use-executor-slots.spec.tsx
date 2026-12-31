// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { NearestStartPlan } from "@/app/project/action-sequence/nearest-start";
import { compactSlotRunOptions } from "@/app/project/program-item-run-options";
import { faderToSpeedPercent, SPEED_CEILING_PERCENT } from "./speed-cap";
import type { MemberProblems } from "./member-problems";
import { testSessions } from "./plc-sessions.fixture";
import type { PageItems } from "./program-context";
import {
  deriveFaderSlotPhase,
  ExecutorSlotsProvider,
  programItemKey,
  useExecutorSlotActions,
  useExecutorSlots,
  type SlotRunOptions,
} from "./use-executor-slots";

describe("deriveFaderSlotPhase", () => {
  it("keeps ready when the sequence id and fingerprint still match", () => {
    expect(
      deriveFaderSlotPhase({
        sequenceId: 15,
        fingerprint: "fp-15",
        ready: { sequenceId: 15, fingerprint: "fp-15", startPlan: null, preparedPoses: {} },
        isRunning: false,
      }),
    ).toBe("ready");
  });

  it("returns idle when the slot sequence changes", () => {
    expect(
      deriveFaderSlotPhase({
        sequenceId: 16,
        fingerprint: "fp-16",
        ready: { sequenceId: 15, fingerprint: "fp-15", startPlan: null, preparedPoses: {} },
        isRunning: false,
      }),
    ).toBe("idle");
  });

  it("returns idle when the document fingerprint changes", () => {
    expect(
      deriveFaderSlotPhase({
        sequenceId: 15,
        fingerprint: "fp-15-b",
        ready: { sequenceId: 15, fingerprint: "fp-15-a", startPlan: null, preparedPoses: {} },
        isRunning: false,
      }),
    ).toBe("idle");
  });

  it("prefers running over a leftover ready record", () => {
    expect(
      deriveFaderSlotPhase({
        sequenceId: 15,
        fingerprint: "fp-15",
        ready: { sequenceId: 15, fingerprint: "fp-15", startPlan: null, preparedPoses: {} },
        isRunning: true,
      }),
    ).toBe("running");
  });
});

const pageItemsFor = (
  ids: Array<number | null>,
  chapterId = "ch-1",
  startIndex = 0,
): PageItems => ({
  chapterId,
  startIndex,
  sequences: ids.flatMap((id, index) =>
    id === null
      ? []
      : [{ kind: "sequence" as const, entryId: "item-" + (startIndex + index), channelIndex: index, sequence: { id, name: `S${id}`, durationMs: 1000 } }],
  ),
});

describe("ExecutorSlotsProvider", () => {
  it("切过仿真、总停过的准备连别的章节一起作废，没有主控确认的也去掉；只是掉线重连的留着", () => {
    let pageItems = pageItemsFor([15]);
    const before = testSessions({ 1: [1] }, { 1: {} }).current;
    const after = testSessions({ 1: [1] }, { 1: { id: 9, basis: "切过仿真" } }).current;
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(ExecutorSlotsProvider, { pageItems, sequenceFingerprints: { 15: "fp" } }, children);
    const { result, rerender } = renderHook(() => useExecutorSlots(), { wrapper });
    const first = result.current.faderSlots[0].itemKey;
    act(() => result.current.markSlotReady(first, 15, "fp", null, {}, null, null, { sessions: before }));
    // 掉线、重连：没有这台的会话，或只是换了 id
    act(() => result.current.clearStalePreparations(new Map()));
    act(() => result.current.clearStalePreparations(testSessions({ 1: [1] }, { 1: { id: 5 } }).current));
    expect(result.current.faderSlots[0].phase).toBe("ready");

    pageItems = pageItemsFor([15], "second");
    rerender();
    const second = result.current.faderSlots[0].itemKey;
    expect(result.current.occupiedSlotForSequence(15, second)).toBe(true);
    act(() => {
      result.current.markSlotReady(second, 15, "fp", null, {}, null, null, { sessions: after });
      result.current.clearStalePreparations(after);
    });
    expect(result.current.occupiedSlotForSequence(15, second)).toBe(false);
    expect(result.current.faderSlots[0].readySessions).toBe(after);
    act(() => {
      result.current.markSlotReady(second, 15, "fp", null, {});
      result.current.clearStalePreparations(after);
    });
    expect(result.current.faderSlots[0].phase).toBe("idle");
  });

  describe("准备好以后有模型离线、报错", () => {
    const poses = { 1: { h: 0, p: 0, y: 0 }, 2: { h: 0, p: 0, y: 0 }, 3: { h: 0, p: 0, y: 0 } };
    const plan = (forced: boolean) => ({
      forced, nearest: false, direction: 1, startMode: "at-start", targetFrameMs: 0, transitionSec: 0, prepareTimeMs: 0,
      loopCount: 1, motorLimitScale: 1, members: [],
    }) as NearestStartPlan;
    const offline = (id: number): MemberProblems => new Map([[id, { kind: "offline", label: "离线" }]]);
    const fault = (id: number): MemberProblems => new Map([[id, { kind: "fault", label: "报警" }]]);
    const setup = (safeGroup: boolean, forced = false) => {
      let pageItems = pageItemsFor([15]);
      const { result, rerender } = renderHook(() => ({ slots: useExecutorSlots(), actions: useExecutorSlotActions() }), {
        wrapper: ({ children }: { children: ReactNode }) =>
          createElement(ExecutorSlotsProvider, { pageItems, sequenceFingerprints: { 15: "fp" } }, children),
      });
      const slot = () => result.current.slots.faderSlots[0]!;
      const { itemKey } = slot();
      const track = (problems: MemberProblems) => act(() => result.current.actions.trackMemberProblems(problems));
      const prepare = () => act(() => result.current.slots.markSlotReady(itemKey, 15, "fp", plan(forced), poses, null, null, { safeGroup }));
      const chapter = (id: string) => {
        pageItems = { ...pageItems, chapterId: id };
        rerender();
      };
      prepare();
      return { slot, track, prepare, chapter };
    };

    it("安全组关着：准备留着，不用重新准备；恢复后跟着走", () => {
      const { slot, track } = setup(false);
      track(offline(2));
      expect(slot()).toMatchObject({ phase: "ready", members: [1, 2, 3], heldMembers: [1, 2, 3] });
      track(fault(3));
      track(new Map());
      expect(slot()).toMatchObject({ phase: "ready", members: [1, 2, 3] });
    });

    it("强制轨迹的准备存在主控里：报过错的恢复后也不带，只是掉线的照带", () => {
      const { slot, track, prepare } = setup(false, true);
      track(offline(1));
      track(fault(2));
      track(new Map());
      expect(slot()).toMatchObject({ phase: "ready", members: [1, 3], heldMembers: [1, 2, 3] });
      prepare();
      expect(slot().members).toEqual([1, 2, 3]);
    });

    it("安全组开着：准备作废，设备端的准备还留着等取消；不在当前章节的也一样", () => {
      const { slot, track, chapter } = setup(true);
      chapter("别的章节");
      track(offline(2));
      chapter("ch-1");
      expect(slot()).toMatchObject({ phase: "idle", hasHeldPreparation: true, heldMembers: [1, 2, 3], members: undefined });
      track(new Map());
      expect(slot().phase).toBe("idle");
    });

    it("等准备回执时已经出了问题，回执到了也按规则处理；不在名单里的模型不影响", () => {
      const { slot, track, prepare } = setup(true);
      track(offline(9));
      expect(slot().phase).toBe("ready");
      track(offline(3));
      prepare();
      expect(slot().phase).toBe("idle");
      track(new Map());
      prepare();
      expect(slot().phase).toBe("ready");
    });
  });

  it("invalidates ready when the slot sequence or fingerprint changes, not when the fader moves", () => {
    let pageItems = pageItemsFor([15, 16]);
    let fingerprints: Record<number, string> = { 15: "fp-15", 16: "fp-16" };

    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(ExecutorSlotsProvider, { pageItems, sequenceFingerprints: fingerprints }, children);

    const { result, rerender } = renderHook(() => useExecutorSlots(), { wrapper });
    const key = (index: number) => result.current.faderSlots[index]!.itemKey;

    act(() => {
      result.current.markSlotReady(key(0), 15, "fp-15", null, {});
      result.current.markSlotReady(key(1), 16, "fp-16", null, {});
      result.current.setFaderValue(key(0), 150);
    });
    expect(result.current.faderSlots[0]?.phase).toBe("ready");
    expect(result.current.faderSlots[0]?.faderValue).toBe(150);
    expect(result.current.faderSlots[1]?.phase).toBe("ready");

    fingerprints = { 15: "fp-15-changed", 16: "fp-16" };
    rerender();
    expect(result.current.faderSlots[0]?.phase).toBe("idle");
    expect(result.current.faderSlots[1]?.phase).toBe("ready");

    pageItems = pageItemsFor([99, 16]);
    fingerprints = { 99: "fp-99", 16: "fp-16" };
    rerender();
    expect(result.current.faderSlots[0]?.phase).toBe("idle");
    expect(result.current.faderSlots[1]?.phase).toBe("ready");
  });

  it("maps the fader to the speed range from ready until the run ends", () => {
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(
        ExecutorSlotsProvider,
        { pageItems: pageItemsFor([15, 16]), sequenceFingerprints: { 15: "fp-15", 16: "fp-16" } },
        children,
      );
    const { result } = renderHook(() => useExecutorSlots(), { wrapper });
    const key = (index: number) => result.current.faderSlots[index]!.itemKey;

    act(() => {
      result.current.setFaderValue(key(0), 150);
      result.current.setFaderValue(key(1), 150);
      result.current.markSlotReady(key(0), 15, "fp-15", null, {}, 140);
      result.current.markSlotReady(key(1), 16, "fp-16", null, {}, null);
    });
    // 推子位置保持不动，上半段按 100%–上限换算
    expect(result.current.faderSlots[0]).toMatchObject({ maxSpeedPercent: 140, faderValue: 150, speedPercent: 120 });
    expect(result.current.faderSlots[1]).toMatchObject({ maxSpeedPercent: null, faderValue: 150, speedPercent: faderToSpeedPercent(150, null) });

    act(() => {
      result.current.clearSlotReady(key(0));
      result.current.setSlotRunning(key(0), true);
      result.current.setFaderValue(key(0), 200);
    });
    expect(result.current.faderSlots[0]).toMatchObject({ phase: "running", faderValue: 200, speedPercent: 140 });

    act(() => {
      result.current.setSlotRunning(key(0), false);
    });
    expect(result.current.faderSlots[0]).toMatchObject({ phase: "idle", maxSpeedPercent: null, speedPercent: SPEED_CEILING_PERCENT });
  });

  it("stores the transition while ready and drops it when ready is cleared or the fingerprint changes", () => {
    const plan: NearestStartPlan = {
      forced: false,
      nearest: false,
      direction: 1,
      startMode: "boundary",
      targetFrameMs: 0,
      transitionSec: 3,
      prepareTimeMs: 3000,
      loopCount: 1,
      motorLimitScale: 1,
      members: [],
    };
    const poses = { 1: { h: 10, p: 0, y: 0 } };
    let fingerprints: Record<number, string> = { 15: "fp-15", 16: "fp-16" };
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(
        ExecutorSlotsProvider,
        { pageItems: pageItemsFor([15, 16]), sequenceFingerprints: fingerprints },
        children,
      );
    const { result, rerender } = renderHook(() => useExecutorSlots(), { wrapper });
    const key = (index: number) => result.current.faderSlots[index]!.itemKey;

    act(() => {
      result.current.markSlotReady(key(0), 15, "fp-15", plan, poses);
    });
    expect(result.current.faderSlots[0]?.phase).toBe("ready");
    expect(result.current.faderSlots[0]?.startPlan).toEqual(plan);
    expect(result.current.faderSlots[0]?.preparedPoses).toEqual(poses);
    expect(result.current.faderSlots[1]?.startPlan).toBeNull();
    expect(result.current.faderSlots[1]?.preparedPoses).toBeNull();

    act(() => {
      result.current.setSlotRunning(key(0), true);
    });
    expect(result.current.faderSlots[0]?.phase).toBe("running");
    expect(result.current.faderSlots[0]?.startPlan).toBeNull();
    expect(result.current.faderSlots[0]?.preparedPoses).toBeNull();

    act(() => {
      result.current.setSlotRunning(key(0), false);
    });
    expect(result.current.faderSlots[0]?.phase).toBe("ready");
    expect(result.current.faderSlots[0]?.startPlan).toEqual(plan);
    expect(result.current.faderSlots[0]?.preparedPoses).toEqual(poses);

    act(() => {
      result.current.clearSlotReady(key(0));
    });
    expect(result.current.faderSlots[0]?.phase).toBe("idle");
    expect(result.current.faderSlots[0]?.startPlan).toBeNull();
    expect(result.current.faderSlots[0]?.preparedPoses).toBeNull();

    act(() => {
      result.current.markSlotReady(key(0), 15, "fp-15", plan, poses);
    });
    fingerprints = { 15: "fp-15-next", 16: "fp-16" };
    rerender();
    expect(result.current.faderSlots[0]?.startPlan).toBeNull();
    expect(result.current.faderSlots[0]?.preparedPoses).toBeNull();
  });

  it("reads run options from the program item and reports changes back to the program", () => {
    let pageItems = pageItemsFor([15, 16]);
    const onSlotRunOptionsChange = vi.fn(
      (_chapterId: string, itemIndex: number, runOptions: SlotRunOptions) => {
        pageItems = {
          ...pageItems,
          sequences: pageItems.sequences.map((item, at) =>
            at === itemIndex ? { ...item, runOptions: compactSlotRunOptions(runOptions) } : item,
          ),
        };
      },
    );
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(
        ExecutorSlotsProvider,
        {
          pageItems,
          sequenceFingerprints: { 15: "fp-15", 16: "fp-16", 99: "fp-99" },
          onSlotRunOptionsChange,
        },
        children,
      );
    const { result, rerender } = renderHook(() => useExecutorSlots(), { wrapper });
    const key = (index: number) => result.current.faderSlots[index]!.itemKey;
    expect(result.current.faderSlots[0]?.runOptions).toEqual({
      nearest: false,
      reverse: false,
      safeGroup: false,
    });

    act(() => {
      result.current.setSlotRunOptions(key(0), { nearest: true });
    });
    rerender();
    act(() => {
      result.current.setSlotRunOptions(key(0), { reverse: true });
    });
    rerender();
    expect(onSlotRunOptionsChange).toHaveBeenLastCalledWith("ch-1", 0, {
      nearest: true,
      reverse: true,
      safeGroup: false,
    }, result.current.faderSlots[0]?.entryId);
    act(() => {
      result.current.setSlotRunOptions(key(0), { safeGroup: true });
    });
    rerender();
    expect(result.current.faderSlots[0]?.runOptions).toEqual({
      nearest: true,
      reverse: true,
      safeGroup: true,
    });
    expect(result.current.faderSlots[1]?.runOptions).toEqual({
      nearest: false,
      reverse: false,
      safeGroup: false,
    });

    pageItems = pageItemsFor([99, 16]);
    rerender();
    expect(result.current.faderSlots[0]?.runOptions).toEqual({
      nearest: false,
      reverse: false,
      safeGroup: false,
    });
  });

  it("keeps running, ready, busy and fader state with each chapter's own program item", () => {
    // 两个章节放同样的序列：第 1 章节第 1 项、第 2 章节第 4 项在运行
    let pageItems = pageItemsFor([15, 16, 15, 16], "ch-1");
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(
        ExecutorSlotsProvider,
        { pageItems, sequenceFingerprints: { 15: "fp-15", 16: "fp-16" } },
        children,
      );
    const { result, rerender } = renderHook(() => useExecutorSlots(), { wrapper });
    const phases = () => result.current.faderSlots.slice(0, 4).map((slot) => slot.phase);

    act(() => {
      result.current.syncRunningSlots(
        new Set([programItemKey("ch-1", "item-0", 15), programItemKey("ch-2", "item-3", 16)]),
      );
      result.current.markSlotReady(result.current.faderSlots[1]!.itemKey, 16, "fp-16", null, {}, 140);
      result.current.setFaderValue(result.current.faderSlots[1]!.itemKey, 150);
      result.current.setSlotBusy(result.current.faderSlots[2]!.itemKey, true);
    });
    expect(phases()).toEqual(["running", "ready", "idle", "idle"]);
    expect(result.current.faderSlots[1]).toMatchObject({ faderValue: 150, maxSpeedPercent: 140 });
    expect(result.current.faderSlots[2]?.isBusy).toBe(true);

    pageItems = pageItemsFor([15, 16, 15, 16], "ch-2");
    rerender();
    expect(phases()).toEqual(["idle", "idle", "idle", "running"]);
    expect(result.current.faderSlots[1]).toMatchObject({ faderValue: 100, maxSpeedPercent: null });
    expect(result.current.faderSlots[2]?.isBusy).toBe(false);
    expect(result.current.faderSlots[3]).toMatchObject({ chapterId: "ch-2", itemIndex: 3 });

    pageItems = pageItemsFor([15, 16, 15, 16], "ch-1");
    rerender();
    expect(phases()).toEqual(["running", "ready", "idle", "idle"]);
    expect(result.current.faderSlots[1]?.faderValue).toBe(150);
    expect(result.current.faderSlots[2]?.isBusy).toBe(true);

    // 第 1 章节那一项停了：只有它回到未运行，第 2 章节的仍在运行
    act(() => {
      result.current.syncRunningSlots(new Set([programItemKey("ch-2", "item-3", 16)]));
    });
    expect(phases()).toEqual(["idle", "ready", "idle", "idle"]);
    pageItems = pageItemsFor([15, 16, 15, 16], "ch-2");
    rerender();
    expect(phases()).toEqual(["idle", "idle", "idle", "running"]);
  });

  it("tells pages of the same chapter apart by the item index across the chapter", () => {
    let pageItems = pageItemsFor([15], "ch-1", 0);
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(
        ExecutorSlotsProvider,
        { pageItems, sequenceFingerprints: { 15: "fp-15" } },
        children,
      );
    const { result, rerender } = renderHook(() => useExecutorSlots(), { wrapper });
    act(() => {
      result.current.setSlotRunning(programItemKey("ch-1", "item-12", 15), true);
    });
    expect(result.current.faderSlots[0]?.phase).toBe("idle");

    pageItems = pageItemsFor([15], "ch-1", 12);
    rerender();
    expect(result.current.faderSlots[0]).toMatchObject({ phase: "running", itemIndex: 12, label: "F1" });
  });

  it("always exposes twelve F1–F12 slots", () => {
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(
        ExecutorSlotsProvider,
        { pageItems: pageItemsFor([15]), sequenceFingerprints: { 15: "fp-15" } },
        children,
      );
    const { result } = renderHook(() => useExecutorSlots(), { wrapper });
    expect(result.current.faderSlots).toHaveLength(12);
    expect(result.current.faderSlots.map((slot) => slot.label)).toEqual([
      "F1",
      "F2",
      "F3",
      "F4",
      "F5",
      "F6",
      "F7",
      "F8",
      "F9",
      "F10",
      "F11",
      "F12",
    ]);
    expect(result.current.faderSlots[0]?.sequence?.id).toBe(15);
    expect(result.current.faderSlots[1]?.sequence).toBeNull();
  });

  it("advances each channel by reference, including a second use of the same sequence", () => {
    const original = pageItemsFor([15, 16, 15, 17]);
    const transition = { channelIndex: 0, fromEntryId: "first", toEntryId: "repeat", durationMs: 1500, profilesByObject: {} };
    let bank: PageItems = {
      ...original, channelNotes: ["换景口令", "候场"],
      channelTransitions: [
        { ...transition, channelIndex: 1 },
        { ...transition, toEntryId: "exit" },
        transition,
      ],
      sequences: original.sequences.map((item, i) => ({
        ...item, entryId: ["first", "turn", "repeat", "exit"][i]!, channelIndex: i === 1 ? 1 : 0,
      })),
    };
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(ExecutorSlotsProvider, { pageItems: bank, sequenceFingerprints: { 15: "fp", 16: "other" } }, children);
    const { result, rerender } = renderHook(useExecutorSlots, { wrapper });
    const first = result.current.faderSlots[0]!;
    expect(first).toMatchObject({ entryId: "first", queueLength: 3, channelNote: "换景口令" });
    const repeat = result.current.nextFaderSlot(first)!;
    expect(first.nextTransition).toBe(transition);
    expect(repeat.nextTransition).toBeUndefined();
    expect(repeat).toMatchObject({ index: 0, entryId: "repeat", sequence: { id: 15 }, queuePosition: 1 });
    expect(repeat.itemKey).not.toBe(first.itemKey);
    expect(result.current.adjacentFaderSlot(first, -1)).toBeNull();
    expect(result.current.adjacentFaderSlot(repeat, -1)?.itemKey).toBe(first.itemKey);
    const last = result.current.adjacentFaderSlot(repeat, 1)!;
    expect(last.entryId).toBe("exit");
    expect(result.current.adjacentFaderSlot(last, 1)).toBeNull();
    act(() => result.current.setSlotBusy(repeat.itemKey, true));
    expect(result.current.occupiedSlotForSequence(15, first.itemKey)).toBe(true);
    expect(result.current.occupiedSlotForSequence(15, first.itemKey, undefined, new Set([repeat.itemKey]))).toBe(false);
    act(() => result.current.setSlotBusy(repeat.itemKey, false));
    act(() => result.current.markSlotReady(repeat.itemKey, 15, "fp", null, {}));
    expect(result.current.occupiedSlotForSequence(15, first.itemKey)).toBe(true);
    expect(result.current.occupiedSlotForSequence(15, first.itemKey, undefined, new Set([repeat.itemKey]))).toBe(true);
    bank = { ...bank, selectedEntries: { 0: "repeat" } };
    rerender();
    expect(result.current.faderSlots[0]).toMatchObject({ entryId: "repeat", phase: "ready", nextSequence: { id: 17 } });
    expect(result.current.faderSlots[1]).toMatchObject({ entryId: "turn", queuePosition: 0, channelNote: "候场" });
    expect(result.current.nextFaderSlot(result.current.faderSlots[1]!)).toBeNull();
  });

  it("retains the controller reservation after browsing away, while requiring a new preparation before GO", () => {
    const original = pageItemsFor([15, 17, 16]);
    let bank: PageItems = {
      ...original,
      sequences: original.sequences.map((item, index) => ({
        ...item, entryId: ["first", "second", "peer"][index]!, channelIndex: index === 2 ? 1 : 0,
      })),
    };
    const wrapper = ({ children }: { children: ReactNode }) => createElement(ExecutorSlotsProvider, {
      pageItems: bank, sequenceFingerprints: { 15: "first", 17: "second", 16: "peer" },
    }, children);
    const { result, rerender } = renderHook(() => ({ ...useExecutorSlots(), ...useExecutorSlotActions() }), { wrapper });
    const [first, peer] = result.current.faderSlots;
    act(() => {
      result.current.markSlotReady(first!.itemKey, 15, "first", null, {});
      result.current.markSlotReady(peer!.itemKey, 16, "peer", null, {});
      result.current.invalidateSlotReady(first!.itemKey);
    });
    bank = { ...bank, selectedEntries: { 0: "second" } };
    rerender();
    const selected = result.current.faderSlots[0]!;
    expect(selected).toMatchObject({ entryId: "second", phase: "idle" });
    expect(result.current.preparedSlotForChannel(selected)?.itemKey).toBe(first!.itemKey);
    expect(result.current.occupiedSlotForSequence(15, selected.itemKey)).toBe(true);
    expect(result.current.faderSlots[1]?.phase).toBe("ready");

    bank = { ...bank, selectedEntries: { 0: "first" } };
    rerender();
    expect(result.current.faderSlots[0]).toMatchObject({ phase: "idle", hasHeldPreparation: true });
    act(() => result.current.resetAllSlots());
    expect(result.current.preparedSlotForChannel(first!)).toBeUndefined();
    expect(result.current.occupiedSlotForSequence(15, selected.itemKey)).toBe(false);
  });

  it("expires the prepared entry when its run settings change elsewhere in the program", () => {
    const pageItems = pageItemsFor([15]);
    const key = programItemKey("ch-1", "item-0", 15);
    let entrySettings = new Map([[key, "forward"]]);
    const wrapper = ({ children }: { children: ReactNode }) => createElement(ExecutorSlotsProvider, {
      pageItems, entrySettings, sequenceFingerprints: { 15: "fp" },
    }, children);
    const { result, rerender } = renderHook(useExecutorSlots, { wrapper });
    act(() => result.current.markSlotReady(key, 15, "fp", null, {}));
    expect(result.current.faderSlots[0]?.phase).toBe("ready");
    entrySettings = new Map([[key, "reverse"]]);
    rerender();
    expect(result.current.faderSlots[0]?.phase).toBe("idle");
    entrySettings = new Map([[key, "forward"]]);
    rerender();
    expect(result.current.occupiedSlotForSequence(15, "another-entry")).toBe(false);
  });
});
