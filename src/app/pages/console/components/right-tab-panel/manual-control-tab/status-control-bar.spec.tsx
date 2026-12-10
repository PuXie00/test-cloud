// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestPermissionsProvider } from "@/app/auth/permissions";
import { StatusControlBar } from "./status-control-bar";

afterEach(() => cleanup());

const renderBar = (props: Partial<Parameters<typeof StatusControlBar>[0]>) =>
  render(
    <StatusControlBar
      objectLabel="升降灯架-01"
      objectSummary=""
      status="就绪"
      objectStatus="ready"
      allowed={() => true}
      {...props}
    />,
  );

describe("StatusControlBar 批量提示", () => {
  it("多选时显示「批量操作中（数量）」和所选物体名称", () => {
    renderBar({
      objectLabel: "升降灯架-01 +2",
      batchNames: ["升降灯架-01", "升降灯架-02", "桁架-01"],
    });
    expect(screen.getByRole("heading", { name: "批量操作中（3）" })).not.toBeNull();
    expect(screen.getByText("升降灯架-01、升降灯架-02、桁架-01")).not.toBeNull();
    expect(screen.queryByText("升降灯架-01 +2")).toBeNull();
  });

  it("单选显示物体名称，没有批量提示", () => {
    renderBar({ batchNames: ["升降灯架-01"] });
    expect(screen.getByRole("heading", { name: "升降灯架-01" })).not.toBeNull();
    expect(screen.queryByText(/批量操作中/)).toBeNull();
  });

  it("没选物体时提示先选择，没有批量提示", () => {
    renderBar({ objectLabel: null, batchNames: [] });
    expect(screen.getByRole("heading", { name: "请先选择受控物体" })).not.toBeNull();
    expect(screen.queryByText(/批量操作中/)).toBeNull();
  });
});

describe("StatusControlBar 按权限显示主操作", () => {
  const renderWith = (permissions: Parameters<typeof TestPermissionsProvider>[0]["permissions"]) =>
    render(
      <TestPermissionsProvider permissions={permissions}>
        <StatusControlBar
          objectLabel="升降灯架-01"
          objectSummary=""
          status="就绪"
          objectStatus="ready"
          allowed={() => true}
        />
      </TestPermissionsProvider>,
    );
  const labels = () => screen.queryAllByRole("button").map((button) => button.textContent);

  it("只有设备状态：使能、复位、停止", () => {
    renderWith(["control.device"]);
    expect(labels()).toEqual(["使能", "复位", "停止"]);
  });

  it("只有手动运动：回原", () => {
    renderWith(["control.manual"]);
    expect(labels()).toEqual(["回原"]);
  });

  it("只有耦合：耦合", () => {
    renderWith(["control.couple"]);
    expect(labels()).toEqual(["耦合"]);
  });

  it("都没有时主操作整块不显示", () => {
    renderWith([]);
    expect(screen.queryByText("主操作")).toBeNull();
  });
});

describe("StatusControlBar 停止", () => {
  it("停止直接回调，不打开确认框", () => {
    const onStop = vi.fn();
    renderBar({ onStop });
    fireEvent.click(screen.getByRole("button", { name: "停止" }));
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "总停止" })).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

describe("受控物体实体功能键", () => {
  it("耦合和使能保留方向选择，复位保留二次确认，灯态跟随当前选择", () => {
    const onCoupleChoice = vi.fn();
    const onEnableChoice = vi.fn();
    const onReset = vi.fn();
    const { container } = renderBar({ coupled: true, hasAlarm: true, onCoupleChoice, onEnableChoice, onReset });
    const button = (command: string) => container.querySelector<HTMLButtonElement>(`[data-panel-command="${command}"]`)!;
    expect(button("Couple").dataset.panelState).toBe("active");
    expect(button("Reset").dataset.panelState).toBe("warning");
    expect(button("Enable").dataset.panelState).toBeUndefined();

    fireEvent.click(button("Couple"));
    expect(onCoupleChoice).not.toHaveBeenCalled();
    expect(button("Couple").dataset.panelState).toBe("pending");
    expect(screen.getByRole("alertdialog").dataset.panelPendingCommand).toBe("Couple");
    fireEvent.click(screen.getByRole("button", { name: "解耦" }));
    expect(onCoupleChoice).toHaveBeenCalledWith(0);

    fireEvent.click(button("Enable"));
    expect(onEnableChoice).not.toHaveBeenCalled();
    expect(button("Enable").dataset.panelState).toBe("pending");
    fireEvent.click(screen.getByRole("button", { name: "断能" }));
    expect(onEnableChoice).toHaveBeenCalledWith(0);

    fireEvent.click(button("Reset"));
    expect(onReset).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认复位" }));
    expect(onReset).toHaveBeenCalledOnce();
    expect(button("Reset").dataset.panelState).toBe("warning");
  });

  it("禁用时实体入口和屏幕按钮共享门禁", () => {
    const { container } = renderBar({ allowed: () => false });
    const commands = container.querySelectorAll<HTMLButtonElement>("[data-panel-command]");
    expect(commands.length).toBe(3);
    for (const button of commands) {
      expect(button.disabled).toBe(true);
      fireEvent.click(button);
    }
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});
