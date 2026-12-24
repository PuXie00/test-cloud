// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AxisDetailPanel } from "./axis-detail-panel";
import type { AxisDetailSample } from "./axis-detail-series";

vi.mock("@/app/project/display-length-unit-provider", () => ({ useSessionDisplayLengthUnit: () => "cm" }));
afterEach(cleanup);

const axes = [{ id: 12, name: "左前" }, { id: 19, name: "右后" }];
const now = 100_000;
const sample = (at: number, values: Record<string, number>, source: AxisDetailSample["source"] = "diagnostic"): AxisDetailSample =>
  ({ at, values, source });
const series = new Map([
  [12, [
    sample(now - 30_001, { motorPhaseCurrent: 700 }),
    sample(now - 501, { motorPhaseCurrent: 3.6, commandSpeed: 10 }),
    sample(now - 100, { motorPhaseCurrent: 4.8, ioInputState: 2 ** 31 + 1, ioOutputState: 0, driveStatusWord: 23 }),
    sample(now, { actualSpeed: 240 }, "base"),
  ]],
  [19, [sample(now - 501, { motorPhaseCurrent: 4 }), sample(now - 200, { motorPhaseCurrent: 6 })]],
]);

const showCurrent = () =>
  fireEvent.change(screen.getByRole("combobox", { name: "趋势指标" }), { target: { value: "motorPhaseCurrent" } });

