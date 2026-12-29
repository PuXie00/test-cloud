import { describe, expect, it } from "vitest";
import type { ControlType } from "@/app/project/configuration-types";
import type { KeyframePose } from "@/app/project/action-sequence/types";
import { applyMat3, axisAngleMat3 } from "@/app/viz3d/telemetry/mat3";
import { resolveVirtualAxisTransform } from "@/app/viz3d/telemetry/virtual-axis-mapper";
import type { SceneObjectConfig, Vec3 } from "@/app/viz3d/types";
import { mirroredTilt, type MirrorMount } from "./mirror-pose";

/** 3D 里这个位姿的朝上方向：倾斜成什么样，看它就知道 */
const upOf = (pose: KeyframePose, mount: MirrorMount): Vec3 => {
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  const config = {
    position: { x: 0, y: 0, z: 0 },
    dimensions: { w: 2, h: 0.2, d: 2 },
    hoistAxes: corners.map(([x, z], i) => ({ id: i, mount: { x, y: 0, z } })),
    kinematics: {
      controlType: mount.controlType, runDirection: 1, betaInit: mount.tiltInitDeg, pulleyDistance: 1000, maxHeight: 6000,
    },
  } as unknown as SceneObjectConfig;
  const { rotationQuaternion } = resolveVirtualAxisTransform(config, { v1: 2000, v2: pose.v2 ?? 0, v3: pose.v3 ?? 0 });
  const { x, y, z, w } = rotationQuaternion!;
  const local = { x: 2 * (x * y - w * z), y: 1 - 2 * (x * x + z * z), z: 2 * (y * z + w * x) };
  return applyMat3(axisAngleMat3({ x: 0, y: 1, z: 0 }, (mount.yawDeg * Math.PI) / 180), local);
};

const mount = (controlType: ControlType, yawDeg = 0, tiltInitDeg = 0): MirrorMount => ({ controlType, yawDeg, tiltInitDeg });

const expectMirrored = (pose: KeyframePose, from: MirrorMount, to: MirrorMount) => {
  const source = upOf(pose, from);
  for (const [axis, wanted] of [["u", { ...source, x: -source.x }], ["w", { ...source, z: -source.z }]] as const) {
    const got = upOf(mirroredTilt(pose, from, to, axis), to);
    expect([got.x, got.y, got.z].map((value) => Math.round(value * 1000) / 1000 + 0)).toEqual(
      [wanted.x, wanted.y, wanted.z].map((value) => Math.round(value * 1000) / 1000 + 0),
    );
  }
};

describe("照镜子以后的倾角", () => {
  it("多点倾斜：和 3D 里照镜子的朝向一致，装成别的朝向也对", () => {
    const type = "dualTiltFourPointSwing";
    for (const pose of [{ v1: 1000, v2: 12, v3: 0 }, { v1: 1000, v2: 0, v3: -8 }]) {
      expectMirrored(pose, mount(type), mount(type));
      expectMirrored(pose, mount(type, 90), mount(type, 270));
      expectMirrored(pose, mount(type, 30), mount(type, -30));
      expectMirrored(pose, mount(type, 0), mount(type, 180));
    }
  });

  it("多点摆：倾斜多少不变，方向照过去，初始倾斜方向不同也对", () => {
    const type = "multiPointSwing";
    for (const pose of [{ v1: 1000, v2: 10, v3: 40 }, { v1: 1000, v2: 6, v3: 200 }]) {
      expectMirrored(pose, mount(type), mount(type));
      expectMirrored(pose, mount(type, 0, 30), mount(type, 0, 75));
      expectMirrored(pose, mount(type, 45, 10), mount(type, -45, 20));
    }
  });

  it("倾斜方向落在行程里；没有倾斜时方向不动；升降、旋转照搬", () => {
    const swing = (tiltRange: MirrorMount["tiltRange"]) => ({ ...mount("multiPointSwing"), tiltRange });
    expect(mirroredTilt({ v1: 1, v2: 5, v3: 40 }, swing(undefined), swing({ min: 0, max: 360 }), "u").v3).toBe(320);
    expect(mirroredTilt({ v1: 1, v2: 5, v3: 40 }, swing(undefined), swing({ min: -180, max: 180 }), "u").v3).toBe(-40);
    expect(mirroredTilt({ v1: 1, v2: 0, v3: 40 }, mount("multiPointSwing"), mount("multiPointSwing"), "u")).toEqual({ v1: 1, v2: 0, v3: 40 });
    expect(mirroredTilt({ v1: 90 }, mount("singlePointRotation"), mount("singlePointRotation"), "u")).toEqual({ v1: 90 });
  });
});
