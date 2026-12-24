import { describe, expect, it, vi } from "vitest";
import { MotorSelectionManager } from "../state/MotorSelectionManager";
import { SelectionManager } from "../state/SelectionManager";
import type { PickTarget } from "../types";
import { Viz3DEngine } from "./Viz3DEngine";

const setupPicking = () => {
  const engine = new Viz3DEngine();
  const pick = vi.fn<() => PickTarget | null>();
  Object.assign(engine, {
    viewportManager: { getPickTarget: () => ({ camera: {} }) },
    pickController: { pick },
    objectRegistry: { list: () => [] },
    selectionManager: new SelectionManager((ids) => engine.events.emit("selectionChange", ids)),
    motorSelectionManager: new MotorSelectionManager((ids) => engine.events.emit("motorSelectionChange", ids)),
  });
  return { engine, pick };
};

describe("画布上的电机牌子", () => {
  const area = { rect: { left: 100, top: 50, width: 60, height: 20 }, target: { kind: "motor" as const, id: "m2" } };

  it("单击牌子选它代表的电机，不看牌子底下是什么；Ctrl 加选，点在牌子外面照常拾取", () => {
    const { engine, pick } = setupPicking();
    engine.setPickMode("motor");
    engine.setPickAreas([area]);
    pick.mockReturnValue({ kind: "hoist-axis", objectId: "a", axisKey: "h", motorId: "m1" });

    engine.pickAt(120, 60);
    expect(engine.getMotorSelectionIds()).toEqual(["m2"]);
    expect(pick).not.toHaveBeenCalled();
    engine.pickAt(99, 60, "toggle");
    expect(engine.getMotorSelectionIds()).toEqual(["m2", "m1"]);
    engine.pickAt(120, 60, "toggle");
    expect(engine.getMotorSelectionIds()).toEqual(["m1"]);

    engine.setPickAreas([]);
    engine.pickAt(120, 60);
    expect(engine.getMotorSelectionIds()).toEqual(["m1"]);
  });

  it("三屏里选物体时，点牌子看的是电机", () => {
    const { engine, pick } = setupPicking();
    engine.setPickAreas([area]);
    engine.setSelection(["a"]);
    pick.mockReturnValue({ kind: "object", id: "a" });
    engine.pickAt(120, 60);
    expect(engine.getSelection()).toEqual([]);
    expect(engine.getMotorSelectionIds()).toEqual(["m2"]);
  });
});

describe("3D 单个取消选中", () => {
  it("只移除被点击的物体，点未选中的物体或空白不会更改选中项", () => {
    const { engine, pick } = setupPicking();
    engine.setSelection(["a", "b", "c"]);
    const changed = vi.fn();
    engine.events.on("selectionChange", changed);

    pick.mockReturnValueOnce({ kind: "object", id: "other" }).mockReturnValueOnce(null);
    engine.pickAt(10, 10, "deselect");
    engine.pickAt(10, 10, "deselect");
    expect(engine.getSelection()).toEqual(["a", "b", "c"]);
    expect(changed).not.toHaveBeenCalled();

    pick.mockReturnValueOnce({ kind: "hoist-axis", objectId: "b", axisKey: "h", motorId: "m1" });
    engine.pickAt(10, 10, "deselect");
    expect(engine.getSelection()).toEqual(["a", "c"]);
    expect(changed).toHaveBeenCalledOnce();
  });

  it("搭建调试中只移除被点击的吊点电机，保留同组的其余选中电机", () => {
    const { engine, pick } = setupPicking();
    engine.setPickMode("motor");
    engine.setMotorSelectionIds(["m1", "m2", "m3"]);
    pick.mockReturnValueOnce({ kind: "motor", id: "other" }).mockReturnValueOnce(null);
    engine.pickAt(10, 10, "deselect");
    engine.pickAt(10, 10, "deselect");
    expect(engine.getMotorSelectionIds()).toEqual(["m1", "m2", "m3"]);

    pick.mockReturnValueOnce({ kind: "hoist-axis", objectId: "a", axisKey: "h", motorId: "m2" });
    engine.pickAt(10, 10, "deselect");
    expect(engine.getMotorSelectionIds()).toEqual(["m1", "m3"]);
  });

  it("物体模式下点击另一类目标时保留现有选中项", () => {
    const { engine, pick } = setupPicking();
    engine.setSelection(["a"]);
    pick.mockReturnValueOnce({ kind: "motor", id: "m1" });
    engine.pickAt(10, 10, "deselect");
    expect(engine.getSelection()).toEqual(["a"]);
    expect(engine.getMotorSelectionIds()).toEqual([]);

    engine.setMotorSelectionIds(["m1", "m2"]);
    pick.mockReturnValueOnce({ kind: "object", id: "a" });
    engine.pickAt(10, 10, "deselect");
    expect(engine.getMotorSelectionIds()).toEqual(["m1", "m2"]);
    expect(engine.getSelection()).toEqual([]);
  });
});