describe("multi-axis monitoring detail", () => {
  it("opens on the load rate trend and load readings", () => {
    const samples = new Map([[12, [sample(now, { actualLoadRate: 82.6 }, "base")]]]);
    render(<AxisDetailPanel axes={axes} now={now} samples={samples} />);
    expect((screen.getByRole("combobox", { name: "趋势指标" }) as HTMLSelectElement).value).toBe("actualLoadRate");
    expect(screen.getByLabelText("负载率 · 电机 12")).toBeDefined();
    expect(screen.getByRole("tab", { name: "负载", selected: true })).toBeDefined();
    expect(screen.getByRole("cell", { name: "82.6" })).toBeDefined();
  });

  it("keeps a touched time after lift until the operator returns to live readings", () => {
    render(<AxisDetailPanel axes={axes} now={now} samples={series} />);
    const plot = screen.getByRole("slider", { name: "趋势时间游标" });
    vi.spyOn(plot, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 120));
    const touch = { pointerType: "touch", isPrimary: true, pointerId: 1, clientX: 100 };
    fireEvent.pointerDown(plot, touch);
    fireEvent.pointerUp(plot, touch);
    fireEvent.pointerOut(plot, touch);
    expect(plot.getAttribute("aria-valuenow")).toBe("10");
    fireEvent.click(screen.getByRole("button", { name: "返回实时读数" }));
    expect(plot.getAttribute("aria-valuenow")).toBe("30");
  });

  it("opens a centered dialog with the same selection, independent speed metric and synchronized cursor", () => {
    render(<AxisDetailPanel axes={axes} now={now} samples={series} />);
    const selector = screen.getByRole("combobox", { name: "趋势指标" });
    showCurrent();
    expect(screen.getByText("近 30 秒")).toBeDefined();
    expect(screen.getAllByLabelText(/相电流 · 电机/)).toHaveLength(2);
    expect(screen.queryByText("700.0")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "在弹窗中查看监控详情" }));
    const modal = within(screen.getByRole("dialog", { name: "监控详情" }));
    fireEvent.keyDown(modal.getByRole("slider"), { key: "ArrowLeft" });
    expect(modal.getByText("3.6 A")).toBeDefined();
    expect(modal.getByText("4.0 A")).toBeDefined();
    fireEvent.change(modal.getByRole("combobox"), { target: { value: "actualSpeed" } });
    expect(modal.getAllByLabelText(/实际速度 · 电机/)).toHaveLength(1);
    expect(modal.queryByLabelText(/指令速度 · 电机/)).toBeNull();
    expect(modal.queryByRole("checkbox")).toBeNull();
    fireEvent.click(modal.getByRole("tab", { name: "运动" }));
    expect(modal.getByRole("cell", { name: "24.00" })).toBeDefined();
    fireEvent.click(modal.getByRole("button", { name: /^指令速度/ }));
    expect(modal.getByLabelText("指令速度 · 电机 12")).toBeDefined();
    fireEvent.click(modal.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect((selector as HTMLSelectElement).value).toBe("commandSpeed");
  });

  it("I/O 显示有效信号名，保留未命名的高位，并区分零值和缺失", () => {
    render(<AxisDetailPanel axes={axes} now={now} samples={series} />);
    fireEvent.click(screen.getByRole("tab", { name: "I/O" }));
    expect(screen.getByRole("cell", { name: "上限位、其他信号" })).toBeDefined();
    expect(screen.getByRole("cell", { name: "无" })).toBeDefined();
    expect(screen.getAllByRole("cell", { name: "—" })).toHaveLength(2);
    expect(screen.queryByText(/^0x/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "展开左前 #12 的 I/O 位状态" }));
    expect(screen.getByLabelText("上限位 有信号")).toBeDefined();
    expect(screen.getByLabelText("下限位 无信号")).toBeDefined();
    expect(screen.getByLabelText("未定义位 31 有信号")).toBeDefined();
    expect(screen.getByLabelText("DO1 无信号")).toBeDefined();
    expect(screen.getByText("0x0017")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "展开右后 #19 的 I/O 位状态" }));
    expect(screen.getByLabelText("上限位 暂无数据")).toBeDefined();
    expect(screen.getByLabelText("DO3 暂无数据")).toBeDefined();
  });

  it("侧栏和弹窗同步刷新限位、刹车反馈和 DO 输出，过期后清除读数", () => {
    const panel = (ioInputState: number, ioOutputState: number, at = now) =>
      <AxisDetailPanel axes={[axes[0]]} now={now} samples={new Map([[12, [sample(at, {
        ioInputState, ioOutputState, driveStatusWord: 23, ethercatNetworkLinkState: 8,
      })]]])} />;
    const view = render(panel(5, 3));
    fireEvent.click(screen.getByRole("tab", { name: "I/O" }));
    expect(screen.getByRole("cell", { name: "上限位、极限开关" })).toBeDefined();
    expect(screen.getByRole("cell", { name: "DO1、DO2" })).toBeDefined();
    view.rerender(panel(26, 4));
    expect(screen.queryByText("上限位")).toBeNull();
    expect(screen.getByRole("cell", { name: "下限位、刹车1反馈、刹车2反馈" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "在弹窗中查看监控详情" }));
    const modal = within(screen.getByRole("dialog", { name: "监控详情" }));
    expect(modal.getByRole("cell", { name: "下限位、刹车1反馈、刹车2反馈" })).toBeDefined();
    expect(modal.getByRole("cell", { name: "DO3" })).toBeDefined();
    expect(modal.getByRole("cell", { name: "0x0017" })).toBeDefined();
    expect(modal.getByRole("cell", { name: "0x0008" })).toBeDefined();
    view.rerender(panel(26, 4, now - 20_000));
    expect(modal.getAllByRole("cell", { name: "—" })).toHaveLength(4);
  });

  it("leaves a gap after an interrupted source and keeps other source data and selected-axis colors", () => {
    const gap: AxisDetailSample = { at: now - 400, source: "diagnostic", values: {}, reset: true };
    const samples = new Map([[12, [sample(now - 600, {motorPhaseCurrent: 5}), gap, sample(now, {motorPhaseCurrent: 0})]], [19, [sample(now, {motorPhaseCurrent: 6})]]]);
    const view = render(<AxisDetailPanel axes={axes} now={now} samples={samples} />);
    showCurrent();
    const path = screen.getByLabelText("相电流 · 电机 12");
    expect(path.getAttribute("d")?.match(/M/g)).toHaveLength(2);
    const remainingColor = screen.getByLabelText("相电流 · 电机 19").getAttribute("stroke");
    view.rerender(<AxisDetailPanel axes={[axes[1]]} now={now} samples={samples} />);
    expect(screen.queryByLabelText("相电流 · 电机 12")).toBeNull();
    expect(screen.getByLabelText("相电流 · 电机 19").getAttribute("stroke")).toBe(remainingColor);
  });

  it("labels unsupported, waiting, stale and interrupted diagnostic sources separately", () => {
    const history = new Map<number, AxisDetailSample[]>([[12, [sample(now - 20_000, { motorPhaseCurrent: 4.2 })]]]);
    const panel = (ids: Set<number>) => <AxisDetailPanel axes={axes} now={now} samples={history} diagnosticIds={ids} />;
    const view = render(panel(new Set([12])));
    fireEvent.click(screen.getByRole("tab", { name: "电气" }));
    expect(screen.getByRole("img", { name: "诊断数据已过期" })).toBeDefined();
    expect(screen.getByRole("img", { name: "该型号不支持单轴诊断" })).toBeDefined();
    history.set(12, [{ at: now, source: "diagnostic", values: {}, reset: true }]);
    view.rerender(panel(new Set([12, 19])));
    expect(screen.getByRole("img", { name: "诊断数据已中断" })).toBeDefined();
    expect(screen.getByRole("img", { name: "等待诊断数据" })).toBeDefined();
  });
});
