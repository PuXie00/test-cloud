import { useMemo } from "react";
import type { ControlledObject, Motor } from "../../right-sidebar/config-wizard/config-wizard-types";
import { findMotorForAxis } from "../../../hooks/binding-utils";
import { formatMotorDisplayName } from "../../../hooks/motor-mid";
import { isValidSetupEntityId } from "../../../hooks/setup-entity-id";
import { useProjectStore } from "../../../hooks/use-project-store";
import { useSelection } from "../../../hooks/use-selection";

/** 模型、吊点顺序优先，直接选中的独立电机随后按工程顺序排列。 */
export function resolveDetailMotors(
  objects: readonly ControlledObject[],
  motors: readonly Motor[],
  objectIds: readonly number[],
  motorIds: readonly number[],
): Motor[] {
  if (!objectIds.length && !motorIds.length) return [];
  const selectedObjects = new Set(objectIds);
  const selectedMotors = new Set(motorIds);
  const ordered = new Map<number, Motor>();
  for (const object of objects) {
    const includeObject = selectedObjects.has(object.id);
    if (!includeObject && selectedMotors.size === 0) continue;
    for (const axis of object.axes) {
      const motor = findMotorForAxis(object.id, axis.key, motors);
      if (motor && isValidSetupEntityId(motor.id) && (includeObject || selectedMotors.has(motor.id))) {
        ordered.set(motor.id, motor);
      }
    }
  }
  for (const motor of motors) {
    if (selectedMotors.has(motor.id) && isValidSetupEntityId(motor.id)) ordered.set(motor.id, motor);
  }
  return Array.from(ordered.values());
}

export function useDetailAxes() {
  const { objects, motors } = useProjectStore();
  const { multiSelectedIds, multiSelectedMotorIds } = useSelection();
  return useMemo(
    () => resolveDetailMotors(objects, motors, multiSelectedIds, multiSelectedMotorIds).map(motor => ({
      id: motor.id,
      name: formatMotorDisplayName(motors, motor),
      productModel: motor.productModel,
    })),
    [objects, motors, multiSelectedIds, multiSelectedMotorIds],
  );
}
