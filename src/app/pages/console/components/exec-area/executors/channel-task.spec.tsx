// @vitest-environment jsdom
import type { ComponentProps, ContextType } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestPermissionsProvider } from "@/app/auth/permissions";
import { singlePointFixture } from "@/app/project/action-sequence/nearest-start.fixture";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import { createEmptyDocument } from "@/app/project/project-document-empty";
import { ProjectContext } from "@/app/project/project-provider";
import { ACTION_RUN_STATE } from "../../../hooks/exec-card-run-status";
import { ConsoleModeProvider } from "../../../hooks/use-console-mode";
import type { ExecCard } from "../../../hooks/use-exec-cards";
import type { FaderSlotState } from "../../../hooks/use-executor-slots";
import { FaderSlot } from "./fader-slot";

afterEach(cleanup);

const slot: FaderSlotState = {
  index: 0, label: "F1", chapterId: "chapter-1", itemIndex: 1, itemKey: "chapter-1#entry-b#1", entryId: "entry-b",
  channelNote: "吊杆", queuePosition: 1, queueLength: 3,
  sequence: { id: 1, name: "主吊杆入场", durationMs: 16000 },
  nextSequence: { id: 2, name: "主吊杆回位", durationMs: 8000 },
  phase: "idle", isBusy: false, faderValue: 100, speedPercent: 100,
  runOptions: { safeGroup: false, nearest: false, reverse: false },
  maxSpeedPercent: null, readySpeedPercent: null, startPlan: null, preparedPoses: null,
};
const task: ExecCard = {
  id: "task-1", kind: "sequence", name: "主吊杆入场", source: { kind: "fader", slotIndex: 0, itemKey: slot.itemKey },
  status: "stopped", emergencyStopped: false, elapsedMs: 0, startedAt: 0, speedPercent: 100, durationMs: null,
  run: { state: 3, runTimeMs: 7500, loopCount: 1, loopCountSet: 1, reportedAt: 1 },
};
const controls = () => ({
  slot, isPreviewing: false, onPreviewToggle: vi.fn(), onPreviewHoldStart: vi.fn(), onPreviewHoldEnd: vi.fn(),
  onGo: vi.fn(), onContinue: vi.fn(), onStop: vi.fn(), onReverse: vi.fn(), onClose: vi.fn(), onNavigate: vi.fn(),
  onCancelReady: vi.fn(), onFaderChange: vi.fn(), onAssignFromDrag: vi.fn(),
});
const view = (props: ComponentProps<typeof FaderSlot>, canRun = true) => (
  <TestPermissionsProvider permissions={canRun ? ["control.run"] : []}>
    <ConsoleModeProvider><FaderSlot {...props} /></ConsoleModeProvider>
  </TestPermissionsProvider>
);
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const key = (name: string) => button(`F1 ${name}`);

