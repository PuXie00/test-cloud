import type { PanelMotionAxis, PanelMotionTarget } from "@/app/panel/panel-motion";
import { VIRTUAL_AXES } from "@/app/project/manual-jog";
import { normalizeModelRunDirection } from "@/app/project/hoist-point-defaults";
import type { VirtualAxisId, VirtualAxisJogParams } from "@/app/project/project-document-types";
import { motionAxisIdForVirtualAxis } from "@/app/project/virtual-axis-mapping";
import { virtualAxisMaxVelocityOf, type MotorVelocitySource } from "@/app/project/virtual-axis-max-velocity";
import { panelJogSpeedLimit, v1JogSign, type ModelRunDirections } from "@shared/panel/jog";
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
  objects: readonly Pick<ControlledObject, "id" | "controlType" | "motionParams" | "modelRunDirection">[];
  motors: readonly MotorVelocitySource[];
  dimensions: readonly DimensionDescriptor[];
  /** null 表示勾选「默认速度」，由当前参与点动的模型提供参数。 */
  customParams: ((dim: DimensionDescriptor) => VirtualAxisJogParams) | null;
  editingPose: boolean;
  entries: readonly GoReadyEntry[];
  arm: (entries: GoReadyEntry[], mode: "rel") => void;
  cancel: (ids: string[]) => void;
};

export function modelRunDirectionsOf(models: ManualPanelInput["objects"]): ModelRunDirections {
  return Object.fromEntries(models.map(model => [model.id, normalizeModelRunDirection(model.modelRunDirection)]));
}

/** 同轴多选共用最慢的速度和最长的加减速时间，不能跳过缺少参数的模型。 */
function modelJogDefaults(objects: ManualPanelInput["objects"], axis: VirtualAxisId): VirtualAxisJogParams | undefined {
  const key = motionAxisIdForVirtualAxis(axis);
  let velocity = Infinity;
  let accelDecelTime = 0;
  for (const object of objects) {
    const params = object.motionParams?.[key];
    if (!params || !Number.isFinite(params.speed) || params.speed <= 0 ||
      !Number.isFinite(params.accelTime) || params.accelTime <= 0) return;
    velocity = Math.min(velocity, params.speed);
    accelDecelTime = Math.max(accelDecelTime, params.accelTime);
  }
  return { velocity, accelDecelTime };
}

/** 实体满行程、手动速度滑块和自定义点动指令共用同一组轴上限。 */
export function modelJogSpeed(
  models: ManualPanelInput["objects"],
  motors: ManualPanelInput["motors"],
  axis: VirtualAxisId,
  velocity: number,
) {
  const max = panelJogSpeedLimit(Math.min(...models.map(item => virtualAxisMaxVelocityOf(item, motors, axis))));
  return { max, velocity: Math.min(panelJogSpeedLimit(velocity), max) };
}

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
    const models = objects.filter(item => ids.includes(item.id));
    const modelRunDirections = axis === "v1" ? modelRunDirectionsOf(models) : undefined;
    const params = input.customParams ? input.customParams(dim) : modelJogDefaults(models, axis);
    const { velocity: speed } = modelJogSpeed(models, motors, axis, params?.velocity ?? 0);
    const accelDecelTime = params?.accelDecelTime ?? 0;
    // 只接受明确的静止或普通运动，排除未耦合、耦合中、不可打断和故障状态。
    const available = group.every(({ snapshot }) => isIdleModelStatus(snapshot.modelStatus) || snapshot.modelStatus === 17);
    const canJog = available && speed > 0 &&
      Number.isFinite(accelDecelTime) && accelDecelTime > 0;
    // 第一次设目标时其它轴要保留实位。任一物体缺基准就不生成这一组影子。
    const complete = group.every(({ objectId, axes, snapshot }) => {
      const current = positionsToAxisValues(snapshot.positions);
      return axes.every(key => Number.isFinite(targets[objectId]?.[key] ?? current[key]));
    });
    const preview = (delta: number) => {
      if (!Number.isFinite(delta) || !delta) return;
      // P 的影子和实机同向。先按模型换算增量，再沿各自的行程限幅。
      const entries = group.flatMap(item => {
        const value = modelRunDirections ? delta * v1JogSign(modelRunDirections[item.snapshot.descriptor.id]) : delta;
        return buildDimensionEntries([item], { mode: "rel", axis, value }, targets).entries;
      });
      if (entries.length !== group.length) return;
      // 同一帧可能有多次输入。按刚写入的目标累加，不等待下一次 React 提交。
      for (const entry of entries) targets[entry.objectId] = { ...targets[entry.objectId], ...entry.target };
      input.arm(entries, "rel");
    };
    return {
      label: dim.label,
      detail: editingPose ? "已选位姿，影子锁定" : !complete ? "位置不完整" : `${ids.length}/${selectedIds.length} 个物体`,
      ids,
      modelRunDirections,
      maxSpeed: canJog ? speed : 0,
      accelSeconds: accelDecelTime,
      running: group.some(({ snapshot }) => snapshot.modelStatus === 17),
      onJogStart: manualIds.length ? () => input.cancel(manualIds) : undefined,
      preview: !editingPose && available && complete ? preview : undefined,
    };
  });
  return { kind: "model", key: `model/${input.projectId}/${selectedIds.join(",")}/${editingPose ? "pose" : "manual"}`, axes };
}
