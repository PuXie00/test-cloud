// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PosePreviewOverlay } from "./PosePreviewOverlay";

const { state } = vi.hoisted(() => ({
  state: { posePreview: null as unknown, clearPosePreview: vi.fn(), handleCreatePose: vi.fn() },
}));
vi.mock("../../components/action-builder/use-action-builder", () => ({
  useActionBuilder: () => ({ ...state, getTimelineObject: (id: number) => (id === 1 ? { name: "升降台-01" } : undefined) }),
}));

/** 每台改哪个位姿；null 是新加 */
const show = (blockIds: Record<number, string | null>) => {
  const ids = Object.keys(blockIds).map(Number);
  state.posePreview = {
    values: new Map(ids.map((id) => [id, { v1: 100 }])),
    targets: new Map(ids.map((id) => [id, { blockId: blockIds[id], atMs: 1000 }])),
  };
  cleanup();
  render(<PosePreviewOverlay />);
  return within(screen.getByRole("group", { name: "修改位姿" }));
};

beforeEach(() => {
  state.posePreview = null;
  state.clearPosePreview.mockClear();
  state.handleCreatePose.mockClear();
});
afterEach(cleanup);

it("没在改位姿时不出现", () => {
  render(<PosePreviewOverlay />);
  expect(screen.queryByRole("group")).toBeNull();
});

it("写着改的是谁，更新、取消和右侧是同一件事", () => {
  const bar = show({ 1: "a" });
  expect(bar.getByText("修改中 · 升降台-01")).toBeTruthy();
  fireEvent.click(bar.getByRole("button", { name: "更新" }));
  expect(state.handleCreatePose).toHaveBeenCalledWith([1]);
  fireEvent.click(bar.getByRole("button", { name: "取消" }));
  expect(state.clearPosePreview).toHaveBeenCalledOnce();
});

it("这一刻没有位姿的是添加，两种都有就写明；几台一起只写台数", () => {
  expect(show({ 1: null }).getByRole("button", { name: "添加" })).toBeTruthy();
  const mixed = show({ 1: "a", 2: null, 3: null });
  expect(mixed.getByText("修改中 · 3 台")).toBeTruthy();
  fireEvent.click(mixed.getByRole("button", { name: "更新并添加" }));
  expect(state.handleCreatePose).toHaveBeenCalledWith([1, 2, 3]);
});
