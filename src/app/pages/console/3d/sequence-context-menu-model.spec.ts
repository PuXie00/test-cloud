import { describe, expect, it } from "vitest";
import { focusMotionLabel, sequenceMenuTitle } from "./sequence-context-menu-model";

describe("menu labels", () => {
  it("names what the menu works on", () => {
    expect(sequenceMenuTitle({ contextName: "吊杆 3", selectedCount: 1 })).toBe("吊杆 3");
    expect(sequenceMenuTitle({ contextName: "吊杆 3", selectedCount: 4 })).toBe("吊杆 3 等 4 台");
    expect(sequenceMenuTitle({ contextName: null, selectedCount: 2 })).toBe("选中的 2 台");
    expect(sequenceMenuTitle({ contextName: null, selectedCount: 0 })).toBe("没有选中物体");
  });

  it("says whose motion gets framed", () => {
    expect(focusMotionLabel(0)).toBe("看全整条动作");
    expect(focusMotionLabel(1)).toBe("看全这台的动作");
    expect(focusMotionLabel(3)).toBe("看全这 3 台的动作");
  });
});
