// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import { SequenceMotionReportDialog } from "./sequence-motion-report-dialog";

vi.mock("@/app/project/display-length-unit-provider", () => ({ useSessionDisplayLengthUnit: () => "mm" }));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
const draft: ActionSequenceConfig = {
  id: 4, name: "动作 4", trajectoryMode: false,
  blocks: [{ kind: "pose", id: "a", objectId: 1, atMs: 6500, pose: { v1: 0 } },
    { kind: "pose", id: "b", objectId: 1, atMs: 7800, pose: { v1: 100 } }],
  segments: [{ fromRef: "a", toRef: "b", settings: { profiles: {
    v1: { kind: "trapezoid", params: { accelMs: 225, decelMs: 200 } }, v2: { kind: "idle" }, v3: { kind: "idle" },
  } } }],
};
const props = {
  sequence: draft, resolved: resolveActionSequence(draft), error: null, selectedIds: [1],
  objects: [{ id: 1, name: "升降台", unit: "mm", currentPosition: 0, axisLabel: "升降", enabled: true, enabledAxes: ["v1" as const] }],
  onClose: vi.fn(), onLocate: vi.fn(),
};
const twoModels: ActionSequenceConfig = {
  ...draft,
  blocks: [...draft.blocks, { kind: "pose", id: "d", objectId: 2, atMs: 100, pose: { v1: 350 } }],
};
const twoModelProps = {
  ...props, sequence: twoModels, resolved: resolveActionSequence(twoModels),
  objects: [
    { ...props.objects[0]!, rangeByAxis: { v1: { min: 0, max: 50 } } },
    { ...props.objects[0]!, id: 2, name: "吊杆", rangeByAxis: { v1: { min: 0, max: 400 } } },
  ],
};
describe("motion report dialog", () => {
  it("gives each metric one time and locates the start of the first equally fast plateau", () => {
    const roundTrip: ActionSequenceConfig = {
      ...draft,
      blocks: [...draft.blocks, { kind: "pose", id: "c", objectId: 1, atMs: 9100, pose: { v1: 0 } }],
      segments: [...draft.segments, { ...draft.segments[0]!, fromRef: "b", toRef: "c" }],
    };
    render(<SequenceMotionReportDialog {...props} sequence={roundTrip} resolved={resolveActionSequence(roundTrip)} />);
    expect(screen.getByRole("columnheader", { name: "发生时间（s）" })).toBeTruthy();
    const speed = screen.getByText("最大速度").closest("tr")!;
    const time = within(speed).getByRole("button");
    expect(time.textContent).toBe("6.725");
    expect(screen.queryByText(/另有|～/)).toBeNull();
    fireEvent.click(time);
    expect(props.onLocate).toHaveBeenCalledWith(expect.objectContaining({ objectId: 1, atMs: 6725, sourceId: "a->b" }));
    expect(props.onClose).toHaveBeenCalled();
  });
  it("opens on an overview for the current scope and lets the user inspect each model", () => {
    render(<SequenceMotionReportDialog {...twoModelProps} selectedIds={[]} />);

    const nav = within(screen.getByRole("navigation", { name: "校验视图" }));
    const maxRow = () => screen.getByText("最大位置").closest("tr")!;
    expect(screen.getByRole("columnheader", { name: /来源/ })).toBeTruthy();
    // 吊杆 350 更大但没超，先显示超限的升降台
    expect(within(maxRow()).getByText("升降台")).toBeTruthy();
    expect(maxRow().textContent).toMatch(/100/);
    expect(maxRow().textContent).toContain("超限");
    expect(screen.getByText(/异常数量/).textContent).toMatch(/异常数量\s*[：:]?\s*1\b/);

    fireEvent.click(nav.getByRole("button", { name: /升降台/ }));
    expect(maxRow().textContent).toMatch(/100/);
    expect(maxRow().textContent).toContain("超限");
    expect(screen.queryByRole("columnheader", { name: /来源/ })).toBeNull();

    fireEvent.click(nav.getByRole("button", { name: /吊杆/ }));
    expect(maxRow().textContent).toMatch(/350/);
    expect(maxRow().textContent).not.toContain("超限");

    fireEvent.click(nav.getByRole("button", { name: /总览/ }));
    fireEvent.click(within(maxRow()).getByRole("button"));
    expect(props.onLocate).toHaveBeenCalledWith(expect.objectContaining({ objectId: 1, atMs: 7800 }));
  });
  it("pages through the same views as the sidebar and returns to the overview when scope changes", () => {
    render(<SequenceMotionReportDialog {...twoModelProps} selectedIds={[1]} />);
    const back = screen.getByRole("button", { name: "上一页" });
    const next = screen.getByRole("button", { name: "下一页" });
    const nav = within(screen.getByRole("navigation", { name: "校验视图" }));

    expect(back.matches(":disabled")).toBe(true);
    expect(nav.queryByRole("button", { name: "吊杆" })).toBeNull();
    fireEvent.click(next);
    expect(nav.getByRole("button", { name: "升降台", current: "page" })).toBeTruthy();
    expect(next.matches(":disabled")).toBe(true);
    fireEvent.click(back);
    expect(nav.getByRole("button", { name: "总览", current: "page" })).toBeTruthy();

    fireEvent.click(next);
    fireEvent.click(screen.getByRole("button", { name: "整个序列" }));
    expect(nav.getByRole("button", { name: "总览", current: "page" })).toBeTruthy();
    expect(back.matches(":disabled")).toBe(true);
    expect(nav.getByRole("button", { name: "吊杆" })).toBeTruthy();
    expect(screen.getByText("1 / 3")).toBeTruthy();
  });
  it("lets an out-of-sequence selection explicitly switch to the entire sequence", () => {
    render(<SequenceMotionReportDialog {...props} selectedIds={[9]} />);
    expect(screen.getByText("选中的模型未参与此序列")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "整个序列" }));
    expect(screen.getByText("最大速度")).toBeTruthy();
  });
  it("shows the resolver error for an invalid draft", () => {
    render(<SequenceMotionReportDialog {...props} resolved={null} error="无法解析引用" />);
    expect(screen.getByRole("alert").textContent).toContain("无法解析引用");
  });
  it("keeps an unconfigured model's validation message accessible in its own view", () => {
    render(<SequenceMotionReportDialog {...props} objects={[]} />);
    const nav = within(screen.getByRole("navigation", { name: "校验视图" }));
    fireEvent.click(nav.getByRole("button", { name: /模型 1/ }));
    expect(screen.getByText(/缺少模型配置/)).toBeTruthy();
    expect(screen.queryByText("最大位置")).toBeNull();
  });
});
