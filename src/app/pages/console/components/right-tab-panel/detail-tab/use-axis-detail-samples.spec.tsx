// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AXIS_DETAIL_POLL_INTERVAL_MS as period, type AxisDetailFrame } from "@shared/csocket/axis-detail";
import type { AxisInfo } from "@shared/csocket/axis-info";
import type { CppAckResult } from "@shared/csocket/types";
import { setLastOpenProjectAck } from "../../../hooks/project-verify";
import { readingAt } from "./axis-detail-metrics";
import { AXIS_DETAIL_STALE_MS } from "./axis-detail-series";
import { useAxisDetailSamples } from "./use-axis-detail-samples";

const { gate, catalog } = vi.hoisted(() => ({
  gate: { listening: true, offline: new Set<number>() as ReadonlySet<number> },
  catalog: { motors: [{ id: "SV", supportsAxisDiagnostics: true }, { id: "basic" }] },
}));
vi.mock("../../../hooks/motor-config", () => ({ getCachedCatalog: () => catalog, loadDeviceCatalog: async () => catalog }));
vi.mock("../../../hooks/plc-runtime-provider", () => ({
  useTelemetryListening: () => gate.listening, useOfflineDeviceIds: () => gate.offline,
}));

const motors = [{ id: 3, productModel: "SV" }, { id: 9, productModel: "basic" }, { id: 4, productModel: "SV" }];
const select = vi.fn(async (_ids: number[]) => {});
type Ack = CppAckResult<AxisInfo>;
const read = vi.fn<NonNullable<Window["csocketApi"]>["readAxisDiagnosticsPolling"]>();
let receive: ((frame: AxisDetailFrame) => void) | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  setLastOpenProjectAck(null);
  gate.listening = true;
  gate.offline = new Set();
  select.mockClear();
  read.mockReset().mockResolvedValue({ success: true, data: [] });
  window.csocketApi = {
    setAxisDetailSelection: select, readAxisDiagnosticsPolling: read,
    onAxisDetailFrame(cb) {
      receive = cb;
      return () => { receive = undefined; };
    },
  } as Window["csocketApi"];
});
afterEach(() => {
  cleanup();
  delete window.csocketApi;
  vi.useRealTimers();
});

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const base = () => receive?.({
  source: "base", receivedAt: Date.now(),
  data: [{ deviceId: 3, actualPosition: 12 }, { deviceId: 9, actualPosition: 0 }],
});
const ack = (...ids: number[]): Ack => ({
  success: true, data: ids.map(deviceId => ({ deviceId, motorPhaseCurrent: deviceId })),
});
function deferRead() {
  let resolve!: (reply: Ack) => void;
  read.mockImplementationOnce(() => new Promise<Ack>(done => { resolve = done; }));
  return (reply: Ack) => act(async () => { resolve(reply); });
}

