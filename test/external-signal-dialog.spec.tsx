// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ExternalSignalRule, TimecodeFrame } from "@shared/external-signals";
import { ExternalSignalDialog } from "@/app/pages/console/components/external-signals/external-signal-dialog";
import { TimecodeDisplay } from "@/app/pages/console/components/external-signals/timecode-display";
import { SignalsContext, type SignalTargetOption, type SignalsState } from "@/app/pages/console/hooks/external-signals";

const targets: SignalTargetOption[] = [
  {
    program: "星河", chapter: "第一幕", channel: "F1", order: 1, name: "转台旋转", state: "已准备",
    target: { programId: "p", chapterId: "c1", entryId: "e1", sequenceId: 11 },
  },
  {
    program: "星河", chapter: "第一幕", channel: "F1", order: 2, name: "转台旋转", state: "非当前项",
    target: { programId: "p", chapterId: "c1", entryId: "e2", sequenceId: 11 },
  },
];
const saved: ExternalSignalRule = {
  ruleId: 1, enabled: true, type: "timecode", condition: { timecode: "01:56:00:00", fps: 24 }, target: targets[0].target,
};
const frame = { timecode: "01:57:00;03", fps: 29.97 };
let receive: (value: TimecodeFrame | null) => void;
const off = vi.fn();
const onTimecode = vi.fn((callback: typeof receive) => { receive = callback; return off; });
beforeEach(() => {
  vi.stubGlobal("csocketApi", { onTimecode });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount(options: Partial<SignalsState> = {}) {
  const model: SignalsState = {
    open: true, setOpen: vi.fn(), canEdit: true, status: "synced", error: "", rules: [saved], targets,
    apply: vi.fn(() => null), retry: vi.fn(), last: {}, ...options,
  };
  const dialog = () => <SignalsContext.Provider value={{ ...model }}><ExternalSignalDialog /></SignalsContext.Provider>;
  const view = render(dialog());
  return {
    model,
    change(next: Partial<SignalsState>) {
      Object.assign(model, next);
      view.rerender(dialog());
    },
  };
}
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const edit = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const submit = () => fireEvent.click(button("保存并应用"));

it("空工程不显示同步告警、重试和保存提示，可直接新增", () => {
  mount({ rules: [], status: "idle" });
  expect(screen.getByRole("status").textContent).toBe("未配置");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("button", { name: "重新同步" })).toBeNull();
  expect(screen.queryByText("应用后还需保存工程")).toBeNull();
  fireEvent.click(button("新增"));
  expect(screen.getByRole("status").textContent).toContain("有未应用的更改");
});

it("底栏与工作区共享输入，停帧续传不丢锁，断流 500ms 或空帧清除时码", () => {
  vi.useFakeTimers();
  const view = render(<><TimecodeDisplay variant="compact" /><TimecodeDisplay variant="workspace" /></>);
  expect(onTimecode).toHaveBeenCalledOnce();
  expect(screen.getAllByText("--:--:--:--")).toHaveLength(2);
  act(() => receive(frame));
  expect(screen.getAllByText(frame.timecode)).toHaveLength(2);
  expect(screen.getAllByText("29.97 FPS")).toHaveLength(2);
  act(() => { vi.advanceTimersByTime(400); receive({ ...frame }); vi.advanceTimersByTime(499); });
  expect(screen.getAllByText(frame.timecode)).toHaveLength(2);
  act(() => vi.advanceTimersByTime(1));
  expect(screen.getAllByText("无信号")).toHaveLength(2);
  act(() => receive(frame));
  act(() => receive(null));
  expect(screen.queryByText(frame.timecode)).toBeNull();
  view.unmount();
  expect(off).toHaveBeenCalledOnce();
});

it("新增规则默认停用，取当前同时填入帧率和分隔符，绑定同名动作的指定节目条目", () => {
  const { model } = mount();
  fireEvent.click(button("新增"));
  expect(screen.getByRole("switch", { name: "启用规则 2" }).getAttribute("aria-checked")).toBe("false");
  expect(button("取当前时码").disabled).toBe(true);
  act(() => receive(frame));
  fireEvent.click(button("取当前时码"));
  act(() => receive({ timecode: "01:57:00;04", fps: 29.97 }));
  expect(screen.getByLabelText<HTMLInputElement>("目标时码").value).toBe(frame.timecode);
  submit();
  expect(screen.getByRole("alert").textContent).toContain("请选择节目动作");
  expect(model.apply).not.toHaveBeenCalled();
  const choices = screen.getByRole<HTMLSelectElement>("combobox", { name: "启动节目动作" });
  expect(Array.from(choices.options, option => option.label).slice(1)).toEqual([
    expect.stringContaining("第一幕 · F1 · 01"), expect.stringContaining("第一幕 · F1 · 02"),
  ]);
  edit("启动节目动作", "1");
  expect(within(screen.getByRole("table")).getByText("非当前项")).toBeTruthy();
  submit();
  expect(model.apply).toHaveBeenCalledWith([
    saved, { ruleId: 2, enabled: false, type: "timecode", condition: frame, target: targets[1].target },
  ]);
});

it("整批校验定位不合法的 DMX 通道，保存进入和离开条件以及 PSN 单侧边界", () => {
  const { model } = mount();
  edit("信号类型", "dmx512");
  edit("通道 (CH)", "513");
  edit("触发方式", "exit");
  fireEvent.click(button("新增"));
  edit("信号类型", "psn");
  edit("追踪器 ID", "7");
  edit("持续时间 (ms)", "200");
  edit("启动节目动作", "0");
  submit();
  expect(screen.getByRole("alert").textContent).toContain("1–512");
  edit("通道 (CH)", "12");
  submit();
  expect(screen.getByRole("alert").textContent).toContain("至少一轴");
  edit("X 最小值", "-1.5");
  edit("X 最大值", "1");
  edit("Y 最小值", "2");
  edit("Y 最小值", "");
  edit("Z 最大值", "0");
  fireEvent.click(screen.getByRole("switch", { name: "启用规则 2" }));
  submit();
  expect(model.apply).toHaveBeenCalledOnce();
  expect(model.apply).toHaveBeenCalledWith([
    { ...saved, type: "dmx512", condition: { channel: 12, min: 128, max: 255, edge: "exit" } },
    { ruleId: 2, enabled: true, target: saved.target, type: "psn", condition: {
      trackerId: 7, edge: "enter", holdMs: 200, bounds: { x: { min: -1.5, max: 1 }, z: { max: 0 } },
    } },
  ]);
});

it("取消丢弃删除草稿，保存最后一条删除时提交空集合，失败可重新同步", () => {
  const { model, change } = mount({ last: { 1: { status: "skipped", reason: "未准备", timestamp: new Date(2026, 1, 1, 9, 2, 3).getTime() } } });
  expect(screen.getByText("已跳过 · 未准备")).toBeTruthy();
  expect(screen.getByText("09:02:03")).toBeTruthy();
  fireEvent.click(button("删除规则 1"));
  fireEvent.click(button("取消"));
  expect(model.setOpen).toHaveBeenCalledWith(false);
  expect(model.apply).not.toHaveBeenCalled();
  change({ open: false });
  change({ open: true });
  fireEvent.click(button("删除规则 1"));
  submit();
  expect(model.apply).toHaveBeenCalledWith([]);
  change({ rules: [], status: "error", error: "同步超时" });
  expect(screen.getByRole("alert").textContent).toBe("同步超时");
  fireEvent.click(button("重新同步"));
  expect(model.retry).toHaveBeenCalledOnce();
});

it("绑定失效时不允许启用，停用后保留原条目 ID，只读时禁止编辑", () => {
  const { model, change } = mount({ targets: [], rules: [{ ...saved, enabled: false }], status: "offline" });
  expect(screen.getByRole("status").textContent).toContain("连接已断开");
  const toggle = screen.getByRole<HTMLButtonElement>("switch");
  fireEvent.click(toggle);
  submit();
  expect(screen.getByRole("alert").textContent).toContain("重新绑定");
  expect(model.apply).not.toHaveBeenCalled();
  fireEvent.click(toggle);
  edit("目标时码", "01:23:45:06");
  submit();
  expect(model.apply).toHaveBeenCalledWith([expect.objectContaining({ enabled: false, target: saved.target })]);
  change({ canEdit: false });
  expect(screen.getByRole<HTMLButtonElement>("switch").disabled).toBe(true);
  expect(screen.getByLabelText("目标时码").matches(":disabled")).toBe(true);
  expect(screen.queryByRole("button", { name: /新增|删除|保存并应用|重新同步/ })).toBeNull();
});
