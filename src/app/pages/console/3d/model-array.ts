import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { poseRelativeToParent } from "@/app/project/object-mount";
import {
  DEFAULT_OBJECT_ROTATION_DEG,
  controlTypeAllowsFullModelRotation,
  degToRad,
  objectRotationRadToDeg,
} from "@/app/project/object-rotation";
import type { ControlledObject } from "../components/right-sidebar/config-wizard/config-wizard-types";
import { createObjectCloner } from "../hooks/clone-objects";
import type { Vec3Mm } from "./object-clipboard";

export type ModelArrayOptions = {
  translation: Vec3Mm;
  rotation: Vec3Mm;
  pivot: Vec3Mm;
  copies: number;
};

const vector = ({ x, y, z }: Vec3Mm) => new Vector3(x, y, z);
const quaternion = ({ x, y, z }: Vec3Mm) =>
  Quaternion.RotationYawPitchRoll(degToRad(y % 360), degToRad(x % 360), degToRad(z % 360));

export function modelArrayInputError(options: ModelArrayOptions, sourceCount: number, availableIds: number): string | null {
  if (sourceCount < 1) return "请选择要阵列生成的模型";
  const max = Math.floor(availableIds / sourceCount);
  if (max < 1) return "工程剩余编号不足，无法生成一组副本";
  if (!Number.isInteger(options.copies) || options.copies < 1 || options.copies > max) {
    return `副本组数须为 1–${max} 的整数`;
  }
  if (![options.translation, options.rotation, options.pivot].every(
    ({ x, y, z }) => [x, y, z].every(Number.isFinite),
  )) return "请填写有效的 XYZ 数值";
  return null;
}

/**
 * 对选中组依次应用旋转，并加上第 n 份的世界坐标位移。
 * 同组子物体保留安装姿态，继续挂在该组复制的父物体上。
 */
export function createModelArray(
  snapshots: readonly ControlledObject[],
  existingObjects: readonly ControlledObject[],
  options: ModelArrayOptions,
  createId: () => number,
): ControlledObject[] {
  const { translation, rotation, pivot, copies } = options;
  const hasRotation = Object.values(rotation).some((angle) => angle % 360 !== 0);
  const step = quaternion(rotation);
  const center = vector(pivot);
  const movement = vector(translation);
  const copiedIds = new Set(snapshots.map(({ id }) => id));
  const cloneGroup = createObjectCloner(existingObjects, createId);
  const created: ControlledObject[] = [];
  let turn = Quaternion.Identity();
  for (let index = 1; index <= copies; index++) {
    if (hasRotation) turn = step.multiply(turn).normalize();
    const shift = movement.scale(index);
    const group = snapshots.map((snapshot) => {
      if (snapshot.parentId != null && copiedIds.has(snapshot.parentId)) return snapshot;
      const position = vector(snapshot.position);
      if (hasRotation) {
        position.subtractInPlace(center);
        position.rotateByQuaternionToRef(turn, position);
        position.addInPlace(center);
      }
      position.addInPlace(shift);
      const next = {
        ...snapshot,
        position: { x: position.x, y: position.y, z: position.z },
        rotation: hasRotation
          ? objectRotationRadToDeg(turn.multiply(quaternion(snapshot.rotation ?? DEFAULT_OBJECT_ROTATION_DEG)).toEulerAngles())
          : snapshot.rotation,
      };
      if (![position.x, position.y, position.z].every((value) => Number.isFinite(Math.fround(value)))) {
        throw new Error("生成后的坐标超出有效范围");
      }
      if (hasRotation && !controlTypeAllowsFullModelRotation(snapshot.controlType)) {
        const local = poseRelativeToParent(existingObjects, snapshot.parentId ?? null, next).rotation;
        if (local.x !== 0 || local.z !== 0) {
          throw new Error(`${snapshot.name} 的控制类型只允许修改局部 Y 轴朝向，请调整旋转步长`);
        }
      }
      return next;
    });
    created.push(...cloneGroup(group));
  }
  return created;
}
