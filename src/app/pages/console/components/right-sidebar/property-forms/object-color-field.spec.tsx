// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ObjectColorField, normalizeObjectColor } from "./object-color-field";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ObjectColorField", () => {
  it("点色块立即应用，自定义调色只预览最后一帧，应用时提交一次", () => {
    const onChange = vi.fn();
    const onPreview = vi.fn();
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
    render(<ObjectColorField value="#869398" onChange={onChange} onPreview={onPreview} />);

    fireEvent.click(screen.getByRole("button", { name: "颜色 #4ade80" }));
    expect(onChange.mock.calls).toEqual([["#4ade80"]]);
    fireEvent.click(screen.getByRole("button", { name: "自定义颜色" }));
    const hex = screen.getByRole("textbox", { name: "颜色十六进制值" });
    fireEvent.change(hex, { target: { value: "#ff0000" } });
    fireEvent.change(hex, { target: { value: "#123456" } });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(frames).toHaveLength(1);
    act(() => frames[0]!(0));
    expect(onPreview.mock.calls).toEqual([["#123456"]]);

    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    expect(onChange.mock.calls).toEqual([["#4ade80"], ["#123456"]]);
    expect(onPreview.mock.calls).toEqual([["#123456"], [null]]);
  });

  it("自定义入口始终可见，自定义值展示在按钮上并用于再次编辑", () => {
    const { rerender } = render(<ObjectColorField value="#4ADE80" onChange={() => {}} />);
    expect(screen.getByRole("button", { name: "颜色 #4ade80" }).getAttribute("aria-pressed")).toBe(
      "true",
    );

    rerender(<ObjectColorField value="#123456" onChange={() => {}} />);
    expect(
      screen.getAllByRole("button").every((button) => button.getAttribute("aria-pressed") !== "true"),
    ).toBe(true);
    const trigger = screen.getByRole("button", { name: "自定义颜色" });
    expect(trigger.textContent).toContain("#123456");
    fireEvent.click(trigger);
    expect((screen.getByRole("textbox", { name: "颜色十六进制值" }) as HTMLInputElement).value).toBe("#123456");
  });

  it("拖动调色盘预览，取消后清除预览且不提交", () => {
    const onPreview = vi.fn();
    const onChange = vi.fn();
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
    // jsdom 的 MouseEvent 可保留坐标；补齐调色盘使用的指针捕获接口。
    vi.stubGlobal("PointerEvent", MouseEvent);
    render(<ObjectColorField value="#ff0000" onChange={onChange} onPreview={onPreview} />);
    fireEvent.click(screen.getByRole("button", { name: "自定义颜色" }));
    const plane = screen.getByRole("button", { name: "饱和度和明度，用方向键调整" });
    plane.setPointerCapture = vi.fn();
    plane.hasPointerCapture = () => true;
    vi.spyOn(plane, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 100));
    fireEvent.pointerDown(plane, { clientX: 100, clientY: 0 });
    fireEvent.pointerMove(plane, { clientX: 50, clientY: 50 });
    expect(onChange).not.toHaveBeenCalled();
    expect(frames).toHaveLength(1);
    act(() => frames[0]!(0));
    expect(onPreview.mock.calls).toEqual([["#804040"]]);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(onPreview.mock.calls).toEqual([["#804040"], [null]]);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("只有传了 tintModel 才显示模型染色开关", () => {
    const onTint = vi.fn();
    const { rerender } = render(
      <ObjectColorField value="#869398" onChange={() => {}} onTintModelChange={onTint} />,
    );
    expect(screen.queryByRole("switch", { name: "模型染色" })).toBeNull();

    rerender(
      <ObjectColorField
        value="#869398"
        onChange={() => {}}
        tintModel={false}
        onTintModelChange={onTint}
      />,
    );
    fireEvent.click(screen.getByRole("switch", { name: "模型染色" }));
    expect(onTint).toHaveBeenCalledWith(true);
  });

  it("取色器只接受 #rrggbb，其它退回默认色", () => {
    expect(normalizeObjectColor("#ABCDEF")).toBe("#abcdef");
    expect(normalizeObjectColor("#abc")).toBe("#869398");
    expect(normalizeObjectColor(null)).toBe("#869398");
  });
});
