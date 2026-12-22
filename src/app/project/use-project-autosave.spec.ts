// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import type { ProjectRecoveryAPI, RecoveryCapture } from "@shared/project/recovery";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useProjectAutosave } from "./use-project-autosave";

const capture = { drafts: [{ sequenceId: 4, base: null, draft: {} }] } as RecoveryCapture;
const request = () => ({ name: "联排", capture });

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Reflect.deleteProperty(window, "projectAPI");
});

const setup = () => {
  vi.useFakeTimers();
  const point = { id: "auto", kind: "auto" as const, createdAt: "2026-11-30T12:00:00Z", draftCount: 1, baseRevision: null };
  const write = vi.fn<ProjectRecoveryAPI["write"]>().mockResolvedValue({ ok: true, data: point });
  const discard = vi.fn<ProjectRecoveryAPI["discard"]>().mockResolvedValue({ ok: true, data: null });
  Object.defineProperty(window, "projectAPI", {
    configurable: true,
    value: { recovery: { write, discard } },
  });
  const hook = renderHook(({ revision, blocked }) => useProjectAutosave("联排", revision, blocked, request), {
    initialProps: { revision: 1, blocked: false },
  });
  return { ...hook, write, discard, point };
};

const advance = (time: number) => act(async () => { await vi.advanceTimersByTimeAsync(time); });

describe("project autosave", () => {
  it("waits for editing to settle and reports the capture time", async () => {
    const { rerender, result, write, point } = setup();
    await advance(2_500);
    rerender({ revision: 2, blocked: false });
    await advance(2_999);
    expect(write).not.toHaveBeenCalled();
    await advance(1);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith({ name: "联排", capture });
    expect(result.current.status).toEqual({ state: "saved", savedAt: point.createdAt });
  });

  it("writes completed edits at the deadline even while changes keep arriving", async () => {
    const { rerender, write } = setup();
    for (let revision = 2; revision <= 15; revision += 1) {
      await advance(2_000);
      rerender({ revision, blocked: false });
    }
    await advance(1_999);
    expect(write).not.toHaveBeenCalled();
    await advance(1);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("keeps the last successful time across failed writes", async () => {
    const { rerender, result, write, point } = setup();
    await advance(3_000);
    write.mockResolvedValueOnce({ ok: false, code: "DISK_FULL", message: "磁盘已满" });
    rerender({ revision: 2, blocked: false });
    await advance(3_000);
    expect(result.current.status).toEqual({ state: "error", savedAt: point.createdAt, error: "磁盘已满" });
    await advance(30_000);
    expect(result.current.status.state).toBe("saved");
  });

  it("renames only after the write in progress, then clears the draft under the new name", async () => {
    const { result, write, discard, point } = setup();
    let finishWrite!: () => void;
    write.mockImplementationOnce(() => new Promise((resolve) => { finishWrite = () => resolve({ ok: true, data: point }); }));
    await advance(3_000);
    expect(write).toHaveBeenCalledTimes(1);
    const rename = vi.fn(async () => "首演版");
    const moved = result.current.move("联排", rename);
    await advance(0);
    expect(rename).not.toHaveBeenCalled();
    finishWrite();
    await act(async () => { await moved; });
    expect(rename).toHaveBeenCalledOnce();
    await act(async () => { await result.current.discard("首演版"); });
    expect(discard).toHaveBeenLastCalledWith({ name: "首演版" });
  });
});
