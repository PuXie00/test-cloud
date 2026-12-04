export const MOTOR_HOIST_DRAG_TYPE = "application/x-console-motor-id";

type MotorHoistDragPayload = {
  motorIds: string[];
};

export const isMotorHoistDrag = (dataTransfer: DataTransfer): boolean =>
  dataTransfer.types.includes(MOTOR_HOIST_DRAG_TYPE);

export const writeMotorHoistDrag = (
  dataTransfer: DataTransfer,
  motorIds: readonly string[],
): void => {
  const ids = motorIds.map((id) => id.trim()).filter(Boolean);
  const payload: MotorHoistDragPayload = { motorIds: ids };
  dataTransfer.setData(MOTOR_HOIST_DRAG_TYPE, JSON.stringify(payload));
  dataTransfer.effectAllowed = "link";
};

export const readMotorHoistDrag = (dataTransfer: DataTransfer): string[] | null => {
  const raw = dataTransfer.getData(MOTOR_HOIST_DRAG_TYPE).trim();
  if (!raw) return null;

  if (raw.startsWith("{")) {
    try {
      const parsed = JSON.parse(raw) as Partial<MotorHoistDragPayload>;
      const ids = Array.isArray(parsed.motorIds)
        ? parsed.motorIds.map((id) => String(id).trim()).filter(Boolean)
        : [];
      return ids.length > 0 ? ids : null;
    } catch {
      return null;
    }
  }

  return [raw];
};

type MotorHoistDropTarget = (offsetX: number, offsetY: number, motorIds: readonly number[]) => void;

const dropTargets = new WeakMap<Element, MotorHoistDropTarget>();

export const registerMotorHoistDropTarget = (canvas: HTMLCanvasElement, onDrop: MotorHoistDropTarget) => {
  dropTargets.set(canvas, onDrop);
  return () => { dropTargets.delete(canvas); };
};

/** Resolve the actual release point in the display where the tree drag started. */
export const dropMotorsAtPoint = (doc: Document, clientX: number, clientY: number, motorIds: readonly number[]) => {
  const target = doc.elementFromPoint(clientX, clientY);
  if (!target) return;
  const drop = dropTargets.get(target);
  if (!drop) return;
  const rect = target.getBoundingClientRect();
  drop(clientX - rect.left, clientY - rect.top, motorIds);
};
