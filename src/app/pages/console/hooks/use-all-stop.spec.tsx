// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { useAllStop } from "./use-all-stop";

const { emergencyStopAll, clearAll, resetAllSlots, allStopAll, plcs } = vi.hoisted(() => ({
  plcs: { current: [] as { name: string; tone: string }[] },
  emergencyStopAll: vi.fn(),
  clearAll: vi.fn(),
  resetAllSlots: vi.fn(),
  allStopAll: vi.fn<() => Promise<boolean>>(),
}));

vi.mock("./use-exec-cards", () => ({ useExecCardActions: () => ({ emergencyStopAll, clearAll }) }));
vi.mock("./use-executor-slots", () => ({ useExecutorSlotActions: () => ({ resetAllSlots }) }));
vi.mock("./plc-runtime-provider", () => ({ usePlcRuntime: () => ({ allStopAll, summary: { plcs: plcs.current } }) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), warning: vi.fn() } }));

afterEach(() => vi.clearAllMocks());

const pressAllStop = async () => {
  const { result } = renderHook(() => useAllStop());
  await act(async () => {
    result.current();
  });
};

describe("useAllStop", () => {
  it.each([true, false])("waits for a hardware stop already sent and never resends it (ack %s)", async (ack) => {
    allStopAll.mockResolvedValue(false);
    let acknowledge!: (accepted: boolean) => void;
    const sent = new Promise<boolean>((resolve) => { acknowledge = resolve; });
    const { result } = renderHook(() => useAllStop());
    act(() => result.current(sent));
    expect(emergencyStopAll).toHaveBeenCalledOnce();
    expect(allStopAll).not.toHaveBeenCalled();
    expect(clearAll).not.toHaveBeenCalled();
    await act(async () => acknowledge(ack));
    expect(clearAll).toHaveBeenCalledTimes(ack ? 1 : 0);
    expect(resetAllSlots).toHaveBeenCalledTimes(ack ? 1 : 0);
    expect(toast.error).toHaveBeenCalledTimes(ack ? 0 : 1);
    if (!ack) expect(toast.error).toHaveBeenCalledWith("总停止失败");
  });

  it("sends the normal stop when React passes a click event", async () => {
    allStopAll.mockResolvedValue(true);
    const { result } = renderHook(() => useAllStop());
    const click: (event: Event) => void = result.current;
    await act(async () => click(new MouseEvent("click")));
    expect(allStopAll).toHaveBeenCalledOnce();
    expect(clearAll).toHaveBeenCalledOnce();
  });
  it("clears the task cards and every fader slot once the PLC accepts the all-stop", async () => {
    allStopAll.mockResolvedValue(true);
    await pressAllStop();
    expect(emergencyStopAll).toHaveBeenCalledTimes(1);
    expect(allStopAll).toHaveBeenCalledTimes(1);
    expect(clearAll).toHaveBeenCalledTimes(1);
    expect(resetAllSlots).toHaveBeenCalledTimes(1);
  });

  it.each([
    [["PLC-02"], "PLC-02 离线，没有确认停止"],
    [["PLC-02", "PLC-05"], "PLC-02、PLC-05 离线，没有确认停止"],
    [["PLC-02", "PLC-03", "PLC-04", "PLC-05"], "PLC-02 等 4 台主控离线，没有确认停止"],
  ])("连着的都确认停止就算成功，离线的 %s 另外提示", async (offline, notice) => {
    plcs.current = [{ name: "PLC-01", tone: "normal" }, { name: "PLC-09", tone: "warning" },
      ...offline.map((name) => ({ name, tone: "offline" }))];
    allStopAll.mockResolvedValue(true);
    await pressAllStop();
    expect(clearAll).toHaveBeenCalledOnce();
    expect(vi.mocked(toast.warning).mock.calls).toEqual([[notice]]);
    plcs.current = [];
  });

  it("keeps the cards and slots when the all-stop fails", async () => {
    allStopAll.mockResolvedValue(false);
    await pressAllStop();
    expect(emergencyStopAll).toHaveBeenCalledTimes(1);
    expect(clearAll).not.toHaveBeenCalled();
    expect(resetAllSlots).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledOnce();
    expect(toast.error).toHaveBeenCalledWith("总停止失败");
  });
});
