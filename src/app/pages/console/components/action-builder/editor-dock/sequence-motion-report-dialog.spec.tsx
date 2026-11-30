// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import { SequenceMotionReportDialog } from "./sequence-motion-report-dialog";

vi.mock("@/app/project/display-length-unit-provider", () => ({ useSessionDisplayLengthUnit: () => "mm" }));
afterEach(cleanup);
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
describe("motion report dialog", () => {
  it("shows each metric's own time on first open and locates the exact start of a plateau", () => {
    render(<SequenceMotionReportDialog {...props} />);
    expect(screen.getByRole("columnheader", { name: "发生时间（s）" })).toBeTruthy();
    const speed = screen.getByText("最大速度").closest("tr")!;
    fireEvent.click(within(speed).getByRole("button", { name: "6.725～7.6" }));
    expect(props.onLocate).toHaveBeenCalledWith(expect.objectContaining({ objectId: 1, atMs: 6725, sourceId: "a->b" }));
    expect(props.onClose).toHaveBeenCalled();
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
});
