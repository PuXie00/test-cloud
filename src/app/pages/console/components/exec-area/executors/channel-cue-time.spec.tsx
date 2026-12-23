// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ACTION_RUN_STATE } from "../../../hooks/exec-card-run-status";
import type { ExecCard, ExecCardRun } from "../../../hooks/use-exec-cards";
import { ChannelCueTime } from "./channel-cue-time";

afterEach(cleanup);

const task: ExecCard = {
  id: "f1-task", kind: "sequence", name: "主吊杆入场",
  source: { kind: "fader", slotIndex: 0, itemKey: "chapter#entry#1" },
  status: "running", emergencyStopped: false, elapsedMs: 9000, startedAt: 0,
  durationMs: null, totalMs: 16000, speedPercent: 100,
};

const report = (runTimeMs: number, change: Partial<ExecCardRun> = {}): ExecCardRun => ({
  runTimeMs, state: ACTION_RUN_STATE.running, loopCount: 1, loopCountSet: 2, reportedAt: 1,
  ...change,
});

describe("通道动作时间", () => {
  it("待发显示编排时长，短于一秒仍可读到十分秒", () => {
    const { container, rerender } = render(<ChannelCueTime durationMs={16000} />);
    expect(container.textContent).toMatch(/0:16(?![\d.])/);
    rerender(<ChannelCueTime durationMs={500} />);
    expect(container.textContent).toContain("0:00.5");
  });

  it("运行显示设备帧与总长，停稳后保持最后一次上报", () => {
    const running = { ...task, run: report(7500), plcActive: true };
    const { container, rerender } = render(<ChannelCueTime task={running} durationMs={16000} />);
    const verifyFrame = () => {
      expect(container.textContent).toMatch(/0:07\s*\/\s*0:16(?![\d.])/);
      expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("7500");
      expect(screen.getByRole("progressbar").getAttribute("aria-valuemax")).toBe("16000");
    };
    verifyFrame();
    rerender(<ChannelCueTime task={{ ...running, status: "stopped", plcActive: false }} durationMs={16000} />);
    verifyFrame();
  });

  it("回迹显示回轨迹中，尚无设备帧显示破折号", () => {
    const transition = { ...task, run: report(0, { state: ACTION_RUN_STATE.transition }) };
    const { container, rerender } = render(<ChannelCueTime task={transition} durationMs={16000} />);
    expect(container.textContent).toContain("回轨迹中");
    expect(screen.queryByRole("progressbar")).toBeNull();
    for (const run of [undefined, report(-1)]) {
      rerender(<ChannelCueTime task={{ ...task, run }} durationMs={16000} />);
      expect(container.textContent).toContain("—");
      expect(container.textContent).not.toMatch(/0:00(?!\d)/);
      expect(screen.queryByRole("progressbar")?.getAttribute("aria-valuenow") ?? null).toBeNull();
    }
  });

  it.each([
    { scenario: "反向回", reverse: true, loopCount: 1 },
    { scenario: "进入下一循环", reverse: false, loopCount: 2 },
  ])("$scenario 收到更早帧时，进度和读数一起回退", ({ reverse, loopCount }) => {
    const active = { ...task, reverse, run: report(14000) };
    const { container, rerender } = render(<ChannelCueTime task={active} durationMs={16000} />);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("14000");
    const laterReport = report(3000, { loopCount, reportedAt: 2 });
    rerender(<ChannelCueTime task={{ ...active, run: laterReport }} durationMs={16000} />);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("3000");
    expect(container.textContent).toMatch(/0:03\s*\/\s*0:16(?![\d.])/);
  });
});
