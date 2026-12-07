// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import { ActionBuilderRightSidebar } from "./action-builder-right-sidebar";

const broken: ActionSequenceConfig = {
  id: 97,
  name: "Broken",
  trajectoryMode: false,
  blocks: [
    {
      id: "bad-preset",
      kind: "static-preset",
      presetId: "not-a-preset",
      atMs: 1000,
      orderedObjectIds: [7],
      params: { v1: 0, v2: 0, v3: 0 },
    },
  ],
  segments: [],
};

const { builderState } = vi.hoisted(() => ({
  builderState: { current: {} as Record<string, unknown> },
}));

vi.mock("./use-action-builder", () => ({
  useActionBuilder: () => builderState.current,
}));

vi.mock("@/app/project/display-length-unit-provider", () => ({
  useSessionDisplayLengthUnit: () => "mm" as const,
}));

vi.mock("./right-panel/live-edit", () => ({ LivePoseGoBinding: () => <span>实时位姿绑定</span> }));
vi.mock("./right-panel/action-manual-control-tab", () => ({ ActionManualControlTab: () => <div>手动操作内容</div> }));
vi.mock("../program-panel/program-panel", () => ({
  ProgramPanel: ({ variant }: { variant: string }) => <div>{variant === "authoring" && "节目编排内容"}</div>,
}));

const mockBuilder = (overrides: Record<string, unknown> = {}) => {
  builderState.current = {
    activeRightTab: "selection",
    setActiveRightTab: vi.fn(),
    sequence: broken,
    dockMode: "sequence",
    selection: { kind: "block", blockId: "bad-preset" },
    selectedObjectIds: [],
    sequenceMissingHint: false,
    handleReplaceTimelineBlock: vi.fn(),
    handleUpdateSegmentSettings: vi.fn(),
    handleBlockDelete: vi.fn(),
    handleTrajectoryModeChange: vi.fn(),
    handleLoopChange: vi.fn(),
    handleCreatePose: vi.fn(),
    handleCreateSetEnabled: vi.fn(),
    handleCreateSequence: vi.fn(),
    handleApplyStaticPreset: vi.fn(),
    handleApplyDynamicPreset: vi.fn(),
    getTimelineObject: () => undefined,
    sequenceIssues: [],
    ...overrides,
  };
};

afterEach(() => {
  cleanup();
});

describe("action builder right sidebar", () => {
  beforeEach(() => {
    mockBuilder();
  });

  it("does not throw when rendering a sequence with an unknown preset", () => {
    expect(() => render(<ActionBuilderRightSidebar />)).not.toThrow();
    expect(screen.getByRole("button", { name: "删除" })).not.toBeNull();
  });

  it.each(["manual", "program"])("keeps selection properties visible when the shared tab is %s", (activeRightTab) => {
    mockBuilder({ activeRightTab, liveMode: true });
    const view = render(<ActionBuilderRightSidebar propertiesOnly />);
    expect(screen.getByRole("button", { name: "删除" })).toBeTruthy();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.getByText("实时位姿绑定")).toBeTruthy();
    expect(screen.queryByText("节目编排内容")).toBeNull();
    expect(screen.queryByText("手动操作内容")).toBeNull();

    mockBuilder({ activeRightTab, liveMode: false });
    view.rerender(<ActionBuilderRightSidebar propertiesOnly />);
    expect(screen.queryByText("实时位姿绑定")).toBeNull();
    expect(screen.getByRole("button", { name: "删除" })).toBeTruthy();
  });

  it("lets the single-screen sidebar switch between properties, manual control and program management", () => {
    const setActiveRightTab = vi.fn();
    mockBuilder({ setActiveRightTab });
    const view = render(<ActionBuilderRightSidebar />);
    expect(screen.getByRole("tab", { name: "属性", selected: true })).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "手动控制" }));
    expect(setActiveRightTab).toHaveBeenCalledWith("manual");
    mockBuilder({ activeRightTab: "manual", setActiveRightTab });
    view.rerender(<ActionBuilderRightSidebar />);
    expect(screen.getByText("手动操作内容")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "删除" })).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "节目管理" }));
    expect(setActiveRightTab).toHaveBeenCalledWith("program");
    mockBuilder({ activeRightTab: "program", setActiveRightTab });
    view.rerender(<ActionBuilderRightSidebar />);
    expect(screen.getByText("节目编排内容")).toBeTruthy();
    expect(screen.queryByText("手动操作内容")).toBeNull();
  });

  it("does not show a trajectory switch in the right panel when nothing is selected", () => {
    mockBuilder({
      sequence: {
        id: 1,
        name: "Seq",
        trajectoryMode: false,
        blocks: [],
        segments: [],
      },
      selection: null,
    });
    render(<ActionBuilderRightSidebar />);
    expect(screen.queryByRole("switch", { name: "强制轨迹" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "循环" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "动作序列" })).toBeNull();
  });
});
