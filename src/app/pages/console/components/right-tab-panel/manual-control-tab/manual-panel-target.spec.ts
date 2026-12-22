import { describe, expect, it, vi } from "vitest";
import { MOTION_DEFAULTS } from "@/app/project/configuration-rules";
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
      { id: 1, controlType: "singlePointMove", modelRunDirection: 1, motionParams: {
        h: { ...MOTION_DEFAULTS.move, speed: 9, accelTime: 1.5 },
      } },
      { id: 2, controlType: "dualTiltFourPointSwing", modelRunDirection: 2, motionParams: {
        h: { ...MOTION_DEFAULTS.move, speed: 16, accelTime: 4 },
        p: { ...MOTION_DEFAULTS.swingX, speed: 1.5, accelTime: 3, defaultMaxVelocity: 4, minAngle: -10, maxAngle: 10 },
        y: { ...MOTION_DEFAULTS.swingY, speed: 0.1, accelTime: 2, defaultMaxVelocity: 3 },
      } },
    ],
    motors: [
      { controlledObjectId: 1, params: { maxAxisVelocity: 12 } },
      { controlledObjectId: 2, params: { maxAxisVelocity: 18 } },
    ],
    customParams: () => ({ velocity: 20, accelDecelTime: 2.5 }),
    editingPose: false, entries: [], arm: vi.fn(), cancel: vi.fn(),
  };
}

