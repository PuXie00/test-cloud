// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestPermissionsProvider } from "@/app/auth/permissions";
import { Popover, PopoverContent, PopoverTrigger } from "@/app/components/ui/popover";
import type { ExecCard } from "../../../hooks/use-exec-cards";
import { ChannelTask, type ChannelTaskProps } from "./channel-task";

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
    <Popover>
      <PopoverTrigger>F1 通道选项</PopoverTrigger>
      <PopoverContent><ChannelTask {...props} menu /></PopoverContent>
    </Popover>
  </TestPermissionsProvider>
);

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });

describe("通道主操作与次操作", () => {
  it("无需运行权限即可停止回迹中的动作，停稳前禁重复停止", () => {
    const props = controls("running");
    props.card.run = { state: 1, reportedAt: 0, loopCount: 1, loopCountSet: 1, runTimeMs: 0 };
    const { rerender } = render(view(props, false));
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

  it("中停主键为继续，菜单里的准备、执行、反向和关闭分别执行并收起", () => {
    const props = controls("stopped");
    render(view(props));
    fireEvent.click(button("继续"));
    expect(props.onContinue).toHaveBeenCalledOnce();
    for (const label of ["准备下一条", "执行下一条", "反向回", "关闭任务"]) {
      expect(screen.queryByRole("button", { name: label })).toBeNull();
      fireEvent.click(button("F1 通道选项"));
      fireEvent.click(button(label));
      expect(screen.queryByRole("dialog")).toBeNull();
    }
    expect(props.onNext).toHaveBeenNthCalledWith(1, true);
    expect(props.onNext).toHaveBeenNthCalledWith(2, false);
    expect(props.onReverse).toHaveBeenCalledOnce();
    expect(props.onClose).toHaveBeenCalledOnce();
  });

  it("菜单打开时通道变忙或 PLC 仍在上报，锁住所有停后操作", () => {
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
    fireEvent.click(button("准备下一条"));
    expect(props.onNext).toHaveBeenCalledOnce();
    expect(props.onNext).toHaveBeenCalledWith(true);
    rerender(view({ ...props, hasNext: false }));
    fireEvent.click(button("关闭任务"));
    expect(props.onClose).toHaveBeenCalledOnce();
    rerender(view({ ...props, card: { ...props.card, status: "error", plcActive: true } }));
    expect(button("关闭任务").disabled).toBe(true);
    rerender(view({ ...props, card: { ...props.card, status: "error", plcActive: false } }));
    fireEvent.click(button("关闭任务"));
    expect(props.onClose).toHaveBeenCalledTimes(2);
    fireEvent.click(button("F1 通道选项"));
    expect(screen.queryByRole("button", { name: /准备下一条|执行下一条|反向回/ })).toBeNull();
  });
});
