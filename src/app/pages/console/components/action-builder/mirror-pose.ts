import type { ControlType } from "@/app/project/configuration-types";
import type { KeyframePose } from "@/app/project/action-sequence/types";
import { roundProjectCoordinate } from "@/app/project/project-quantity";
import type { StageAxis } from "./stage-points";

/** 照镜子要知道的安装情况 */
export type MirrorMount = {
  controlType: ControlType;
  /** 安装朝向，绕竖直轴，度 */
  yawDeg: number;
  /** 多点摆的初始倾斜方向，度 */
  tiltInitDeg: number;
  /** 虚轴 3 的行程：倾斜方向差整圈是同一个方向，取落在行程里的 */
  tiltRange?: { min: number; max: number };
};

const RAD = Math.PI / 180;

/** 差整圈是同一个方向：取行程里的，有好几个时取离 near 最近的 */
const sameDirection = (deg: number, near: number, range: MirrorMount["tiltRange"]): number => {
  const turns = Math.round((near - deg) / 360);
  const candidates = [turns, turns - 1, turns + 1].map((turn) => deg + turn * 360);
  return (
    candidates.find((value) => !range || (value >= range.min - 0.05 && value <= range.max + 0.05)) ?? candidates[0]!
  );
};

/**
 * 照镜子以后对面那台的倾角。axis 为 u 是左右照，w 是前后照。
 * 多点倾斜：摆动 X、Y 当成平面上的一个方向，左右照时左右那一半反号；
 * 多点摆：倾斜多少不变，倾斜方向照过去。两台各自装成什么朝向都算在里面。
 * 升降、旋转照搬。
 */
export const mirroredTilt = (
  pose: KeyframePose,
  from: MirrorMount,
  to: MirrorMount,
  axis: StageAxis,
): KeyframePose => {
  if (from.controlType !== to.controlType) return pose;
  if (from.controlType === "dualTiltFourPointSwing") {
    const { v2, v3 } = pose;
    if (v2 === undefined && v3 === undefined) return pose;
    // 局部的摆动 X 沿 +x，摆动 Y 沿 −z；转到舞台上照镜子，再转回对面那台的局部
    const [x, z] = [v2 ?? 0, -(v3 ?? 0)];
    const [cos, sin] = [Math.cos(from.yawDeg * RAD), Math.sin(from.yawDeg * RAD)];
    const stageX = (x * cos + z * sin) * (axis === "u" ? -1 : 1);
    const stageZ = (z * cos - x * sin) * (axis === "w" ? -1 : 1);
    const [backCos, backSin] = [Math.cos(to.yawDeg * RAD), Math.sin(to.yawDeg * RAD)];
    const tiltX = roundProjectCoordinate(stageX * backCos - stageZ * backSin);
    const tiltY = roundProjectCoordinate(-(stageZ * backCos + stageX * backSin));
    return {
      ...pose,
      ...(v2 !== undefined || tiltX !== 0 ? { v2: tiltX } : {}),
      ...(v3 !== undefined || tiltY !== 0 ? { v3: tiltY } : {}),
    };
  }
  if (from.controlType === "multiPointSwing" && pose.v3 !== undefined && pose.v2) {
    const deg =
      from.yawDeg + to.yawDeg - (pose.v3 + from.tiltInitDeg) - to.tiltInitDeg - (axis === "w" ? 180 : 0);
    return { ...pose, v3: roundProjectCoordinate(sameDirection(deg, pose.v3, to.tiltRange)) };
  }
  return pose;
};
