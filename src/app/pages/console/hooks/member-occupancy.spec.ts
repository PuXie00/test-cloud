import { describe, expect, it } from "vitest";
import { formatWait, memberOccupancy, occupancyNotice, occupiedMembers } from "./member-occupancy";
import type { ExecCard } from "./use-exec-cards";

const card = (change: Partial<ExecCard> = {}): ExecCard => ({
  id: "c", kind: "sequence", name: "景片就位", source: { kind: "fader", slotIndex: 0, itemKey: "k" },
  durationMs: null, elapsedMs: 0, speedPercent: 100, status: "running", startedAt: 0, emergencyStopped: false,
  sequenceId: 11, sequenceHandle: { actionId: 11, deviceId: [1, 2] }, plcActive: true,
  run: { state: 4, loopCount: 1, loopCountSet: 1, runTimeMs: 72_000, reportedAt: 0 }, ...change,
});
const departures: NonNullable<ExecCard["departures"]> = [
  { objectId: 1, departMs: 0, arriveMs: 62_000, from: {}, to: {}, inPlace: false, controlType: 2, periods: [0, 0, 0] },
  { objectId: 2, departMs: 100_000, arriveMs: 132_000, from: {}, to: {}, inPlace: false, controlType: 2, periods: [0, 0, 0] },
];
const notice = (cards: ExecCard[], id: number) => {
  const occupancy = memberOccupancy(cards, id);
  return occupancy && occupancyNotice(`模型 ${id}`, occupancy);
};

describe("运行中的动作占着哪些模型", () => {
  it("单帧没出发的提示还有多久，已到位的也要等整条结束", () => {
    const running = card({ singleFrame: true, departures });
    expect(notice([running], 2)).toBe("模型 2 在「景片就位」里，0:28 后出发");
    expect(notice([running], 1)).toBe("模型 1 在「景片就位」里，结束后再操作");
    expect(notice([running], 3)).toBeNull();
  });

  it("多帧里停着等的模型一样算占用", () => {
    expect(notice([card({ name: "升降" })], 2)).toBe("模型 2 在「升降」里，结束后再操作");
  });

  it("GO 后还没上报、停止中都占着；停稳、走完、总停后不再上报就放开", () => {
    const occupied = (change: Partial<ExecCard>) => memberOccupancy([card(change)], 1) !== null;
    expect(occupied({ plcActive: undefined, run: undefined })).toBe(true);
    expect(occupied({ status: "stopping" })).toBe(true);
    expect(occupied({ status: "stopped", plcActive: false })).toBe(false);
    expect(occupied({ status: "completed", plcActive: false })).toBe(false);
    // 总停后 PLC 还在上报（减速中）
    expect(occupied({ status: "error", emergencyStopped: true })).toBe(true);
    expect(occupied({ status: "error", emergencyStopped: true, plcActive: false })).toBe(false);
  });

  it("占用没变时返回同一个对象", () => {
    const first = occupiedMembers([card()], new Map());
    expect([...first]).toEqual([[1, "景片就位"], [2, "景片就位"]]);
    expect(occupiedMembers([card({ elapsedMs: 16 })], first)).toBe(first);
    expect(occupiedMembers([card({ status: "stopped", plcActive: false })], first).size).toBe(0);
  });

  it("倒计时不足一秒按一秒", () => {
    expect([0, 1, 999, 1000, 61_200].map(formatWait)).toEqual(["0:00", "0:01", "0:01", "0:01", "1:02"]);
  });
});
