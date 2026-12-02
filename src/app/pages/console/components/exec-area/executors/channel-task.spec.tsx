// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestPermissionsProvider } from "@/app/auth/permissions";
import { Popover, PopoverContent, PopoverTrigger } from "@/app/components/ui/popover";
import type { ExecCard } from "../../../hooks/use-exec-cards";
import { ChannelTask, UnavailableChannelShortcuts, type ChannelTaskProps } from "./channel-task";

afterEach(cleanup);

const controls = (status: ExecCard["status"]): ChannelTaskProps => ({
  card: {
    id: "f1-task", kind: "sequence", name: "主吊杆入场",
    source: { kind: "fader", slotIndex: 0, itemKey: "chapter#entry#1" },
    durationMs: null, elapsedMs: 0, speedPercent: 100, startedAt: 0,
    status, emergencyStopped: false,
  },
  busy: false,
  hasNext: true,
  onStop: vi.fn(), onClose: vi.fn(), onContinue: vi.fn(), onReverse: vi.fn(), onNext: vi.fn(),
});

const view = (props: ChannelTaskProps, canRun = true) => (
  <TestPermissionsProvider permissions={canRun ? ["control.run"] : []}>
    <ChannelTask {...props} />
    <ChannelTask {...props} placement="shortcuts" />
    <Popover>
      <PopoverTrigger>F1 通道选项</PopoverTrigger>
      <PopoverContent><ChannelTask {...props} placement="menu" /></PopoverContent>
    </Popover>
  </TestPermissionsProvider>
);

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const allShortcuts = ["继续", "反向回", "准备下一条", "执行下一条"];

