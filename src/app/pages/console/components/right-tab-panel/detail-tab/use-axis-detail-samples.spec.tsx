// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AxisDetailFrame } from "@shared/csocket/axis-detail";
import { setLastOpenProjectAck } from "../../../hooks/project-verify";
import { useAxisDetailSamples } from "./use-axis-detail-samples";

const { gate, catalog } = vi.hoisted(() => ({
  gate: { listening: true },
  catalog: { motors: [{ id: "SV", supportsAxisDiagnostics: true }, { id: "basic" }] },
}));
vi.mock("../../../hooks/motor-config", () => ({ getCachedCatalog: () => catalog, loadDeviceCatalog: async () => catalog }));
vi.mock("../../../hooks/plc-runtime-provider", () => ({ useTelemetryListening: () => gate.listening }));

const motors = [{ id: 3, productModel: "SV" }, { id: 9, productModel: "basic" }];
const select = vi.fn(async (_ids: number[], _diagnostics: number[]) => {});
let receive: ((frame: AxisDetailFrame) => void) | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  setLastOpenProjectAck(null);
  gate.listening = true;
  select.mockClear();
  window.csocketApi = {
    setAxisDetailSelection: select,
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

const base = () => receive?.({
  source: "base", receivedAt: Date.now(),
  data: [{ deviceId: 3, actualPosition: 12 }, { deviceId: 9, actualPosition: 0 }],
});

describe("detail acquisition lifetime", () => {
  it("orders interleaved base and deferred diagnostic frames by their actual receive time", () => {
    const { result } = renderHook(() => useAxisDetailSamples(motors));
    act(() => {
      base();
      vi.advanceTimersByTime(100);
      base();
      receive?.({
        source: "diagnostic", receivedAt: Date.now() - 20,
        data: [{ deviceId: 3, motorPhaseCurrent: 2.3 }],
      });
      vi.advanceTimersByTime(100);
    });
    expect(result.current.samples.get(3)?.map(sample => sample.source)).toEqual(["base", "diagnostic", "base"]);
  });

  it("resubscribes without reusing history when a project is reopened with the same axis numbers", () => {
    const { result } = renderHook(() => useAxisDetailSamples(motors));
    act(() => { base(); vi.advanceTimersByTime(200); });
    expect(result.current.samples.get(3)).toHaveLength(1);
    act(() => setLastOpenProjectAck({ success: true }));
    expect(result.current.samples.get(3)).toHaveLength(0);
    expect(select.mock.calls.slice(-2)).toEqual([[[], []], [[3, 9], [3]]]);
  });

  it("keeps selected base readings independently of diagnostic support, including unchanged values", () => {
    const { result, rerender, unmount } = renderHook(({ axes }) => useAxisDetailSamples(axes), {
      initialProps: { axes: motors },
    });
    expect(select).toHaveBeenLastCalledWith([3, 9], [3]);
    act(() => {
      base();
      vi.advanceTimersByTime(100);
      base();
      vi.advanceTimersByTime(100);
    });
    expect(result.current.samples.get(9)?.map(sample => sample.values.actualPosition)).toEqual([0, 0]);
    rerender({ axes: [motors[1]] });
    expect(select).toHaveBeenLastCalledWith([9], []);
    expect(result.current.samples.has(3)).toBe(false);
    expect(result.current.samples.get(9)).toHaveLength(2);
    unmount();
    expect(receive).toBeUndefined();
    expect(select).toHaveBeenLastCalledWith([], []);
  });

  it("expires samples after 30 seconds and marks a PLC interruption without losing the visible history", () => {
    const { result, rerender } = renderHook(() => useAxisDetailSamples(motors));
    act(() => {
      base();
      receive?.({ source: "diagnostic", receivedAt: Date.now(), data: [{ deviceId: 3, motorPhaseCurrent: 2.3 }] });
      receive?.({ source: "diagnostic", receivedAt: Date.now(), data: [] });
      vi.advanceTimersByTime(200);
    });
    expect(result.current.samples.get(3)?.at(-1)).toMatchObject({ source: "diagnostic", reset: true });
    act(() => {
      vi.advanceTimersByTime(30_001);
      base();
      vi.advanceTimersByTime(200);
    });
    expect(result.current.samples.get(3)).toHaveLength(1);
    gate.listening = false;
    rerender();
    expect(result.current.samples.get(3)).toEqual([
      expect.objectContaining({ source: "base", values: { actualPosition: 12 } }),
      expect.objectContaining({ source: "base", reset: true }),
      expect.objectContaining({ source: "diagnostic", reset: true }),
    ]);
    expect(receive).toBeUndefined();
    expect(select).toHaveBeenLastCalledWith([], []);
    gate.listening = true;
    rerender();
    act(() => { base(); vi.advanceTimersByTime(200); });
    expect(result.current.samples.get(3)?.at(-1)).toMatchObject({ source: "base", values: { actualPosition: 12 } });
    expect(result.current.samples.get(3)).toHaveLength(4);
  });
});
