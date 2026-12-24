// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GoPlan } from "../../hooks/go-motion";
import type { MoveRun } from "../../hooks/move-run";
import { GoReadyOverlay } from "./GoReadyOverlay";

const { state } = vi.hoisted(() => ({
  state: {
    plan: null as unknown as GoPlan,
    timing: { kind: "default" } as { kind: string; durationMs?: number },
    go: vi.fn(),
    cancel: vi.fn(),
    setTiming: vi.fn(),
    dismissRuns: vi.fn(),
    goBlock: null as string | null,
    runs: [] as MoveRun[],
    armed: true,
  },
}));

vi.mock("../../hooks/go-ready-provider", () => ({
  useGoReady: () => ({
    state: state.armed ? {
      phase: "armed",
      mode: "abs",
      entries: [
        { objectId: "1", target: { v1: 400 }, current: { v1: 0 } },
        { objectId: "9", target: { v1: 350 }, current: { v1: 10 } },
      ],
    } : { phase: "idle", mode: "abs", entries: [] },
    goBlock: () => state.goBlock,
    runs: state.runs,
    dismissRuns: state.dismissRuns,
    go: state.go,
    cancel: state.cancel,
    timing: state.timing,
    setTiming: state.setTiming,
    plan: state.plan,
  }),
}));
vi.mock("../../hooks/use-controlled-objects", () => ({
  useControlledObjects: () => ({ getById: () => ({ positions: { h: 100 } }) }),
}));
vi.mock("../../hooks/use-console-nav", () => ({ useConsoleNav: () => ({ activeNav: "sequences" }) }));
vi.mock("../../hooks/use-project-store", () => ({
  useProjectStore: () => ({ objects: [{ id: 1, name: "升降台-01" }, { id: 9, name: "转台" }] }),
}));
vi.mock("../../components/action-builder/use-action-builder", () => ({
  useActionBuilder: () => ({ sequence: null, selection: null, liveMode: true, handleSelectionChange: vi.fn() }),
}));

const plan = (overrides: Partial<GoPlan> = {}): GoPlan => ({
  objects: [
    { objectId: "1", axes: {}, defaultSeconds: 5, fastestSeconds: 2, seconds: 5 },
    { objectId: "9", axes: {}, defaultSeconds: 2, fastestSeconds: 1, seconds: 2 },
  ],
  totalSeconds: 5,
  slowestId: "1",
  ...overrides,
});

beforeEach(() => {
  state.plan = plan();
  state.timing = { kind: "default" };
  state.goBlock = null;
  state.runs = [];
  state.armed = true;
  for (const fn of [state.go, state.cancel, state.setTiming, state.dismissRuns]) fn.mockClear();
});
afterEach(cleanup);

describe("GO bar", () => {
  it("says how long GO takes and which object is slowest, without listing every object", () => {
    render(<GoReadyOverlay />);
    expect(screen.getByText("GO 准备 · 手动目标 · 2 台")).not.toBeNull();
    expect(screen.getByText("约 5.0 s")).not.toBeNull();
    expect(screen.getByText("升降台-01 最慢")).not.toBeNull();
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByText("转台")).toBeNull();
    expect(screen.queryByRole("button", { name: /正转|反转/ })).toBeNull();
  });

  it("does not name the slowest object when there is only one", () => {
    state.plan = plan({ objects: [plan().objects[0]!] });
    render(<GoReadyOverlay />);
    expect(screen.queryByText(/最慢/)).toBeNull();
  });

  it("switches to arriving together or a set time, starting from the current time", () => {
    render(<GoReadyOverlay />);
    const modes = within(screen.getByRole("group", { name: "走法" }));
    fireEvent.click(modes.getByRole("button", { name: "同时到达" }));
    expect(state.setTiming).toHaveBeenCalledWith({ kind: "sync" });
    fireEvent.click(modes.getByRole("button", { name: "指定时长" }));
    expect(state.setTiming).toHaveBeenLastCalledWith({ kind: "duration", durationMs: 5000 });
  });

  it("blocks GO with the reason when a set time is too short", () => {
    state.timing = { kind: "duration", durationMs: 1000 };
    state.plan = plan({ error: "太短了，最短 2.1 s" });
    render(<GoReadyOverlay />);
    expect(screen.getByText("太短了，最短 2.1 s")).not.toBeNull();
    expect((screen.getByRole("button", { name: "全部物体 GO" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByLabelText("指定时长")).not.toBeNull();
  });
});

it("有物体未耦合时 GO 变灰，悬停说明是哪台，屏幕上不写", () => {
  state.goBlock = "转台 未耦合，不能 GO";
  render(<GoReadyOverlay />);
  const go = screen.getByRole<HTMLButtonElement>("button", { name: "全部物体 GO" });
  expect(go.disabled).toBe(true);
  expect(go.parentElement!.title).toBe("转台 未耦合，不能 GO");
  expect(screen.queryByText(/未耦合/)).toBeNull();
});

describe("GO 条的离线和运行状态", () => {
  const moving: MoveRun = {
    objectId: "1", kind: "go", startedAt: Date.now(), target: { v1: 400 }, rotation: null, plannedMs: 8000, phase: "moving",
    axes: [{ axis: "v1", to: 400, travel: 400, vad: { velocity: 100, acceleration: 50, deceleration: 50 } }],
  };

  it("未连接时 GO 不可用，不另写提示；连上后可以直接 GO", () => {
    state.goBlock = "未连接主控，不能 GO";
    const view = render(<GoReadyOverlay />);
    expect((screen.getByRole("button", { name: "全部物体 GO" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText(/未连接主控/)).toBeNull();
    state.goBlock = null;
    view.rerender(<GoReadyOverlay />);
    fireEvent.click(screen.getByRole("button", { name: "全部物体 GO" }));
    expect(state.go).toHaveBeenCalledOnce();
  });

  it("走起来后换成进度，没到位的结果留到手动收起", () => {
    state.armed = false;
    state.runs = [moving];
    const view = render(<GoReadyOverlay />);
    expect(screen.getByRole("progressbar", { name: "GO 进度" }).getAttribute("aria-valuenow")).toBe("25");
    expect(screen.queryByRole("button")).toBeNull();
    state.runs = [{ ...moving, phase: "stopped", endedAt: moving.startedAt + 3200, endRatio: 0.25 }];
    view.rerender(<GoReadyOverlay />);
    expect(screen.getByRole("status").textContent).toBe("GO 已停止，未到位（25%）3.2 s");
    fireEvent.click(screen.getByRole("button", { name: "收起结果" }));
    expect(state.dismissRuns).toHaveBeenCalledOnce();
  });
});

describe("GO bar summary", () => {
  it("says where the targets come from", async () => {
    const { goTargetSummary } = await import("../../hooks/go-ready");
    expect(
      goTargetSummary([
        { objectId: "1", target: {}, current: {}, source: { kind: "cursor", atMs: 12_000 } },
        { objectId: "2", target: {}, current: {}, source: { kind: "cursor", atMs: 12_000 } },
        { objectId: "3", target: {}, current: {}, source: { kind: "pose", atMs: 4000 } },
        { objectId: "4", target: {}, current: {}, source: { kind: "sequence", name: "开场" } },
        { objectId: "5", target: {}, current: {} },
      ]),
    ).toBe("游标 12.0 s · 2 台，4.0 s 的位姿 · 1 台，「开场」的起点 · 1 台，手动目标 · 1 台");
  });
});