describe("手动控制 P/R/Y 目标", () => {
  it("默认档保留每个参与模型的速度和时间，单个模型限速不影响同组其他模型", () => {
    const p = page();
    p.customParams = null;
    const { axes } = manualPanelTarget(p)!;
    expect(axes[0]?.deviceParams).toEqual({
      1: { maxSpeed: 9, accelSeconds: 1.5 },
      2: { maxSpeed: 16, accelSeconds: 4 },
    });
    expect(axes[1]?.deviceParams).toEqual({ 2: { maxSpeed: 1.5, accelSeconds: 3 } });
    expect(axes[2]?.deviceParams).toEqual({ 2: { maxSpeed: 0.1, accelSeconds: 2 } });
    p.motors[0].params.maxAxisVelocity = 8.99;
    p.objects[1].motionParams!.p!.defaultMaxVelocity = 1.27;
    const limited = manualPanelTarget(p)!.axes;
    expect(limited[0]?.deviceParams).toEqual({
      1: { maxSpeed: 8.9, accelSeconds: 1.5 },
      2: { maxSpeed: 16, accelSeconds: 4 },
    });
    expect(limited[1]?.deviceParams?.[2].maxSpeed).toBe(1.2);
    p.motors[0].params.maxAxisVelocity = 0.09;
    expect(manualPanelTarget(p)?.axes[0]?.maxSpeed).toBe(0);
  });

  it("默认档 P 影子按各自速度和方向积分，R/Y 保持同一角度增量", () => {
    const p = page();
    p.customParams = null;
    p.snapshots[0].descriptor.dimensions = [height, pitch, yaw];
    p.snapshots[0].positions = { h: 100, p: 0, y: 0 };
    p.objects[0].controlType = "dualTiltFourPointSwing";
    p.objects[0].motionParams!.p = { ...MOTION_DEFAULTS.swingX, speed: 3, accelTime: 2, defaultMaxVelocity: 2 };
    p.objects[0].motionParams!.y = { ...MOTION_DEFAULTS.swingY, speed: 1, accelTime: 1, defaultMaxVelocity: 2 };
    const { axes } = manualPanelTarget(p)!;
    expect(axes[1]?.deviceParams).toEqual({
      1: { maxSpeed: 2, accelSeconds: 2 },
      2: { maxSpeed: 1.5, accelSeconds: 3 },
    });
    expect(axes[2]?.deviceParams).toEqual({
      1: { maxSpeed: 1, accelSeconds: 1 },
      2: { maxSpeed: 0.1, accelSeconds: 2 },
    });
    axes[0]?.preview?.(0.1);
    expect(p.arm).toHaveBeenLastCalledWith([
      expect.objectContaining({ objectId: "1", target: { v1: 99.1, v2: 0, v3: 0 } }),
      expect.objectContaining({ objectId: "2", target: { v1: 101.6, v2: 2, v3: 3 } }),
    ], "rel");
    axes[1]?.preview?.(0.5);
    expect(p.arm).toHaveBeenLastCalledWith([
      expect.objectContaining({ objectId: "1", target: { v2: 0.5 } }),
      expect.objectContaining({ objectId: "2", target: { v2: 2.5 } }),
    ], "rel");
    axes[2]?.preview?.(-0.5);
    expect(p.arm).toHaveBeenLastCalledWith([
      expect.objectContaining({ objectId: "1", target: { v3: -0.5 } }),
      expect.objectContaining({ objectId: "2", target: { v3: 2.5 } }),
    ], "rel");
  });

  it("默认档有参与模型缺少参数或参数无效时整轴禁用，其他轴仍可点动", () => {
    const p = page();
    p.customParams = null;
    const motion = p.objects[0].motionParams!;
    for (const invalid of [{ speed: 0 }, { speed: Infinity }, { accelTime: 0 }, { accelTime: NaN }]) {
      motion.h = { ...MOTION_DEFAULTS.move, ...invalid };
      expect(manualPanelTarget(p)?.axes[0]?.maxSpeed).toBe(0);
    }
    delete motion.h;
    const axes = manualPanelTarget(p)!.axes;
    expect(axes.map(axis => axis?.maxSpeed)).toEqual([0, 1.5, 0.1]);
    expect(axes[0]?.deviceParams).toBeUndefined();
    expect(axes[0]?.preview).toBeUndefined();
  });

  it("自定义档按虚轴取支持的设备，共用最小速度上限和明确的点动参数", () => {
    const p = page();
    const { axes } = manualPanelTarget(p)!;
    expect(axes.every(axis => !axis?.deviceParams)).toBe(true);
    expect(axes[0]).toMatchObject({ label: "升降", ids: [1, 2], maxSpeed: 12, accelSeconds: 2.5, running: false });
    expect(axes[1]).toMatchObject({ label: "摆动 X", ids: [2], maxSpeed: 4 });
    expect(axes[2]).toMatchObject({ label: "摆动 Y", ids: [2], maxSpeed: 3 });
    p.customParams = () => ({ velocity: 1, accelDecelTime: 1.5 });
    expect(manualPanelTarget(p)?.axes[1]).toMatchObject({ maxSpeed: 1, accelSeconds: 1.5 });
    p.customParams = () => ({ velocity: 0, accelDecelTime: 1.5 });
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

  it("P 影子随各模型的运行方向从已有目标或实位累加，逐个限幅", () => {
    const p = page();
    p.customParams = () => ({ velocity: 10, accelDecelTime: 2.5 });
    p.entries = [{ objectId: "1", current: {}, target: { v1: 40 } }];
    const { axes } = manualPanelTarget(p)!;
    expect(axes[0]?.modelRunDirections).toEqual({ 1: 1, 2: 2 });
    expect(axes[1]?.modelRunDirections).toBeUndefined();
    expect(axes[2]?.modelRunDirections).toBeUndefined();
    axes[0]?.preview?.(0.1);
    expect(p.arm).toHaveBeenCalledWith([
      expect.objectContaining({ objectId: "1", target: { v1: 39 } }),
      expect.objectContaining({ objectId: "2", target: { v1: 101, v2: 2, v3: 3 } }),
    ], "rel");
    axes[1]?.preview?.(3);
    axes[1]?.preview?.(3);
    expect(p.arm).toHaveBeenLastCalledWith([expect.objectContaining({ objectId: "2", target: { v2: 8 } })], "rel");
    axes[1]?.preview?.(5);
    expect(p.arm).toHaveBeenLastCalledWith([expect.objectContaining({ objectId: "2", target: { v2: 10 } })], "rel");
    axes[1]?.preview?.(-40);
    expect(p.arm).toHaveBeenLastCalledWith([expect.objectContaining({ objectId: "2", target: { v2: -10 } })], "rel");
    axes[0]?.preview?.(0.1);
    expect(p.arm).toHaveBeenLastCalledWith([
      expect.objectContaining({ objectId: "1", target: { v1: 38 } }),
      expect.objectContaining({ objectId: "2", target: { v1: 102 } }),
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
