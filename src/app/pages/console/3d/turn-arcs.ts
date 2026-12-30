import type { ResolvedActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import type { VirtualAxisValues } from "@/app/project/project-document-types";
import { clockwiseSign, isRotaryAxis, ROTARY_AXES, rotaryTravel, type RotaryAxisId } from "@/app/project/rotary-travel";
import type { TurnArc } from "@/app/viz3d/pose-handles/PoseHandleController";
import { turnAmountText } from "../components/rotary-turn-control";
import { turnOriginOf } from "../components/action-builder/rotary-edit";
import type { ControlledObject } from "../components/right-sidebar/config-wizard/config-wizard-types";
import { pendingGoEntries, type GoReadyEntry } from "../hooks/go-ready";
import type { ManualGoDraftTarget } from "./manual-go-draft";

/** 台数多了只画弧线，不写度数，免得叠在一起 */
const MAX_LABELS = 12;
/** 差这么点当作不动，不画 */
const STILL_DEGREES = 0.05;

type TurningObject = Pick<ControlledObject, "id" | "controlType" | "modelRunDirection">;

const rotaryAxisOf = ({ controlType }: TurningObject): RotaryAxisId | undefined =>
  ROTARY_AXES.find((axis) => isRotaryAxis(controlType, axis));

type PlannedTurn = { object: TurningObject; axis: RotaryAxisId; values: VirtualAxisValues; travel: number };

const toArcs = (turns: readonly PlannedTurn[]): TurnArc[] => {
  const moving = turns.filter(({ travel }) => Math.abs(travel) >= STILL_DEGREES);
  return moving.map(({ object, axis, values, travel }) => {
    const clockwise = travel * clockwiseSign(object.controlType, object.modelRunDirection);
    return {
      objectId: String(object.id),
      kind: axis === "v1" ? "yaw" : "heading",
      values,
      travel,
      ...(moving.length <= MAX_LABELS
        ? { label: `${clockwise > 0 ? "↻" : "↺"} ${turnAmountText(clockwise)}` }
        : {}),
    };
  });
};

/** 手动 GO：从实际位置转到目标；3D 里正拖着的按拖到的算。已经发出去的不画 */
export const goTurnArcs = (
  entries: readonly GoReadyEntry[],
  draft: ReadonlyMap<string, ManualGoDraftTarget>,
  objects: readonly TurningObject[],
  currentOf: (objectId: number) => VirtualAxisValues,
): TurnArc[] => {
  const targets = new Map<string, ManualGoDraftTarget>(pendingGoEntries(entries).map((entry) => [entry.objectId, entry]));
  for (const [objectId, target] of draft) targets.set(objectId, target);
  return toArcs(objects.flatMap((object): PlannedTurn[] => {
    const axis = rotaryAxisOf(object);
    const entry = targets.get(String(object.id));
    if (!axis || !entry) return [];
    const values = currentOf(object.id);
    const [from, target] = [values[axis], entry.target[axis]];
    if (from === undefined || target === undefined) return [];
    return [{ object, axis, values, travel: rotaryTravel(from, target, entry.approach) }];
  }));
};

/** 动作页：选中的位姿从上一个位姿怎么转过来。3D 里正试着改的（trialOf，连续的角度）按改到的算 */
export const poseTurnArcs = (
  sequence: ActionSequenceConfig,
  resolved: ResolvedActionSequence,
  blockIds: readonly string[],
  objects: readonly TurningObject[],
  trialOf: (objectId: number, axis: RotaryAxisId) => number | undefined,
): TurnArc[] =>
  toArcs(sequence.blocks.flatMap((block): PlannedTurn[] => {
    if (block.kind !== "pose" || !blockIds.includes(block.id)) return [];
    const object = objects.find((item) => item.id === block.objectId);
    const origin = turnOriginOf(resolved, block);
    if (!object || !origin) return [];
    const authored = block.pose[origin.axis]!;
    const trial = trialOf(block.objectId, origin.axis) ?? authored;
    const point = resolved.poses.find((item) => item.sourceBlockId === block.id);
    return [{
      object,
      axis: origin.axis,
      values: { ...point?.pose, [origin.axis]: origin.from },
      travel: origin.travel + trial - authored,
    }];
  }));
