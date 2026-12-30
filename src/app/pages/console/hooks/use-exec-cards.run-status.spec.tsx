// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACTION_RUN_STALE_MS, type ActionCardSeed } from "./exec-card-run-status";
import { ExecCardsProvider, useExecCards } from "./use-exec-cards";
import { panel } from "@/app/panel/panel-events";

const { stopSequenceMock } = vi.hoisted(() => ({
  stopSequenceMock: vi.fn(() => Promise.resolve()),
}));

vi.mock("./sequence-execution", () => ({
  stopSequence: stopSequenceMock,
  getSequenceTransport: () => ({}),
}));

type Handler = (msg: unknown) => void;
let emitActionRun: Handler = () => undefined;
const offActionRun = vi.fn();
let api: ReturnType<typeof useExecCards>;

const seed = (actionId: number): ActionCardSeed => ({
  name: `序列${actionId}`,
  source: { kind: "fader", slotIndex: 0, itemKey: "ch#item#" + actionId },
  speedPercent: 100,
  sequenceId: actionId,
  sequenceHandle: { actionId, deviceId: [1] },
  totalMs: 60000,
});

const Probe = () => {
  api = useExecCards();
  return (
    <ul>
      {api.cards.map((card) => (
        <li key={card.id}>
          {`${card.name}|${card.status}|${card.run?.state ?? "-"}|${card.run?.runTimeMs ?? "-"}`}
        </li>
      ))}
    </ul>
  );
};

const report = (items: Record<string, number>[]) =>
  act(() => emitActionRun({ success: true, data: items }));

const running = (overrides: Record<string, number> = {}) => ({
  actionId: 4,
  state: 4,
  loopCount: 1,
  loopCountSet: 1,
  runTime: 1000,
  ...overrides,
});

const rows = () => screen.queryAllByRole("listitem").map((item) => item.textContent);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(100_000);
  stopSequenceMock.mockClear();
  offActionRun.mockClear();
  (window as unknown as { csocketApi: unknown }).csocketApi = {
    onReadActionRun: (cb: Handler) => {
      emitActionRun = cb;
      return offActionRun;
    },
  };
  render(
    <ExecCardsProvider resolveActionSeed={seed}>
      <Probe />
    </ExecCardsProvider>,
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete (window as unknown as { csocketApi?: unknown }).csocketApi;
});