describe("通道四键", () => {
  it("硬件在线时按通道号提示对应的实体键，B 跟随当前动作变化", () => {
    const props = { ...controls(), hardwareOnline: true };
    const { rerender } = render(view(props));
    expect(["上一条", "下一条", "准备", "停止"].map(name => key(name).title)).toEqual([
      "A1 · 选中上一条动作", "C1 · 选中下一条动作", "B1 · 准备", "D1 · 停止本通道动作",
    ]);
    rerender(view({ ...props, slot: { ...slot, phase: "ready" } }));
    expect(key("GO").title).toBe("B1 · GO");
    rerender(view({ ...props, task }));
    expect(key("继续").title).toBe("B1 · 继续");
    expect(key("结束").title).toBe("D1 · 结束任务");
    rerender(view({ ...props, hardwareOnline: false }));
    expect(key("准备").title).toBe("");
    expect(key("上一条").title).toBe("选中上一条动作");
  });

  it("上一条和下一条只浏览，在推子前；准备和停止在推子后", () => {
    const props = controls();
    const { rerender } = render(view(props));
    const slider = screen.getByRole("slider", { name: "F1 速度" });
    expect(key("下一条").compareDocumentPosition(slider) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(slider.compareDocumentPosition(key("准备")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(key("准备").compareDocumentPosition(key("停止")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(key("上一条"));
    fireEvent.click(key("下一条"));
    expect(props.onNavigate.mock.calls).toEqual([[-1], [1]]);
    expect(props.onGo).not.toHaveBeenCalled();
    expect(props.onStop).not.toHaveBeenCalled();
    expect(key("停止").disabled).toBe(true);
    rerender(view({ ...props, slot: { ...slot, queuePosition: 0 } }));
    expect(key("上一条").disabled).toBe(true);
    rerender(view({ ...props, slot: { ...slot, queuePosition: 2, nextSequence: null } }));
    expect(key("下一条").disabled).toBe(true);
    expect(screen.queryByRole("button", { name: /准备下一条|执行下一条|反向回/ })).toBeNull();
  });

  it("浏览待 GO 项不取消或发车；只有点击左下 GO 才触发执行", () => {
    const props = controls();
    render(view({ ...props, slot: { ...slot, phase: "ready" } }));
    fireEvent.click(key("上一条"));
    expect(props.onNavigate).toHaveBeenCalledWith(-1);
    expect(props.onCancelReady).not.toHaveBeenCalled();
    expect(props.onGo).not.toHaveBeenCalled();
    fireEvent.click(key("GO"));
    expect(props.onGo).toHaveBeenCalledOnce();
  });

  it("返回仍持有设备准备的条目时需要重备，菜单仍可释放原准备", () => {
    const props = controls();
    render(view({ ...props, slot: { ...slot, hasHeldPreparation: true } }));
    expect(key("准备").disabled).toBe(false);
    expect(screen.queryByRole("button", { name: "F1 GO" })).toBeNull();
    fireEvent.click(key("通道选项"));
    fireEvent.click(button("取消准备"));
    expect(props.onCancelReady).toHaveBeenCalledOnce();
    expect(props.onGo).not.toHaveBeenCalled();
  });

  it("运行中和停稳之前锁住浏览和 GO；无运行权限仍能停止，停止中禁重复", () => {
    const props = controls();
    const running = { ...task, status: "running" as const, plcActive: true };
    const { rerender } = render(view({ ...props, task: running }));
    const stop = key("停止");
    for (const label of ["GO", "上一条", "下一条"]) expect(key(label).disabled).toBe(true);
    fireEvent.click(key("通道选项"));
    expect(button("开启反向").disabled).toBe(true);
    expect(button("反向回").disabled).toBe(true);
    fireEvent.click(key("通道选项"));
    rerender(view({ ...props, task: running }, false));
    fireEvent.click(stop);
    expect(props.onStop).toHaveBeenCalledOnce();
    expect(props.onStop).toHaveBeenCalledWith(task.id);
    rerender(view({ ...props, task: { ...running, status: "stopping" } }, false));
    expect(key("停止中").disabled).toBe(true);
    fireEvent.click(key("停止中"));
    expect(props.onStop).toHaveBeenCalledOnce();
    expect(props.onGo).not.toHaveBeenCalled();
  });

  it("中途停稳后 B 继续、D 结束、C 禁用，反向回保留在选项内", () => {
    const props = controls();
    const { rerender } = render(view({ ...props, task }));
    expect(key("继续").disabled).toBe(false);
    expect(key("结束").disabled).toBe(false);
    expect(key("下一条").disabled).toBe(true);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("7500");
    fireEvent.click(key("下一条"));
    expect(props.onNavigate).not.toHaveBeenCalled();
    rerender(view({ ...props, slot: { ...slot, sequence: slot.nextSequence, nextSequence: null, queuePosition: 2, itemKey: "entry-c" } }));
    expect(key("准备").disabled).toBe(false);
    expect(screen.queryByRole("progressbar")).toBeNull();
    fireEvent.click(key("上一条"));
    rerender(view({ ...props, task }));
    fireEvent.click(key("继续"));
    expect(props.onContinue).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button", { name: "反向回" })).toBeNull();
    fireEvent.click(key("通道选项"));
    expect(button("开启反向").disabled).toBe(true);
    fireEvent.click(button("反向回"));
    expect(props.onReverse).toHaveBeenCalledOnce();
    expect(props.onClose).not.toHaveBeenCalled();
    expect(props.onGo).not.toHaveBeenCalled();
    fireEvent.click(key("结束"));
    expect(props.onClose).toHaveBeenCalledOnce();
    expect(props.onStop).not.toHaveBeenCalled();
  });

  it("自然结束可重备当前条，关闭任务不调用导航，故障任务只能在停稳后关闭", () => {
    const props = controls();
    const { rerender } = render(view({ ...props, task: { ...task, status: "completed" }, slot: { ...slot, phase: "running" } }));
    fireEvent.click(key("准备"));
    expect(props.onGo).toHaveBeenCalledOnce();
    fireEvent.click(key("通道选项"));
    expect(button("开启反向").disabled).toBe(true);
    fireEvent.click(button("关闭任务"));
    expect(props.onClose).toHaveBeenCalledOnce();
    expect(props.onNavigate).not.toHaveBeenCalled();
    rerender(view({ ...props, task: { ...task, status: "error", emergencyStopped: true } }));
    expect(key("准备").disabled).toBe(true);
    expect(key("停止").disabled).toBe(true);
    expect(key("下一条").disabled).toBe(true);
    fireEvent.click(key("通道选项"));
    expect(screen.queryByRole("button", { name: "反向回" })).toBeNull();
    expect(button("关闭任务").disabled).toBe(false);
    rerender(view({ ...props, task: { ...task, status: "error", plcActive: true, emergencyStopped: true } }));
    expect(button("关闭任务").disabled).toBe(true);
  });

  it("通道忙碌或用户只读时不能浏览和启动，空通道没有按键", () => {
    const props = controls();
    const { rerender } = render(view({ ...props, task, slot: { ...slot, isBusy: true } }));
    for (const label of ["上一条", "下一条", "继续", "结束"]) expect(key(label).disabled).toBe(true);
    rerender(view(props, false));
    for (const label of ["上一条", "下一条", "准备", "停止"]) expect(key(label).disabled).toBe(true);
    rerender(view({ ...props, slot: { ...slot, sequence: null, queueLength: 0 } }));
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("暂停时可从停点继续但禁止翻条，游标外的运行任务仍可从同路固定停止键停下", () => {
    const props = controls();
    const { rerender } = render(view({ ...props, task: { ...task, status: "paused" } }));
    expect(key("继续").disabled).toBe(false);
    expect(key("上一条").disabled).toBe(true);
    expect(key("下一条").disabled).toBe(true);
    const active = { ...task, id: "other-entry-task", status: "running" as const };
    rerender(view({ ...props, channelTasks: [active] }));
    expect(key("GO").disabled).toBe(true);
    expect(key("下一条").disabled).toBe(true);
    fireEvent.click(key("停止"));
    expect(props.onStop).toHaveBeenCalledWith("other-entry-task");
  });
});

describe("推子槽上的通道过渡", () => {
  it("C 键提示过渡时长，队列弹窗在相邻条目之间显示过渡", () => {
    const document = createEmptyDocument({ id: "p", name: "节目", author: "" });
    document.setup.controlledObjects = [singlePointFixture()];
    const sequence = (id: number, name: string, start: number, end: number): ActionSequenceConfig => ({
      id, name, trajectoryMode: true, segments: [],
      blocks: [
        { kind: "pose", id: "a", atMs: 0, objectId: 1, pose: { v1: start } },
        { kind: "pose", id: "b", atMs: 10000, objectId: 1, pose: { v1: end } },
      ],
    });
    document.motion.actionSequences = [
      sequence(3, "开幕", 900, 300), sequence(1, "主吊杆入场", 300, 100), sequence(2, "主吊杆回位", 500, 900),
    ];
    const item = (entryId: string, id: number, name: string) => ({
      kind: "sequence" as const, entryId, channelIndex: 0, sequence: { id, name, durationMs: 10000 },
    });
    const queued: FaderSlotState = {
      ...slot,
      queue: [
        { key: "chapter-1#entry-a#0", item: item("entry-a", 3, "开幕"), itemIndex: 0, entryId: "entry-a" },
        { key: slot.itemKey, item: item("entry-b", 1, "主吊杆入场"), itemIndex: 1, entryId: "entry-b" },
        { key: "chapter-1#entry-c#2", item: item("entry-c", 2, "主吊杆回位"), itemIndex: 2, entryId: "entry-c" },
      ],
      channelTransitions: [],
    };
    const finished: ExecCard = {
      ...task, status: "completed", sequenceId: 1, sequenceHandle: { actionId: 1 },
      run: { state: ACTION_RUN_STATE.running, runTimeMs: 16000, loopCount: 1, loopCountSet: 1, reportedAt: 2 },
    };
    const project = { currentProject: { id: "p", document } } as unknown as ContextType<typeof ProjectContext>;
    render(<ProjectContext.Provider value={project}>{view({ ...controls(), slot: queued, task: finished })}</ProjectContext.Provider>);
    expect(key("过渡到下一条").title).toBe("过渡到「主吊杆回位」起点 · 10.0 s · 默认，准备后等待 GO");
    fireEvent.click(button("F1 切换序列，当前第 2 条，共 3 条"));
    expect(screen.getByText("第 1→2 条过渡：开幕 → 主吊杆入场 · 首尾同位，不运动")).toBeTruthy();
    expect(screen.getByText("第 2→3 条过渡：主吊杆入场 → 主吊杆回位 · 10.0 s · 默认")).toBeTruthy();
  });
});
