// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import { ActionEditActions, ActionManualControlTab } from "./action-manual-control-tab";
import { LivePoseGoBinding } from "./live-edit";

/** 联机时右侧面板挂着绑定（不管在哪个页签）和手动控制页 */
const LiveManualTab = () => (
  <>
    <LivePoseGoBinding />
    <ActionManualControlTab />
  </>
);

type PanelProps = {
  mainActions?: ReactNode;
  objectIds?: readonly number[];
  liveLabel?: string | null;
  liveHint?: string | null;
  saveLabel?: string;
  saveBlockedReason?: string | null;
  onSaveCurrentPose: (request: { objectIds: readonly number[] }) => void;
  onDimensionWrite?: (write: { mode: "abs" | "rel"; axis: "v1" | "v2" | "v3"; value: number }) => void;
  onCaptureAxis?: (axis: "v1" | "v2" | "v3") => void;
};

const { state } = vi.hoisted(() => ({
  state: {
    builder: {} as Record<string, unknown>,
    canEdit: true,
    snapshots: new Map<number, unknown>(),
    goEntries: [] as unknown[],
    bind: vi.fn(),
    panel: null as PanelProps | null,
  },
}));

vi.mock("../use-action-builder", () => ({ useActionBuilder: () => state.builder }));
vi.mock("@/app/auth/permissions", () => ({
  usePermissions: () => ({ can: (permission: string) => permission === "action.edit" && state.canEdit }),
}));
vi.mock("../../../hooks/use-controlled-objects", () => ({
  useControlledObjects: () => ({ getById: (id: number) => state.snapshots.get(id) }),
}));
vi.mock("../../../hooks/use-project-store", () => ({ useProjectStore: () => ({ objects: [] }) }));
vi.mock("../../../hooks/go-ready-provider", () => ({
  useGoReady: () => ({ state: { phase: "armed", mode: "abs", entries: state.goEntries }, bind: state.bind }),
}));
vi.mock("../../right-tab-panel/manual-control-tab/manual-control-panel", () => ({
  ManualControlPanel: (props: PanelProps) => {
    state.panel = props;
    return props.mainActions ?? null;
  },
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

const sequence: ActionSequenceConfig = {
  id: 1,
  name: "Seq",
  trajectoryMode: false,
  blocks: [
    { id: "a", kind: "pose", objectId: 7, atMs: 4000, pose: { v1: 400 } },
    { id: "b", kind: "pose", objectId: 8, atMs: 4000, pose: { v1: 500, v2: 10 } },
    { id: "c", kind: "pose", objectId: 7, atMs: 6000, pose: { v1: 600 } },
  ],
  segments: [],
};

const snapshot = (id: number, positions: { h?: number; p?: number }, status = "ready") => ({
  descriptor: {
    id,
    name: `obj${id}`,
    status,
    dimensions: [
      { key: "height", label: "升降", unit: "mm" },
      ...(id === 8 ? [{ key: "pitch", label: "摆动 X", unit: "°" }] : []),
    ],
  },
  positions,
});

const handleSaveCurrentPose = vi.fn();
const handleUpdatePosesFromLive = vi.fn();
const handleApplyPoseAxisWrite = vi.fn();

const setBuilder = (selection: unknown, extra: Record<string, unknown> = {}) => {
  state.builder = {
    sequence,
    selection,
    cursorMs: 2500,
    selectedObjectIds: [],
    timelinePlaying: false,
    handleSaveCurrentPose,
    handleUpdatePosesFromLive,
    handleApplyPoseAxisWrite,
    ...extra,
  };
};

const lastTargets = () => {
  const bindings = state.bind.mock.calls.at(-1)?.[0] as Map<string, { target: unknown; source?: unknown }> | null;
  return bindings ? [...bindings].map(([id, binding]) => [id, binding.target, binding.source]) : null;
};

beforeEach(() => {
  state.canEdit = true;
  state.snapshots = new Map<number, unknown>([
    [7, snapshot(7, { h: 403.5 })],
    [8, snapshot(8, { h: 498, p: 2 })],
  ]);
  state.goEntries = [];
  state.bind.mockClear();
  state.panel = null;
  handleSaveCurrentPose.mockClear();
  handleUpdatePosesFromLive.mockClear();
  handleApplyPoseAxisWrite.mockClear();
});

afterEach(cleanup);

describe("三屏手控的动作编辑按钮", () => {
  const commands = {
    handleUndoEdit: vi.fn(),
    handleRedoEdit: vi.fn(),
    handleBlockCopy: vi.fn(),
    handleBlockPaste: vi.fn(),
    handleSave: vi.fn(),
  };
  const actions = () => within(screen.getByRole("group", { name: "动作编辑" }));
  const button = (name: string) => actions().getByRole<HTMLButtonElement>("button", { name });
  const manualTab = () => <ActionManualControlTab mainActions={<ActionEditActions />} />;

  beforeEach(() => {
    Object.values(commands).forEach((command) => command.mockClear());
    setBuilder({ kind: "block", blockId: "a" }, {
      selectedSequenceId: sequence.id,
      selectedObjectIds: [7],
      canUndoEdit: true,
      canRedoEdit: true,
      canPasteBlock: true,
      draftSequenceIds: new Set([sequence.id]),
      ...commands,
    });
  });

  it("在手控面板内调用对应的动作命令，保存当前序列", () => {
    render(manualTab());
    const bindings = [
      ["撤销", commands.handleUndoEdit], ["重做", commands.handleRedoEdit],
      ["复制", commands.handleBlockCopy], ["粘贴", commands.handleBlockPaste],
      ["保存", commands.handleSave],
    ] as const;
    expect(actions().getAllByRole("button")).toHaveLength(bindings.length);
    for (const [name, command] of bindings) {
      fireEvent.click(button(name));
      expect(command).toHaveBeenCalledTimes(1);
    }
    expect(handleSaveCurrentPose).not.toHaveBeenCalled();
  });

  it("无编辑历史、无选中动作块和目标物体、只有其他序列有草稿时禁用相应操作", () => {
    Object.assign(state.builder, {
      selection: null, selectedObjectIds: [],
      canUndoEdit: false, canRedoEdit: false,
      draftSequenceIds: new Set([sequence.id + 1]),
    });
    render(manualTab());
    for (const name of ["撤销", "重做", "复制", "粘贴", "保存"]) {
      expect(button(name).disabled).toBe(true);
      fireEvent.click(button(name));
    }
    for (const command of Object.values(commands)) expect(command).not.toHaveBeenCalled();
  });

  it("已选目标物体时，粘贴仍需要剪贴板中有动作块且当前打开了序列", () => {
    state.builder.canPasteBlock = false;
    const { rerender } = render(manualTab());
    expect(button("粘贴").disabled).toBe(true);

    Object.assign(state.builder, { canPasteBlock: true, selectedSequenceId: null, sequence: null, selection: null });
    rerender(manualTab());
    expect(button("粘贴").disabled).toBe(true);
  });

  it("只读用户可以复制所选动作块，其余编辑按钮隐藏", () => {
    state.canEdit = false;
    render(manualTab());
    expect(actions().getAllByRole("button")).toEqual([button("复制")]);
    expect(button("复制").disabled).toBe(false);
    fireEvent.click(button("复制"));
    expect(commands.handleBlockCopy).toHaveBeenCalledTimes(1);
  });
});

describe("ActionManualControlTab live pose editing", () => {
  it("binds the selected poses as GO targets and writes the live position back on 取当前", () => {
    setBuilder({ kind: "multi-block", blockIds: ["a", "b"] });
    const { unmount } = render(<LiveManualTab />);

    const bindings = state.bind.mock.calls.at(-1)?.[0] as Map<string, { target: unknown }>;
    expect([...bindings.entries()].map(([id, binding]) => [id, binding.target])).toEqual([
      ["7", { v1: 400 }],
      // 物体 8 的虚轴2 设定了 10
      ["8", { v1: 500, v2: 10 }],
    ]);
    expect(state.panel).toMatchObject({
      objectIds: [7, 8],
      liveLabel: "联机编辑 4.0 s 的 2 个位姿",
      saveLabel: "取当前 → 更新 2 个位姿",
      saveBlockedReason: null,
    });

    state.panel!.onSaveCurrentPose({ objectIds: [7, 8] });
    expect(handleSaveCurrentPose).not.toHaveBeenCalled();
    const [blockIds, liveFor] = handleUpdatePosesFromLive.mock.calls[0]!;
    expect(blockIds).toEqual(["a", "b"]);
    expect(liveFor(8)).toEqual({ v1: 498, v2: 2 });

    unmount();
    expect(state.bind).toHaveBeenLastCalledWith(null);
  });

  it("blocks 取当前 while a bound device moves or two poses share an object", () => {
    setBuilder({ kind: "block", blockId: "a" });
    state.snapshots.set(7, snapshot(7, { h: 380 }, "running"));
    render(<LiveManualTab />);
    expect(state.panel?.saveBlockedReason).toBe("设备运动中，停稳后再取当前");
    cleanup();

    // 刚按 GO、遥测还没报运动
    state.snapshots.set(7, snapshot(7, { h: 380 }));
    state.goEntries = [
      { objectId: "7", target: { v1: 400 }, current: {}, dispatched: true, dispatchedAt: Date.now() },
    ];
    render(<LiveManualTab />);
    expect(state.panel?.saveBlockedReason).toBe("设备运动中，停稳后再取当前");
    cleanup();

    // 早就下发、遥测已经静止（没走到容差内）也可以取当前
    state.goEntries = [
      { objectId: "7", target: { v1: 400 }, current: {}, dispatched: true, dispatchedAt: Date.now() - 5000 },
    ];
    render(<LiveManualTab />);
    expect(state.panel?.saveBlockedReason).toBeNull();
    cleanup();

    state.goEntries = [];
    setBuilder({ kind: "multi-block", blockIds: ["a", "c"] });
    render(<LiveManualTab />);
    expect(state.panel?.saveBlockedReason).toBe(
      "同一物体选了多个时刻的位姿，联机时每个物体只能选一个",
    );
    expect(state.panel?.objectIds).toBeUndefined();
    expect(state.bind).toHaveBeenLastCalledWith(null);
  });

  it("without selected poses saves at the playhead as before", () => {
    setBuilder(null);
    render(<ActionManualControlTab />);
    // 没选位姿：影子跟着游标（两台都在序列里）
    expect(state.panel).toMatchObject({
      saveLabel: "取当前 → 写入 2.5 s",
      liveLabel: "影子跟着游标：2.5 s · 2 台",
    });
    state.panel!.onSaveCurrentPose({ objectIds: [7] });
    expect(handleSaveCurrentPose).toHaveBeenCalledWith({ objectIds: [7] });
    expect(handleUpdatePosesFromLive).not.toHaveBeenCalled();
  });
});

describe("the shadow on the action page", () => {
  it("follows the playhead without a selected pose and holds still while playing", () => {
    setBuilder(null);
    const { rerender } = render(<LivePoseGoBinding />);
    // 2.5 s 在第一个位姿之前：取它们的第一帧
    const cursor = { kind: "cursor", atMs: 2500 };
    expect(lastTargets()).toEqual([
      ["7", { v1: 400 }, cursor],
      ["8", { v1: 500, v2: 10 }, cursor],
    ]);
    expect(state.bind.mock.calls.at(-1)?.[1]).toEqual({ exclusive: true });

    state.bind.mockClear();
    setBuilder(null, { cursorMs: 5000, timelinePlaying: true });
    rerender(<LivePoseGoBinding />);
    expect(state.bind).not.toHaveBeenCalled();

    setBuilder(null, { cursorMs: 5000, timelinePlaying: false });
    rerender(<LivePoseGoBinding />);
    expect(lastTargets()?.[0]?.[2]).toEqual({ kind: "cursor", atMs: 5000 });
  });

  it("shadows only the selected objects of the sequence", () => {
    setBuilder(null, { selectedObjectIds: [8] });
    render(<LivePoseGoBinding />);
    expect(lastTargets()?.map(([id]) => id)).toEqual(["8"]);
  });

  it("keeps targets set by 去这里 until the playhead moves", () => {
    state.goEntries = [
      { objectId: "7", target: { v1: 100 }, current: { v1: 0 }, source: { kind: "sequence", name: "开场" } },
    ];
    setBuilder(null);
    const { rerender } = render(<LivePoseGoBinding />);
    expect(state.bind).not.toHaveBeenCalled();
    setBuilder(null, { cursorMs: 3000 });
    rerender(<LivePoseGoBinding />);
    expect(state.bind.mock.calls.at(-1)?.[1]).toEqual({ exclusive: true });
  });

  it("writes 维度控制 straight into the selected poses and takes one axis from the live position", () => {
    setBuilder({ kind: "multi-block", blockIds: ["a", "b"] });
    render(<ActionManualControlTab />);
    expect(state.panel?.liveHint).toBe("维度控制直接改位姿（可撤销）；点动到位后按「取当前」写回");
    state.panel!.onDimensionWrite!({ mode: "abs", axis: "v1", value: 450 });
    expect(handleApplyPoseAxisWrite).toHaveBeenCalledWith(["a", "b"], { mode: "abs", axis: "v1", value: 450 });

    state.panel!.onCaptureAxis!("v2");
    const [ids, liveFor] = handleUpdatePosesFromLive.mock.calls[0] as [string[], (id: number) => unknown];
    expect(ids).toEqual(["a", "b"]);
    // 只取这一根轴：物体 8 的虚轴2，物体 7 没有虚轴2
    expect(liveFor(8)).toEqual({ v2: 2 });
    expect(liveFor(7)).toBeNull();
  });

  it("leaves 维度控制 setting manual targets without a selected pose", () => {
    setBuilder(null);
    render(<ActionManualControlTab />);
    expect(state.panel?.onDimensionWrite).toBeUndefined();
    expect(state.panel?.onCaptureAxis).toBeUndefined();
    expect(state.panel?.liveHint).toBe("拖游标影子跟着走，按 GO 走到这一帧；设备不会自己动");
  });
});
