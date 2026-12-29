// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DisplayLengthUnitProvider } from "@/app/project/display-length-unit-provider";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import { createPoseEditStore, PoseEditStoreContext } from "../pose-edit-store";
import type { SequenceSelection } from "../sequence-selection";
import { SequencePropertiesPanel } from "./sequence-properties-panel";

vi.mock("../use-action-builder", () => ({
  useActionBuilder: () => ({
    getTimelineObject: () => ({ enabledAxes: ["v1", "v2"] }),
    getLivePose: () => ({ v1: 0, v2: 12, v3: 0 }),
    sequenceIssues: [],
  }),
}));

// 升降在 p1 经过、摆动 X 在 p2 经过
const wave: ActionSequenceConfig = {
  id: 1,
  name: "wave",
  trajectoryMode: false,
  blocks: [
    { id: "p0", kind: "pose", objectId: 1, atMs: 0, pose: { v1: 0, v2: 0, v3: 0 } },
    { id: "p1", kind: "pose", objectId: 1, atMs: 2000, pose: { v2: 0, v3: 0 } },
    { id: "p2", kind: "pose", objectId: 1, atMs: 4000, pose: { v1: 1000, v3: 0 } },
    { id: "p3", kind: "pose", objectId: 1, atMs: 6000, pose: { v2: 1000, v3: 0 } },
  ],
  segments: [],
};

const renderPanel = (selection: SequenceSelection, sequence: ActionSequenceConfig = wave) => {
  const onReplaceBlock = vi.fn();
  const onUpdateSegment = vi.fn();
  render(
    <DisplayLengthUnitProvider initialUnit="mm">
      <PoseEditStoreContext.Provider value={createPoseEditStore()}>
        <SequencePropertiesPanel
          sequence={sequence}
          resolved={resolveActionSequence(sequence)}
          selection={selection}
          onReplaceBlock={onReplaceBlock}
          onUpdateSegment={onUpdateSegment}
          onDeleteBlock={vi.fn()}
        />
      </PoseEditStoreContext.Provider>
    </DisplayLengthUnitProvider>,
  );
  return { onReplaceBlock, onUpdateSegment };
};

afterEach(cleanup);

describe("pose axes passing through", () => {
  it("shows the pass-through value read-only and sets the axis back at that value", () => {
    const { onReplaceBlock } = renderPanel({ kind: "block", blockId: "p1" });
    const field = (name: string) => screen.getByLabelText(name).closest<HTMLElement>("[data-history-interaction='numeric']")!;
    expect(field("虚轴1").textContent).toContain("500.0");
    // 经过的轴不能直接改值，没有步进按钮
    expect(within(field("虚轴1")).queryByRole("button", { name: "减少" })).toBeNull();
    expect(within(field("虚轴2")).queryByRole("button", { name: "减少" })).not.toBeNull();
    const toggle = screen.getByRole("button", { name: "虚轴1 经过" });
    expect(toggle.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(toggle);
    expect(onReplaceBlock).toHaveBeenCalledWith(
      expect.objectContaining({ id: "p1", pose: { v1: 500, v2: 0, v3: 0 } }),
    );
  });

  it("unsets an axis but keeps at least one enabled axis set", () => {
    const { onReplaceBlock } = renderPanel({ kind: "block", blockId: "p0" });
    fireEvent.click(screen.getByRole("button", { name: "虚轴1 经过" }));
    expect(onReplaceBlock).toHaveBeenCalledWith(
      expect.objectContaining({ id: "p0", pose: { v2: 0, v3: 0 } }),
    );
    cleanup();

    renderPanel({ kind: "block", blockId: "p3" });
    expect((screen.getByRole("button", { name: "虚轴2 经过" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("disables signed adjustments for an axis passing through the selected pose", () => {
    const { onReplaceBlock } = renderPanel({ kind: "block", blockId: "p1" });
    fireEvent.click(screen.getByRole("tab", { name: "相对" }));
    const v1 = within(screen.getByRole("group", { name: "虚轴1 相对控制" }));
    const adjustment = v1.getByRole<HTMLButtonElement>("button", { name: "+1" });
    expect(adjustment.disabled).toBe(true);
    fireEvent.click(adjustment);
    expect(onReplaceBlock).not.toHaveBeenCalled();
  });

  it("edits the whole span of an axis that passes the band's end", () => {
    renderPanel({ kind: "multi-block", blockIds: ["p1", "p2"], focus: "segments" });
    fireEvent.click(screen.getByRole("button", { name: "看 V1 的曲线" }));
    expect(screen.getByText(/V1 在区间端点经过，曲线是 0\.0–4\.0 s 整段的/)).not.toBeNull();
    // 上面的时长是这一段自己的；V1 在起点经过，点一下才设值
    expect(screen.getByLabelText("时长").textContent).toContain("2.0");
    expect(screen.getByRole("button", { name: "V1 起点经过，点一下设定" })).not.toBeNull();
  });

  it("marks an axis no pose sets as not controlled and sets it at the live position", () => {
    const liftOnly: ActionSequenceConfig = {
      ...wave,
      blocks: [
        { id: "a", kind: "pose", objectId: 1, atMs: 0, pose: { v1: 0 } },
        { id: "b", kind: "pose", objectId: 1, atMs: 2000, pose: { v1: 500 } },
      ],
    };
    const { onReplaceBlock } = renderPanel({ kind: "block", blockId: "b" }, liftOnly);
    expect(screen.getByLabelText("虚轴2").textContent).toContain("--");
    expect(screen.getByText("虚轴2 在所有位姿上都不设定，这条序列不控制它，停在原位")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "虚轴2 经过" }));
    expect(onReplaceBlock).toHaveBeenCalledWith(
      expect.objectContaining({ id: "b", pose: { v1: 500, v2: 12 } }),
    );
  });
});
