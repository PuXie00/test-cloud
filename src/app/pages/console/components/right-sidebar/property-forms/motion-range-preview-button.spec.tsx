// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReadOnlyScope } from "@/app/components/ics/read-only-scope";
import { MOTION_DEFAULTS } from "@/app/project/configuration-rules";
import { DisplayLengthUnitProvider } from "@/app/project/display-length-unit-provider";
import type { SetupMotionRangePreview } from "@/app/viz3d";
import { MotionAxisRangeField } from "./motion-axis-range-field";
import { MotionRangePreviewButton } from "./motion-range-preview-button";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const request: SetupMotionRangePreview = { objectId: "1", axis: "v1", min: 300, max: 1200 };
const name = "在 3D 中查看行程范围";
const makeEngine = () => ({ setSetupMotionRangePreview: vi.fn() });

describe("搭建页运动范围预览", () => {
  it("悬停时显示当前字段的原始数值，移开时隐藏", () => {
    const engine = makeEngine();
    render(
      <DisplayLengthUnitProvider initialUnit="m">
        <MotionAxisRangeField
          axis="move"
          value={{ ...MOTION_DEFAULTS.move, minAngle: request.min, maxAngle: request.max }}
          onChange={vi.fn()}
          preview={{ engine, objectId: request.objectId }}
        />
      </DisplayLengthUnitProvider>,
    );
    const button = screen.getByRole("button", { name });
    expect(engine.setSetupMotionRangePreview).not.toHaveBeenCalled();
    fireEvent.pointerOver(button, { pointerType: "mouse" });
    expect(engine.setSetupMotionRangePreview).toHaveBeenLastCalledWith([request]);
    fireEvent.pointerOut(button, { pointerType: "mouse", relatedTarget: document.body });
    expect(engine.setSetupMotionRangePreview).toHaveBeenLastCalledWith([]);
  });

  it("偏转预览使用摆动 X 的配置范围，并响应预览时的范围更新", () => {
    const engine = makeEngine();
    const renderRange = (swingRange: { min: number; max: number }) => (
      <DisplayLengthUnitProvider initialUnit="mm">
        <MotionAxisRangeField
          axis="yawY"
          value={{ ...MOTION_DEFAULTS.yawY, minAngle: 0, maxAngle: 360 }}
          onChange={vi.fn()}
          preview={{ engine, objectId: "1", swingRange }}
        />
      </DisplayLengthUnitProvider>
    );
    const swingRange = { min: -20, max: 0 };
    const { rerender } = render(renderRange(swingRange));
    const button = screen.getByRole("button", { name: "在 3D 中查看偏转角范围" });
    fireEvent.pointerOver(button, { pointerType: "mouse" });
    expect(engine.setSetupMotionRangePreview).toHaveBeenLastCalledWith([
      { objectId: "1", axis: "v3", min: 0, max: 360, swingRange },
    ]);

    const updated = { min: -10, max: 15 };
    rerender(renderRange(updated));
    expect(engine.setSetupMotionRangePreview).toHaveBeenLastCalledWith([
      { objectId: "1", axis: "v3", min: 0, max: 360, swingRange: updated },
    ]);
  });

  it("短触和滚动不展示，长按达到时限才展示且松手隐藏", () => {
    vi.useFakeTimers();
    const engine = makeEngine();
    const { unmount } = render(<MotionRangePreviewButton engine={engine} label="行程范围" requests={[request]} />);
    const button = screen.getByRole("button", { name });
    const touch = { pointerType: "touch", pointerId: 1, button: 0, clientX: 10, clientY: 10 };

    fireEvent.pointerDown(button, touch);
    act(() => { vi.advanceTimersByTime(399); });
    expect(engine.setSetupMotionRangePreview).not.toHaveBeenCalled();
    fireEvent.pointerUp(button, touch);
    act(() => { vi.advanceTimersByTime(1); });
    expect(engine.setSetupMotionRangePreview).not.toHaveBeenCalled();

    fireEvent.pointerDown(button, touch);
    fireEvent.pointerMove(button, { ...touch, clientY: 19 });
    act(() => { vi.advanceTimersByTime(400); });
    expect(engine.setSetupMotionRangePreview).not.toHaveBeenCalled();

    fireEvent.pointerDown(button, touch);
    act(() => { vi.advanceTimersByTime(400); });
    expect(engine.setSetupMotionRangePreview).toHaveBeenLastCalledWith([request]);
    fireEvent.pointerUp(button, touch);
    expect(engine.setSetupMotionRangePreview).toHaveBeenLastCalledWith([]);

    fireEvent.pointerDown(button, touch);
    unmount();
    act(() => { vi.advanceTimersByTime(400); });
    expect(engine.setSetupMotionRangePreview).toHaveBeenCalledTimes(2);
  });

  it("键盘可以在只读属性区查看范围，失去焦点时隐藏", () => {
    const engine = makeEngine();
    render(
      <ReadOnlyScope readOnly>
        <MotionRangePreviewButton engine={engine} label="行程范围" requests={[request]} />
      </ReadOnlyScope>,
    );
    const button = screen.getByRole("button", { name });
    const matches = button.matches.bind(button);
    // jsdom 不跟踪键盘与指针输入的焦点可见状态。
    const focusVisible = vi.spyOn(button, "matches")
      .mockImplementation((selector) => selector === ":focus-visible" || matches(selector));
    act(() => { button.focus(); });
    expect(engine.setSetupMotionRangePreview).toHaveBeenLastCalledWith([request]);
    act(() => { button.blur(); });
    expect(engine.setSetupMotionRangePreview).toHaveBeenLastCalledWith([]);

    focusVisible.mockRestore();
    act(() => { button.focus(); });
    expect(engine.setSetupMotionRangePreview).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(button, { key: "Enter" });
    expect(engine.setSetupMotionRangePreview).toHaveBeenLastCalledWith([request]);
    fireEvent.keyDown(button, { key: "Escape" });
    expect(engine.setSetupMotionRangePreview).toHaveBeenLastCalledWith([]);
  });

  it("旧入口卸载时保留当前范围，当前入口卸载后清除", () => {
    const engine = makeEngine();
    const next = { ...request, objectId: "2" };
    const view = (showFirst: boolean) => (
      <>
        {showFirst ? <MotionRangePreviewButton key="first" engine={engine} label="第一个范围" requests={[request]} /> : null}
        <MotionRangePreviewButton key="next" engine={engine} label="第二个范围" requests={[next]} />
      </>
    );
    const { rerender, unmount } = render(view(true));
    fireEvent.pointerOver(screen.getByRole("button", { name: "在 3D 中查看第一个范围" }), { pointerType: "mouse" });
    fireEvent.pointerOver(screen.getByRole("button", { name: "在 3D 中查看第二个范围" }), { pointerType: "mouse" });
    expect(engine.setSetupMotionRangePreview).toHaveBeenLastCalledWith([next]);
    rerender(view(false));
    expect(engine.setSetupMotionRangePreview).toHaveBeenCalledTimes(2);
    unmount();
    expect(engine.setSetupMotionRangePreview).toHaveBeenLastCalledWith([]);
  });
});
