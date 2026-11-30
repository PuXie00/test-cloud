import { poseRelativeToParent } from "@/app/project/object-mount";
import type { ControlledObject } from "../components/right-sidebar/config-wizard/config-wizard-types";
import { createCopyNameAllocator, type Vec3Mm } from "../3d/object-clipboard";
import { withMountPose } from "./mount-objects";

/**
 * 剪贴板里，父物体也被复制的子物体保持局部坐标、改挂到新父物体；
 * 其余物体（复制根）的 position / rotation 是世界值，原父物体仍在时换算回局部继续挂在它上面。
 */
export function createObjectCloner(
  existingObjects: readonly ControlledObject[],
  createId: () => number,
) {
  const allocateName = createCopyNameAllocator(existingObjects.map(({ name }) => name));
  const existingIds = new Set(existingObjects.map(({ id }) => id));
  return (snapshots: readonly ControlledObject[], positions: readonly Vec3Mm[] = []): ControlledObject[] => {
    const newIdByOld = new Map(snapshots.map(({ id }) => [id, createId()]));
    return snapshots.map((snap, index) => {
      const copy = structuredClone(snap) as ControlledObject;
      copy.id = newIdByOld.get(snap.id)!;
      copy.name = allocateName(snap.name);
      copy.position = { ...(positions[index] ?? snap.position) };
      const copiedParentId = snap.parentId != null ? newIdByOld.get(snap.parentId) : undefined;
      if (copiedParentId !== undefined) return { ...copy, parentId: copiedParentId };
      const parentId =
        snap.parentId != null && existingIds.has(snap.parentId)
          ? snap.parentId
          : null;
      return withMountPose(
        copy,
        parentId,
        poseRelativeToParent(existingObjects, parentId, {
          position: copy.position,
          rotation: copy.rotation,
        }),
      );
    });
  };
}

export const cloneObjectsAt = (
  snapshots: readonly ControlledObject[],
  positions: readonly Vec3Mm[],
  existingObjects: readonly ControlledObject[],
  createId: () => number,
): ControlledObject[] => createObjectCloner(existingObjects, createId)(snapshots, positions);