describe("detail acquisition lifetime", () => {
  it("requests all supported axes in one batch and samples unchanged base values independently", async () => {
    read.mockResolvedValue(ack(4, 3, 9, 18));
    const start = Date.now();
    const { result, rerender, unmount } = renderHook(({ axes }) => useAxisDetailSamples(axes), {
      initialProps: { axes: motors.slice(0, 1) },
    });
    rerender({ axes: motors });
    expect(select).toHaveBeenLastCalledWith([3, 9, 4]);
    act(base);
    await advance(period - 1);
    expect(read).not.toHaveBeenCalled();
    await advance(1);
    act(base);
    await advance(period);
    const selected = [{ deviceId: 3 }, { deviceId: 4 }];
    expect(read.mock.calls).toEqual([[selected], [selected]]);
    expect(result.current.samples.get(3)).toContainEqual({
      at: start + period, source: "diagnostic", values: { motorPhaseCurrent: 3 },
    });
    expect(result.current.samples.get(4)?.[0].values.motorPhaseCurrent).toBe(4);
    expect(result.current.samples.get(9)?.map(sample => sample.values.actualPosition)).toEqual([0, 0]);
    expect(result.current.samples.has(18)).toBe(false);
    unmount();
    expect(receive).toBeUndefined();
    expect(select).toHaveBeenLastCalledWith([]);
    await advance(1000);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("keeps an overlapping axis's history but discards the old selection's pending reply", async () => {
    read.mockResolvedValueOnce(ack(3, 4));
    const finish = deferRead();
    const { result, rerender } = renderHook(({ axes }) => useAxisDetailSamples(axes), { initialProps: { axes: motors } });
    await advance(period * 2);
    rerender({ axes: [motors[2]] });
    await advance(period * 3);
    expect(read).toHaveBeenCalledTimes(2);
    await finish({ success: true, data: [{ deviceId: 4, motorPhaseCurrent: 999 }] });
    read.mockResolvedValueOnce(ack(4));
    await advance(period * 3);
    expect(read.mock.calls[2]).toEqual([[{ deviceId: 4 }]]);
    expect(result.current.samples.has(3)).toBe(false);
    expect(result.current.samples.get(4)?.map(sample => sample.values.motorPhaseCurrent)).toEqual([4, 4]);
  });

  it("ignores failed, rejected and empty replies and lets each missing axis expire on its own", async () => {
    read.mockResolvedValueOnce(ack(3, 4))
      .mockResolvedValueOnce({ success: false, data: [{ deviceId: 4, motorPhaseCurrent: 999 }] })
      .mockRejectedValueOnce(new Error("IPC timeout"))
      .mockResolvedValueOnce(ack())
      .mockResolvedValue(ack(3));
    const { result } = renderHook(() => useAxisDetailSamples(motors));
    await advance(AXIS_DETAIL_STALE_MS + 600);
    const latest = result.current;
    expect(readingAt(latest.samples.get(3), "motorPhaseCurrent", "diagnostic", latest.now)).toBe(3);
    expect(latest.samples.get(4)?.map(sample => sample.values.motorPhaseCurrent)).toEqual([4]);
    expect(readingAt(latest.samples.get(4), "motorPhaseCurrent", "diagnostic", latest.now)).toBeUndefined();
    expect(latest.samples.get(3)?.some(sample => sample.reset)).toBe(false);
  });

  it("resubscribes without accepting the prior project's diagnostics when it reopens with the same axes", async () => {
    const finish = deferRead();
    const { result } = renderHook(() => useAxisDetailSamples(motors));
    act(base);
    await advance(200);
    expect(result.current.samples.get(3)).toHaveLength(1);
    act(() => setLastOpenProjectAck({ success: true }));
    expect(select.mock.calls.slice(-2)).toEqual([[[]], [[3, 9, 4]]]);
    await finish(ack(3, 4));
    await advance(200);
    expect(result.current.samples.get(3)).toHaveLength(0);
  });

  it("serializes old and new mounts and never delivers a late response across them", async () => {
    const finish = deferRead();
    const first = renderHook(() => useAxisDetailSamples(motors));
    await advance(period);
    first.unmount();
    const second = renderHook(() => useAxisDetailSamples(motors));
    await advance(period * 2);
    expect(read).toHaveBeenCalledTimes(1);
    await finish(ack(3, 4));
    await advance(period * 2);
    expect(read).toHaveBeenCalledTimes(3);
    expect(second.result.current.samples.get(3)).toHaveLength(0);
  });

  it("一台主控离线只断开它自己电机的曲线，别的继续采样；恢复后接着采", async () => {
    read.mockImplementation(async (items) => ack(...items.map(({ deviceId }: { deviceId: number }) => deviceId)));
    const { result, rerender } = renderHook(({ axes }) => useAxisDetailSamples(axes), { initialProps: { axes: motors } });
    act(base);
    await advance(period);
    expect(read).toHaveBeenLastCalledWith([{ deviceId: 3 }, { deviceId: 4 }]);
    gate.offline = new Set([4]);
    rerender({ axes: motors });
    await advance(period);
    expect(read).toHaveBeenLastCalledWith([{ deviceId: 3 }]);
    expect(result.current.samples.get(4)?.some(sample => sample.reset)).toBe(true);
    expect(result.current.samples.get(3)?.some(sample => sample.reset)).toBe(false);
    gate.offline = new Set();
    rerender({ axes: motors });
    await advance(period);
    expect(read).toHaveBeenLastCalledWith([{ deviceId: 3 }, { deviceId: 4 }]);
  });

  it("stops during PLC interruptions, keeps 30 seconds of history and resumes only the selected sources", async () => {
    const finish = deferRead();
    const { result, rerender } = renderHook(({ axes }) => useAxisDetailSamples(axes), { initialProps: { axes: motors } });
    act(base);
    await advance(period);
    gate.listening = false;
    rerender({ axes: motors });
    expect(receive).toBeUndefined();
    expect(select).toHaveBeenLastCalledWith([]);
    await finish(ack(3, 4));
    await advance(200);
    expect(read).toHaveBeenCalledTimes(1);
    expect(result.current.samples.get(3)).toEqual([
      expect.objectContaining({ source: "base", values: { actualPosition: 12 } }),
      expect.objectContaining({ source: "base", reset: true }),
      expect.objectContaining({ source: "diagnostic", reset: true }),
    ]);
    await advance(30_001);
    expect(result.current.samples.get(3)).toEqual([]);
    gate.listening = true;
    rerender({ axes: [motors[1]] });
    expect(select).toHaveBeenLastCalledWith([9]);
    act(base);
    await advance(200);
    expect(read).toHaveBeenCalledTimes(1);
    expect(result.current.samples.get(9)?.map(sample => sample.values.actualPosition)).toEqual([0]);
  });
});
