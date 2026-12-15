import { describe, expect, it, vi } from "vitest";
import type { MotionAxisParams } from "@/app/project/configuration-types";
import type { ControlledObjectSnapshot, DimensionDescriptor } from "../../monitor-grid/monitor-data";
import { manualPanelTarget } from "./manual-panel-target";
import { unionDimensions } from "./shared-dimensions";

const height = { key: "height", label: "升降", unit: "mm" };
const pitch = { key: "pitch", label: "摆动 X", unit: "°" };
const yaw = { key: "yaw", label: "摆动 Y", unit: "°" };
const angle = { key: "angle", label: "旋转", unit: "°" };
const snapshot = (id: number, dimensions: DimensionDescriptor[]) => ({
  descriptor: { id, name: `物体${id}`, status: "ready", dimensions },
  positions: { h: 100, p: 2, y: 3 }, live: true, modelStatus: 16,
}) as ControlledObjectSnapshot;

function page(): Parameters<typeof manualPanelTarget>[0] {
  const snapshots = [snapshot(1, [height]), snapshot(2, [height, pitch, yaw])];
  return {
    projectId: "show", selectedIds: [1, 2], snapshots,
    dimensions: unionDimensions(snapshots.map(s => s.descriptor.dimensions)),
    objects: [
      { id: 1, controlType: "singlePointMove" },
      { id: 2, controlType: "dualTiltFourPointSwing", motionParams: {
        p: { defaultMaxVelocity: 4, minAngle: -10, maxAngle: 10 } as MotionAxisParams,
      } },
    ],
    motors: [
      { controlledObjectId: 1, params: { maxAxisVelocity: 12 } },
      { controlledObjectId: 2, params: { maxAxisVelocity: 18 } },
    ],
    params: () => ({ velocity: 20, accelDecelTime: 2.5 }),
    editingPose: false, entries: [], arm: vi.fn(), cancel: vi.fn(),
  };
}

describe("手动控制 P/R/Y 目标", () => {
  it("按虚轴取支持的设备、最小速度上限和明确的点动参数", () => {
    const p = page();
    const { axes } = manualPanelTarget(p)!;
    expect(axes[0]).toMatchObject({ label: "升降", ids: [1, 2], maxSpeed: 12, accelSeconds: 2.5, running: false });
    expect(axes[1]).toMatchObject({ label: "摆动 X", ids: [2], maxSpeed: 4 });
    expect(axes[2]).toMatchObject({ label: "摆动 Y", ids: [2], maxSpeed: 3 });
    p.params = () => ({ velocity: 1, accelDecelTime: 1.5 });
    expect(manualPanelTarget(p)?.axes[1]).toMatchObject({ maxSpeed: 1, accelSeconds: 1.5 });
    p.params = () => ({ velocity: 0, accelDecelTime: 1.5 });
    expect(manualPanelTarget(p)?.axes[1]?.maxSpeed).toBe(0);
  });

  it("遥测、影子改变不重绑，变更工程和选择重绑；运动只认真实遥测", () => {
    const p = page();
    const initial = manualPanelTarget(p)!;
    p.snapshots[0].modelStatus = 17;
    p.snapshots[0].positions = { h: 150 };
    p.entries = [{ objectId: "2", current: {}, target: { v2: 3 } }];
    const changed = manualPanelTarget(p)!;
    expect(changed.key).toBe(initial.key);
    expect(changed.axes.map(a => a?.running)).toEqual([true, false, false]);
    expect(manualPanelTarget({ ...p, projectId: "other" })?.key).not.toBe(initial.key);
    expect(manualPanelTarget({ ...p, selectedIds: [2], snapshots: p.snapshots.slice(1),
      objects: p.objects.slice(1) })?.key).not.toBe(initial.key);
  });

  it("影子从已有目标或实位累加，同一批增量不丢失，按每个对象行程限幅", () => {
    const p = page();
    p.entries = [{ objectId: "1", current: {}, target: { v1: 40 } }];
    const { axes } = manualPanelTarget(p)!;
    axes[0]?.preview?.(2);
    expect(p.arm).toHaveBeenCalledWith([
      expect.objectContaining({ objectId: "1", target: { v1: 42 } }),
      expect.objectContaining({ objectId: "2", target: { v1: 102, v2: 2, v3: 3 } }),
    ], "rel");
    axes[1]?.preview?.(3);
    axes[1]?.preview?.(3);
    expect(p.arm).toHaveBeenLastCalledWith([expect.objectContaining({ objectId: "2", target: { v2: 8 } })], "rel");
    axes[1]?.preview?.(5);
    expect(p.arm).toHaveBeenLastCalledWith([expect.objectContaining({ objectId: "2", target: { v2: 10 } })], "rel");
    axes[1]?.preview?.(-40);
    expect(p.arm).toHaveBeenLastCalledWith([expect.objectContaining({ objectId: "2", target: { v2: -10 } })], "rel");
    axes[0]?.preview?.(1);
    expect(p.arm).toHaveBeenLastCalledWith([
      expect.objectContaining({ objectId: "1", target: { v1: 43 } }),
      expect.objectContaining({ objectId: "2", target: { v1: 103 } }),
    ], "rel");
    expect(p.cancel).not.toHaveBeenCalled();
  });

  it("只有点动成功时释放参与设备尚未下发的手动影子", () => {
    const p = page();
    const manual = { objectId: "2", target: { v1: 2 }, current: {}, source: { kind: "manual" as const } };
    p.entries = [{ ...manual, objectId: "1" }, manual];
    const axis = manualPanelTarget(p)?.axes[1];
    expect(p.cancel).not.toHaveBeenCalled();
    axis?.onJogStart?.();
    expect(p.cancel).toHaveBeenCalledWith(["2"]);
    p.entries = [{ ...manual, dispatched: true }, { ...manual, objectId: "1", source: { kind: "pose" } }];
    manualPanelTarget(p)?.axes[0]?.onJogStart?.();
    expect(p.cancel).toHaveBeenCalledOnce();
  });

  it("编排位姿不允许改写，缺位置时不产生不完整的组合目标", () => {
    const p = page();
    const editing = manualPanelTarget({ ...p, editingPose: true })!;
    expect(editing.axes[0]?.preview).toBeUndefined();
    expect(editing.axes[0]?.detail).toContain("位姿");
    p.snapshots[1].positions = { h: 100, p: 4 };
    expect(manualPanelTarget(p)?.axes[0]?.preview).toBeUndefined();
    expect(p.arm).not.toHaveBeenCalled();
  });

  it("混合单位禁用对应轴，未耦合和不可打断状态禁止点动，缺设备或离线整组撤销", () => {
    const p = page();
    p.snapshots[0].descriptor.dimensions = [angle];
    p.dimensions = unionDimensions(p.snapshots.map(item => item.descriptor.dimensions));
    expect(manualPanelTarget(p)?.axes[0]).toBeNull();
    for (const status of [null, 2, 3, 18, 19, 50, 161, 255]) {
      p.snapshots[1].modelStatus = status;
      expect(manualPanelTarget(p)?.axes[1]?.maxSpeed).toBe(0);
    }
    expect(manualPanelTarget({ ...p, objects: [] })).toBeNull();
    p.snapshots[0].live = false;
    expect(manualPanelTarget(p)).toBeNull();
  });
});
