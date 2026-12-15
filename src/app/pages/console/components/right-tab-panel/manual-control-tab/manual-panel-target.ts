import type { PanelMotionAxis, PanelMotionTarget } from "@/app/panel/panel-motion";
import { VIRTUAL_AXES } from "@/app/project/manual-jog";
import { virtualAxisMaxVelocityOf, type MotorVelocitySource } from "@/app/project/virtual-axis-max-velocity";
import { positionsToAxisValues, type GoReadyEntry } from "../../../hooks/go-ready";
import type { ControlledObjectSnapshot, DimensionDescriptor } from "../../monitor-grid/monitor-data";
import { isIdleModelStatus } from "../../monitor-grid/monitor-status";
import type { ControlledObject } from "../../right-sidebar/config-wizard/config-wizard-types";
import { buildDimensionEntries, buildDimensionParticipants, writableParticipants } from "./dimension-edit";
import { dimensionAxis } from "./shared-dimensions";

type ManualPanelInput = {
  projectId: string | number;
  selectedIds: readonly number[];
  snapshots: readonly ControlledObjectSnapshot[];
  objects: readonly Pick<ControlledObject, "id" | "controlType" | "motionParams">[];
  motors: readonly MotorVelocitySource[];
  dimensions: readonly DimensionDescriptor[];
  params: (dim: DimensionDescriptor) => { velocity: number; accelDecelTime: number };
  editingPose: boolean;
  entries: readonly GoReadyEntry[];
  arm: (entries: GoReadyEntry[], mode: "rel") => void;
  cancel: (ids: string[]) => void;
};

/** 只描述当前手动页允许操作的对象；按住、调速与松开由面板统一处理。 */
export function manualPanelTarget(input: ManualPanelInput): PanelMotionTarget | null {
  const { selectedIds, snapshots, objects, motors, editingPose } = input;
  if (!selectedIds.length || selectedIds.length !== snapshots.length || selectedIds.length !== objects.length) return null;
  if (snapshots.some((item, i) => !item.live || item.descriptor.id !== selectedIds[i] ||
    objects[i].id !== selectedIds[i] || item.descriptor.status === "offline")) return null;

  const participants = buildDimensionParticipants(snapshots, objects);
  const targets = Object.fromEntries(input.entries.map(entry => [entry.objectId, entry.target]));
  const axes = VIRTUAL_AXES.map((axis): PanelMotionAxis | null => {
    const dim = input.dimensions.find(item => dimensionAxis(item) === axis);
    if (!dim || dim.mixed) return null;
    const group = writableParticipants(participants, axis);
    if (!group.length) return null;
    const ids = group.map(item => item.snapshot.descriptor.id);
    // 只有获准并真正开始点动后才释放原手动目标，选中位姿、游标和已下发的目标保持不变。
    const manualIds = input.entries.filter(entry => !entry.dispatched && (!entry.source || entry.source.kind === "manual") &&
      ids.includes(Number(entry.objectId))).map(entry => entry.objectId);
    const { velocity, accelDecelTime } = input.params(dim);
    const limits = objects.filter(item => ids.includes(item.id))
      .map(item => virtualAxisMaxVelocityOf(item, motors, axis));
    // 只接受明确的静止或普通运动，排除未耦合、耦合中、不可打断和故障状态。
    const available = group.every(({ snapshot }) => isIdleModelStatus(snapshot.modelStatus) || snapshot.modelStatus === 17);
    const speed = Math.min(velocity, ...limits);
    const canJog = available && Number.isFinite(speed) && speed > 0 &&
      Number.isFinite(accelDecelTime) && accelDecelTime > 0;
    // 第一次设目标时其它轴要保留实位。任一物体缺基准就不生成这一组影子。
    const complete = group.every(({ objectId, axes, snapshot }) => {
      const current = positionsToAxisValues(snapshot.positions);
      return axes.every(key => Number.isFinite(targets[objectId]?.[key] ?? current[key]));
    });
    const preview = (delta: number) => {
      if (!Number.isFinite(delta) || !delta) return;
      const { entries, missingPosition } = buildDimensionEntries(group, { mode: "rel", axis, value: delta }, targets);
      if (missingPosition || entries.length !== group.length) return;
      // 同一帧可能有多次输入。按刚写入的目标累加，不等待下一次 React 提交。
      for (const entry of entries) targets[entry.objectId] = { ...targets[entry.objectId], ...entry.target };
      input.arm(entries, "rel");
    };
    return {
      label: dim.label,
      detail: editingPose ? "已选位姿，影子锁定" : !complete ? "位置不完整" : `${ids.length}/${selectedIds.length} 个物体`,
      ids,
      maxSpeed: canJog ? speed : 0,
      accelSeconds: accelDecelTime,
      running: group.some(({ snapshot }) => snapshot.modelStatus === 17),
      onJogStart: manualIds.length ? () => input.cancel(manualIds) : undefined,
      preview: !editingPose && available && complete ? preview : undefined,
    };
  });
  return { kind: "model", key: `model/${input.projectId}/${selectedIds.join(",")}/${editingPose ? "pose" : "manual"}`, axes };
}
