// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DisplayLengthUnitProvider } from "@/app/project/display-length-unit-provider";
import { ModelArrayDialog } from "./ModelArrayDialog";

afterEach(cleanup);

describe("模型阵列窗口", () => {
  it("按显示单位填写，提交时换算为毫米并报告生成数量", () => {
    const onGenerate = vi.fn(() => null);
    const onClose = vi.fn();
    render(
      <DisplayLengthUnitProvider initialUnit="m">
        <ModelArrayDialog
          prompt={{ sourceCount: 2, availableIds: 20, pivot: { x: 1500, y: 0, z: -200 } }}
          onClose={onClose}
          onGenerate={onGenerate}
        />
      </DisplayLengthUnitProvider>,
    );
    fireEvent.change(screen.getByLabelText("移动步长 X"), { target: { value: "2.25" } });
    // 界面 Z 是竖直轴，对应场景 y
    fireEvent.change(screen.getByLabelText("旋转步长 Z"), { target: { value: "45" } });
    fireEvent.change(screen.getByLabelText("副本组数"), { target: { value: "2" } });
    expect(screen.getByText("每组 2 个模型，共生成 4 个副本。")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "生成阵列" }));
    expect(onGenerate).toHaveBeenCalledWith({
      copies: 2,
      translation: { x: 2250, y: 0, z: 0 },
      rotation: { x: 0, y: 45, z: 0 },
      pivot: { x: 1500, y: 0, z: -200 },
    });
    expect(onClose).toHaveBeenCalledOnce();
  });
});
