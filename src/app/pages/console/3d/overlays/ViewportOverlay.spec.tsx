// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ViewportOverlay } from "./ViewportOverlay";

let projectId = "project-a";
vi.mock("@/app/project/use-project", () => ({
  useProject: () => ({ currentProject: { id: projectId } }),
}));
vi.mock("../Viz3DProvider", () => ({
  useViz3DContext: () => ({ getMode: () => "select", getViewportState: () => null, events: { on: vi.fn(), off: vi.fn() } }),
}));
vi.mock("../../hooks/use-console-nav", () => ({ useConsoleNav: () => ({ activeNav: "devices" }) }));
vi.mock("../../hooks/axis-motion", () => ({ useSetupEditState: () => ({ readOnly: true }) }));
vi.mock("../../hooks/use-sequence-preview", () => ({ useSequencePreview: () => ({ sequenceId: null }) }));
vi.mock("./ViewportCellsOverlay", () => ({ ViewportCellsOverlay: () => null }));
vi.mock("./QuickGroupMenu", () => ({ QuickGroupMenu: () => null }));
vi.mock("./ViewportRecordingControls", () => ({ ViewportRecordingControls: () => <button>录制</button> }));
vi.mock("./SafetyGroupMenu", () => ({ SafetyGroupMenu: () => <button>安全组</button> }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("录制和安全组分别保持组件身份，仅在切换工程时重置，且没有重复 key 警告", () => {
  const errors = vi.spyOn(console, "error");
  const toolbar = () => screen.getAllByRole("button");
  const { rerender } = render(<ViewportOverlay transformLockReason={null} />);
  const buttons = toolbar();
  expect(buttons).toHaveLength(2);
  rerender(<ViewportOverlay transformLockReason={null} />);
  toolbar().forEach((button, index) => expect(button).toBe(buttons[index]));
  projectId = "project-b";
  rerender(<ViewportOverlay transformLockReason={null} />);
  expect(toolbar()).toHaveLength(2);
  toolbar().forEach((button, index) => expect(button).not.toBe(buttons[index]));
  expect(errors.mock.calls.filter(([message]) => String(message).includes("same key"))).toEqual([]);
});
