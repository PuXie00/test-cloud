// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SequencePreviewValue } from "../../hooks/use-sequence-preview";
import { SequencePreviewBar } from "./sequence-preview-bar";

const { preview, play, pause, stopPreview, setCursorMs, setMultiplier } = vi.hoisted(() => {
  const play = vi.fn();
  const pause = vi.fn();
  const stopPreview = vi.fn();
  const setCursorMs = vi.fn();
  const setMultiplier = vi.fn();
  const preview: { current: SequencePreviewValue } = {
    current: {
      sequenceId: 1,
      cursorMs: 5200,
      isPlaying: false,
      holdMode: false,
      faderPercent: 100,
      multiplier: 1,
      totalMs: 12300,
      resolved: null,
      timeline: null,
      startPreview: vi.fn(),
      togglePreview: vi.fn(),
      stopPreview,
      setCursorMs,
      play,
      pause,
      setMultiplier,
    },
  };
  return { preview, play, pause, stopPreview, setCursorMs, setMultiplier };
});

vi.mock("../../hooks/use-sequence-preview", () => ({
  useSequencePreview: () => preview.current,
}));

const resetPreview = () => {
  preview.current = {
    ...preview.current,
    sequenceId: 1,
    cursorMs: 5200,
    isPlaying: false,
    holdMode: false,
    faderPercent: 100,
    multiplier: 1,
    totalMs: 12300,
    resolved: null,
    timeline: null,
    play,
    pause,
    stopPreview,
    setCursorMs,
    setMultiplier,
  };
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  resetPreview();
});

describe("SequencePreviewBar", () => {
  it("renders 00:05.2 / 00:12.3", () => {
    render(<SequencePreviewBar />);
    expect(screen.getByText("00:05.2 / 00:12.3")).toBeTruthy();
  });

  it("play button label flips with isPlaying", () => {
    const { rerender } = render(<SequencePreviewBar />);
    expect(screen.getByRole("button", { name: "播放" })).toBeTruthy();
    preview.current = { ...preview.current, isPlaying: true };
    rerender(<SequencePreviewBar />);
    expect(screen.getByRole("button", { name: "暂停" })).toBeTruthy();
  });

  it("paused at the end shows 重新播放 and click calls play", () => {
    preview.current = { ...preview.current, cursorMs: 12300, totalMs: 12300, isPlaying: false };
    render(<SequencePreviewBar />);
    const replay = screen.getByRole("button", { name: "重新播放" });
    expect(replay).toBeTruthy();
    fireEvent.click(replay);
    expect(play).toHaveBeenCalledTimes(1);
    expect(pause).not.toHaveBeenCalled();
  });

  it("clicking close calls stopPreview", () => {
    render(<SequencePreviewBar />);
    const close = screen.getByRole("button", { name: "退出预览" });
    expect(close.dataset.panelCommand).toBe("Escape");
    fireEvent.click(close);
    expect(stopPreview).toHaveBeenCalledTimes(1);
  });

  it("Escape keydown on window calls stopPreview", () => {
    render(<SequencePreviewBar />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(stopPreview).toHaveBeenCalledTimes(1);
  });

  it("leaves Escape to the focused dialog or field before exiting preview", () => {
    render(<><SequencePreviewBar /><div role="dialog"><button type="button">取消</button></div><input aria-label="备注" /></>);
    fireEvent.keyDown(screen.getByRole("button", { name: "取消" }), { key: "Escape" });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "备注" }), { key: "Escape" });
    expect(stopPreview).not.toHaveBeenCalled();
  });

  it("从头预览时，右侧读数连续累计过渡和序列时长", () => {
    const timeline = {
      plan: null, transitionMs: 3000, direction: 1 as const,
      programStartMs: 0, programTotalMs: 12000, totalMs: 15000,
    };
    preview.current = { ...preview.current, timeline, totalMs: timeline.totalMs, cursorMs: 3000 };
    const { rerender } = render(<SequencePreviewBar />);
    expect(screen.getByText("00:03.0 / 00:15.0")).toBeTruthy();
    expect(screen.getByRole("slider", { name: "预览进度" }).getAttribute("max")).toBe("15000");
    preview.current = { ...preview.current, cursorMs: 15000 };
    rerender(<SequencePreviewBar />);
    expect(screen.getByText("00:15.0 / 00:15.0")).toBeTruthy();
  });

  it("就近预览时，只累计过渡和剩余序列时长，过渡标记随阶段切换", () => {
    const timeline = {
      plan: null,
      transitionMs: 3000,
      direction: 1 as const,
      programStartMs: 4000,
      programTotalMs: 12000,
      totalMs: 11000,
    };
    preview.current = { ...preview.current, timeline, totalMs: 11000, cursorMs: 1200 };
    const { rerender } = render(<SequencePreviewBar />);
    const label = screen.getByText("过渡");
    expect(label.classList.contains("invisible")).toBe(false);
    expect(screen.getByText("00:01.2 / 00:11.0")).toBeTruthy();
    const segment = screen.getByTestId("preview-transition-segment") as HTMLElement;
    expect(segment.style.width).toBe(`${(3000 / 11000) * 100}%`);

    preview.current = { ...preview.current, cursorMs: 3500 };
    rerender(<SequencePreviewBar />);
    // 过渡结束后标签只隐藏不移除，读数宽度不变
    expect(screen.getByText("过渡")).toBe(label);
    expect(label.classList.contains("invisible")).toBe(true);
    expect(label.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByText("00:03.5 / 00:11.0")).toBeTruthy();
  });

  it("offers 1× to 10× and clicking 10× calls setMultiplier(10)", () => {
    render(<SequencePreviewBar />);
    for (const name of ["1×", "2×", "5×", "10×"]) {
      expect(screen.getByRole("button", { name })).not.toBeNull();
    }
    expect(screen.queryByRole("button", { name: "4×" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "10×" }));
    expect(setMultiplier).toHaveBeenCalledWith(10);
  });
});