describe("ExecCardsProvider PLC action run status", () => {
  it("总停只标记任务，仍在运动时手动停止单卡才发送动作停止指令", () => {
    const hardware = vi.spyOn(panel, "isHardwareEnabled").mockReturnValue(true);
    try {
      report([running()]);
      const id = api.cards[0]!.id;
      act(() => api.emergencyStopAll());
      expect(api.cards[0]).toMatchObject({ status: "error", emergencyStopped: true });
      report([running({ runTime: 1400 })]);
      expect(stopSequenceMock).not.toHaveBeenCalled();
      act(() => api.stop(id));
      expect(stopSequenceMock).toHaveBeenCalledOnce();
    } finally {
      hardware.mockRestore();
    }
  });
  it("preserves a local task's stop command while another PLC suspends action report listening", () => {
    cleanup();
    const hardware = vi.spyOn(panel, "isHardwareEnabled").mockReturnValue(true);
    try {
      const view = (listen: boolean) => (
        <ExecCardsProvider resolveActionSeed={seed} listenActionReports={listen}><Probe /></ExecCardsProvider>
      );
      const { rerender } = render(view(true));
      report([running()]);
      const id = api.cards[0]!.id;
      rerender(view(false));
      act(() => vi.advanceTimersByTime(ACTION_RUN_STALE_MS * 2));
      act(() => api.stop(id));
      expect(stopSequenceMock).toHaveBeenCalledOnce();
      expect(api.cards[0]?.status).toBe("stopping");
    } finally {
      hardware.mockRestore();
    }
  });
  it("keeps a live task stoppable when the hardware stop is rejected", async () => {
    const hardware = vi.spyOn(panel, "isHardwareEnabled").mockReturnValue(true);
    try {
      report([running()]);
      stopSequenceMock.mockRejectedValueOnce(new Error("PLC 超时"));
      await act(async () => api.stop(api.cards[0]!.id));
      expect(api.cards[0]?.status).toBe("running");
      act(() => vi.advanceTimersByTime(ACTION_RUN_STALE_MS + 200));
      expect(api.cards[0]?.status).toBe("stopped");
    } finally {
      hardware.mockRestore();
    }
  });
  it("准备上报不补建任务卡，进入回轨迹后才补建", () => {
    report([running({ state: 1, runTime: 0 })]);
    expect(rows()).toEqual([]);
    report([running({ state: 2, runTime: 0 })]);
    expect(rows()).toEqual(["序列4|running|2|0"]);
  });

  it("updates the launched card instead of adding a second one", () => {
    act(() => {
      api.launch({
        kind: "sequence",
        name: "开幕",
        durationMs: null,
        source: { kind: "fader", slotIndex: 0 },
        sequenceId: 4,
        sequenceHandle: { actionId: 4, deviceId: [1] },
      });
    });
    report([running()]);
    expect(rows()).toEqual(["开幕|running|4|1000"]);
  });

  it("keeps one card when the PLC reports the action before the GO reply launches it", () => {
    report([running({ state: 2, runTime: 0 })]);
    expect(rows()).toEqual(["序列4|running|2|0"]);
    let launchedId = "";
    act(() => {
      launchedId = api.launch({
        kind: "sequence",
        name: "开幕",
        durationMs: null,
        source: { kind: "fader", slotIndex: 0 },
        sequenceId: 4,
        sequenceHandle: { actionId: 4, deviceId: [1] },
        trajectoryMode: true,
        reverse: true,
      });
    });
    expect(rows()).toEqual(["开幕|running|2|0"]);
    expect(api.cards[0]).toMatchObject({ id: launchedId, reverse: true, trajectoryMode: true, plcActive: true });
    report([running({ runTime: 300 })]);
    expect(rows()).toEqual(["开幕|running|4|300"]);
  });

  it("正常完成后释放动作，只留下 C 键记录，重新执行和总停都会清除记录", () => {
    const itemKey = "ch#item#4";
    report([running({ runTime: 59970 })]);
    act(() => vi.advanceTimersByTime(ACTION_RUN_STALE_MS + 200));
    expect(rows()).toEqual([]);
    expect(api.completedByItem.get(itemKey)).toMatchObject({ sequenceId: 4, deviceIds: [1] });
    report([running({ runTime: 60000 })]);
    expect(api.completedByItem.size).toBe(0);
    act(() => vi.advanceTimersByTime(ACTION_RUN_STALE_MS + 200));
    expect(api.completedByItem.size).toBe(1);
    act(() => api.emergencyStopAll());
    expect(api.completedByItem.size).toBe(0);
    expect(stopSequenceMock).not.toHaveBeenCalled();
  });

  it("最后几帧没报上来也自动结束，不留继续 / 结束，也不下发指令", () => {
    report([running({ loopCount: 0, runTime: 59300 })]);
    act(() => vi.advanceTimersByTime(ACTION_RUN_STALE_MS + 200));
    expect(rows()).toEqual([]);
    expect(api.completedByItem.size).toBe(1);
    expect(stopSequenceMock).not.toHaveBeenCalled();
  });

  it("counts an endless loop that goes silent as stopped, since it never ends by itself", () => {
    report([running({ loopCountSet: 0 })]);
    act(() => vi.advanceTimersByTime(ACTION_RUN_STALE_MS + 200));
    expect(rows()).toEqual(["序列4|stopped|4|1000"]);
  });

  it("中途静默保留原任务，恢复上报时可继续更新", () => {
    report([running()]);
    act(() => vi.advanceTimersByTime(ACTION_RUN_STALE_MS + 200));
    expect(rows()).toEqual(["序列4|stopped|4|1000"]);
    expect(api.completedByItem.size).toBe(0);
    report([running({ state: 1, runTime: 0 })]);
    expect(rows()).toEqual(["序列4|stopped|4|1000"]);
    report([running({ state: 2, runTime: 900 })]);
    expect(rows()).toEqual(["序列4|running|2|900"]);
  });

  it("断联前的末帧不能在恢复监听后自动释放任务", () => {
    cleanup();
    const view = (listen: boolean) => (
      <ExecCardsProvider resolveActionSeed={seed} listenActionReports={listen}><Probe /></ExecCardsProvider>
    );
    const { rerender } = render(view(true));
    report([running({ runTime: 60000 })]);
    rerender(view(false));
    act(() => vi.advanceTimersByTime(ACTION_RUN_STALE_MS * 2));
    expect(api.cards[0]?.status).toBe("running");
    rerender(view(true));
    act(() => vi.advanceTimersByTime(ACTION_RUN_STALE_MS + 200));
    expect(api.cards[0]?.status).toBe("stopped");
    expect(api.completedByItem.size).toBe(0);
  });

  it("反向执行缺失帧位置不能当成零帧结束", () => {
    act(() => { api.launch({ ...seed(4), kind: "sequence", durationMs: null, reverse: true }); });
    report([{ actionId: 4, state: 4, loopCount: 1, loopCountSet: 1 }]);
    act(() => vi.advanceTimersByTime(ACTION_RUN_STALE_MS + 200));
    expect(api.cards[0]?.status).toBe("stopped");
    expect(api.completedByItem.size).toBe(0);
  });

  it("keeps the card running while reports keep arriving", () => {
    report([running()]);
    for (let step = 0; step < 5; step += 1) {
      act(() => vi.advanceTimersByTime(ACTION_RUN_STALE_MS - 100));
      report([running({ runTime: 2000 + step })]);
    }
    expect(rows()).toEqual(["序列4|running|4|2004"]);
  });

  it("stays stopping for as long as the PLC reports the action, however long it decelerates", () => {
    report([running()]);
    act(() => api.stop(api.cards[0]!.id));
    expect(stopSequenceMock).toHaveBeenCalledTimes(1);
    for (let step = 0; step < 100; step += 1) {
      act(() => vi.advanceTimersByTime(50));
      report([running({ runTime: 1100 + step })]);
    }
    expect(rows()).toEqual(["序列4|stopping|4|1199"]);
    act(() => vi.advanceTimersByTime(ACTION_RUN_STALE_MS + 200));
    expect(rows()).toEqual(["序列4|stopped|4|1199"]);
  });

  it("refuses close until the action has really stopped", () => {
    report([running()]);
    const id = api.cards[0]!.id;
    act(() => api.close(id));
    expect(rows()).toEqual(["序列4|running|4|1000"]);

    act(() => api.stop(id));
    report([running()]);
    act(() => api.close(id));
    expect(rows()).toEqual(["序列4|stopping|4|1000"]);

    act(() => vi.advanceTimersByTime(ACTION_RUN_STALE_MS + 200));
    expect(rows()).toEqual(["序列4|stopped|4|1000"]);
    act(() => api.close(id));
    expect(rows()).toEqual([]);
    expect(stopSequenceMock).toHaveBeenCalledOnce();
    expect(api.completedByItem.size).toBe(0);
  });

  it("settles a locally launched card the PLC never reported shortly after stop", () => {
    act(() => {
      api.launch({
        kind: "sequence",
        name: "开幕",
        durationMs: null,
        source: { kind: "fader", slotIndex: 0 },
        sequenceId: 4,
        sequenceHandle: { actionId: 4, deviceId: [1] },
      });
    });
    act(() => api.stop(api.cards[0]!.id));
    expect(rows()).toEqual(["开幕|stopping|-|-"]);
    act(() => vi.advanceTimersByTime(ACTION_RUN_STALE_MS + 200));
    expect(rows()).toEqual(["开幕|stopped|-|-"]);
  });

  it("closes cards that already came to rest without stopping them again", () => {
    report([running(), running({ actionId: 5 })]);
    act(() => vi.advanceTimersByTime(ACTION_RUN_STALE_MS + 200));
    const [first, second] = api.cards;
    act(() => api.close(first!.id));
    act(() => api.close(second!.id, { release: false }));
    expect(stopSequenceMock).not.toHaveBeenCalled();
    expect(rows()).toEqual([]);
  });

  it("keeps an emergency-stopped card until the PLC goes silent", () => {
    report([running()]);
    const id = api.cards[0]!.id;
    act(() => api.emergencyStopAll());
    report([running()]);
    act(() => api.close(id));
    expect(rows()).toEqual(["序列4|error|4|1000"]);
    act(() => vi.advanceTimersByTime(ACTION_RUN_STALE_MS + 200));
    act(() => api.close(id));
    expect(rows()).toEqual([]);
  });

  it("clears every card after the all-stop, keeping one the PLC still reports until it goes silent", () => {
    report([running({ actionId: 5 })]);
    act(() => vi.advanceTimersByTime(ACTION_RUN_STALE_MS + 200));
    report([running()]);
    act(() => api.emergencyStopAll());
    act(() => api.clearAll());
    expect(stopSequenceMock).not.toHaveBeenCalled();
    expect(rows()).toEqual(["序列4|error|4|1000"]);
    // 减速中还在上报：不补建、不恢复运行
    act(() => vi.advanceTimersByTime(50));
    report([running({ runTime: 1050 })]);
    expect(rows()).toEqual(["序列4|error|4|1050"]);
    act(() => vi.advanceTimersByTime(ACTION_RUN_STALE_MS + 200));
    expect(rows()).toEqual([]);
  });

  it("does not change speed during the transition state or while stopping", () => {
    report([running({ state: 2 })]);
    act(() => api.setSpeed(api.cards[0]!.id, 150));
    expect(api.cards[0]!.speedPercent).toBe(100);
    report([running()]);
    act(() => api.setSpeed(api.cards[0]!.id, 150));
    expect(api.cards[0]!.speedPercent).toBe(150);
    act(() => api.stop(api.cards[0]!.id));
    act(() => api.setSpeed(api.cards[0]!.id, 60));
    expect(api.cards[0]!.speedPercent).toBe(150);
  });
});
