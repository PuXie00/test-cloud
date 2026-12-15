import { areSemanticallyEqual } from "./project-configuration-history";
import type { ProjectSetup } from "./project-document-types";

export const COUPLED_SETUP_REASON = "只读：物体已耦合，请先解耦再修改物体或所属电机";

export const isCoupledMotor = (
  motor: { controlledObjectId?: number | null },
  ids: ReadonlySet<number>,
): boolean => motor.controlledObjectId != null && ids.has(motor.controlledObjectId);

/** 只比较受保护的实体。两侧分别选取绑定电机，解绑、转绑和新增绑定都能被发现。 */
const changedById = <T extends { id: number }>(
  before: readonly T[],
  after: readonly T[],
  protectedItem: (item: T) => boolean,
): boolean => {
  if (before === after) return false;
  const previous = new Map<number, T>();
  for (const item of before) {
    if (protectedItem(item)) previous.set(item.id, item);
  }
  for (const item of after) {
    if (!protectedItem(item)) continue;
    if (!areSemanticallyEqual(previous.get(item.id), item)) return true;
    previous.delete(item.id);
  }
  return previous.size > 0;
};

export const changesCoupledSetup = (
  before: ProjectSetup,
  after: ProjectSetup,
  ids: ReadonlySet<number>,
): boolean => {
  if (!ids.size || before === after) return false;
  if (changedById(before.controlledObjects, after.controlledObjects, (object) => ids.has(object.id))) return true;
  if (changedById(before.motors, after.motors, (motor) => isCoupledMotor(motor, ids))) return true;
  if (before.alignment !== after.alignment) {
    for (const id of ids) {
      if (!areSemanticallyEqual(before.alignment[id], after.alignment[id])) return true;
    }
  }
  return false;
};