describe("通道主操作与次操作", () => {
  it("无需运行权限即可停止回迹中的动作，停稳前禁重复停止", () => {
    const props = controls("running");
    props.card.run = { state: 1, reportedAt: 0, loopCount: 1, loopCountSet: 1, runTimeMs: 0 };
    const { rerender } = render(view(props, false));
    expect(screen.queryByRole("button", { name: /继续|反向回|下一条/ })).toBeNull();
    fireEvent.click(button("停止"));
    expect(props.onStop).toHaveBeenCalledOnce();
    rerender(view({ ...props, card: { ...props.card, status: "stopping", plcActive: true } }, false));
    expect(button("停止中").disabled).toBe(true);
    fireEvent.click(button("停止中"));
    expect(props.onStop).toHaveBeenCalledOnce();
    rerender(view({ ...props, card: { ...props.card, status: "stopped" } }, false));
    fireEvent.click(button("F1 通道选项"));
    expect(screen.queryByRole("button", { name: /继续|反向回|下一条|关闭任务/ })).toBeNull();
  });

  it("中停可就地继续、反向、准备或执行下一条，只有关闭任务放在菜单", () => {
    const props = controls("stopped");
    render(view(props));
    fireEvent.click(button("继续"));
    expect(props.onContinue).toHaveBeenCalledOnce();
    expect(button("准备下一条").title).toContain("等待 GO");
    expect(button("执行下一条").title).toContain("直接 GO");
    fireEvent.click(button("准备下一条"));
    fireEvent.click(button("执行下一条"));
    fireEvent.click(button("反向回"));
    expect(props.onNext).toHaveBeenNthCalledWith(1, true);
    expect(props.onNext).toHaveBeenNthCalledWith(2, false);
    expect(props.onReverse).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button", { name: "关闭任务" })).toBeNull();
    fireEvent.click(button("F1 通道选项"));
    expect(within(screen.getByRole("dialog")).queryByRole("button", { name: /继续|反向回|下一条/ })).toBeNull();
    fireEvent.click(button("关闭任务"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(props.onClose).toHaveBeenCalledOnce();
  });

  it("通道变忙或 PLC 仍在上报，锁住正面和菜单内的停后操作", () => {
    const props = controls("stopped");
    const { rerender } = render(view(props));
    fireEvent.click(button("F1 通道选项"));
    for (const state of [{ ...props, busy: true }, { ...props, card: { ...props.card, plcActive: true } }]) {
      rerender(view(state));
      for (const label of ["继续", "准备下一条", "执行下一条", "反向回", "关闭任务"]) {
        expect(button(label).disabled).toBe(true);
        fireEvent.click(button(label));
      }
    }
    expect(props.onNext).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
    expect(props.onContinue).not.toHaveBeenCalled();
    expect(props.onReverse).not.toHaveBeenCalled();
  });

  it("自然结束可直接准备下一条，结束无后继或错误停稳可直接关闭", () => {
    const props = controls("completed");
    const { rerender } = render(view(props));
    expect(button("继续").disabled).toBe(true);
    expect(button("执行下一条").disabled).toBe(false);
    expect(button("反向回").disabled).toBe(false);
    fireEvent.click(button("准备下一条"));
    expect(props.onNext).toHaveBeenCalledOnce();
    expect(props.onNext).toHaveBeenCalledWith(true);
    rerender(view({ ...props, hasNext: false }));
    expect(screen.queryByRole("button", { name: /下一条/ })).toBeNull();
    fireEvent.click(button("关闭任务"));
    expect(props.onClose).toHaveBeenCalledOnce();
    rerender(view({ ...props, card: { ...props.card, status: "error", plcActive: true } }));
    expect(button("关闭任务").disabled).toBe(true);
    rerender(view({ ...props, card: { ...props.card, status: "error", plcActive: false } }));
    fireEvent.click(button("关闭任务"));
    expect(props.onClose).toHaveBeenCalledTimes(2);
    fireEvent.click(button("F1 通道选项"));
    for (const label of allShortcuts) expect(button(label).disabled).toBe(true);
  });

  it("暂停时以 PLC 上报区分可停止或可续演，暂停期间不能推进队列", () => {
    const props = controls("paused");
    const { rerender } = render(view({ ...props, card: { ...props.card, plcActive: true } }));
    expect(button("停止").disabled).toBe(false);
    for (const label of allShortcuts) expect(button(label).disabled).toBe(true);
    rerender(view({ ...props, card: { ...props.card, plcActive: false } }));
    expect(button("继续").disabled).toBe(false);
    expect(button("反向回").disabled).toBe(false);
    expect(button("准备下一条").disabled).toBe(true);
    expect(button("执行下一条").disabled).toBe(true);
    rerender(view({ ...props, card: { ...props.card, emergencyStopped: true } }));
    for (const label of allShortcuts) expect(button(label).disabled).toBe(true);
    expect(button("关闭任务").disabled).toBe(false);
  });

  it("有序列但尚无任务时常用键在固定位置禁用，无后继隐藏两个推进键，无运行权限隐藏整组", () => {
    const idle = (hasNext: boolean, canRun: boolean) => (
      <TestPermissionsProvider permissions={canRun ? ["control.run"] : []}>
        <UnavailableChannelShortcuts hasNext={hasNext} />
      </TestPermissionsProvider>
    );
    const { rerender } = render(idle(true, true));
    for (const label of allShortcuts) expect(button(label).disabled).toBe(true);
    rerender(idle(false, true));
    expect(button("继续").disabled).toBe(true);
    expect(button("反向回").disabled).toBe(true);
    expect(screen.queryByRole("button", { name: /下一条/ })).toBeNull();
    rerender(idle(true, false));
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("运行和停止申请中有权限可见各辅助键，但只接受一次停止", () => {
    const props = controls("running");
    const { rerender } = render(view(props));
    for (const label of allShortcuts) {
      expect(button(label).disabled).toBe(true);
      fireEvent.click(button(label));
    }
    fireEvent.click(button("停止"));
    rerender(view({ ...props, card: { ...props.card, status: "stopping" } }));
    expect(button("停止中").disabled).toBe(true);
    for (const label of allShortcuts) expect(button(label).disabled).toBe(true);
    fireEvent.click(button("停止中"));
    expect(props.onStop).toHaveBeenCalledOnce();
    expect(props.onContinue).not.toHaveBeenCalled();
    expect(props.onReverse).not.toHaveBeenCalled();
    expect(props.onNext).not.toHaveBeenCalled();
  });
});
