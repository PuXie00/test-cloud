import type { PanelMotionAxis, PanelMotionTarget } from "@/app/panel/panel-motion";
import { VIRTUAL_AXES } from "@/app/project/manual-jog";
import { normalizeModelRunDirection } from "@/app/project/hoist-point-defaults";
import type { VirtualAxisId, VirtualAxisJogParams } from "@/app/project/project-document-types";
import { roundProjectCoordinate } from "@/app/project/project-quantity";
import { motionAxisIdForVirtualAxis } from "@/app/project/virtual-axis-mapping";
import { virtualAxisMaxVelocityOf, type MotorVelocitySource } from "@/app/project/virtual-axis-max-velocity";
import { panelJogSpeedLimit, v1JogSign, type ModelRunDirections, type PanelJogDeviceParams } from "@shared/panel/jog";
import { isOfflineSnapshot, offlineReason, shadowBaseValues, type GoReadyEntry } from "../../../hooks/go-ready";
import { jogRefusalReason, modelJogClearance, type JogClearance } from "../../../hooks/jog-clearance";
import { readJogCoast } from "../../../hooks/jog-start-throttle";
import type { ControlledObjectSnapshot, DimensionDescriptor } from "../../monitor-grid/monitor-data";
import { isIdleModelStatus } from "../../monitor-grid/monitor-status";
import type { ControlledObject } from "../../right-sidebar/config-wizard/config-wizard-types";
import { buildDimensionEntries, buildDimensionParticipants, writableParticipants } from "./dimension-edit";
import { dimensionAxis } from "./shared-dimensions";

type ManualPanelInput = {
  projectId: string | number;
  /** 所选物体所在主控的会话，见 DeviceSessions.keyOf */
  session?: string | null;
  selectedIds: readonly number[];
  snapshots: readonly ControlledObjectSnapshot[];
  objects: readonly Pick<ControlledObject, "id" | "controlType" | "motionParams" | "modelRunDirection">[];
  motors: readonly MotorVelocitySource[];
  dimensions: readonly DimensionDescriptor[];
  /** null 表示勾选「默认速度」，由当前参与点动的模型提供参数。 */
  customParams: ((dim: DimensionDescriptor) => VirtualAxisJogParams) | null;
  /** 速度换成界面上的单位 */
  formatSpeed?: (velocity: number, dim: DimensionDescriptor) => string;
  editingPose: boolean;
  entries: readonly GoReadyEntry[];
  arm: (entries: GoReadyEntry[], mode: "rel") => void;
  cancel: (ids: string[]) => void;
  /** 所选物体正在 GO 或回原时先停下，停稳才放行 */
  clearForJog?: (ids: readonly number[]) => JogClearance;
  isYielding?: (id: number) => boolean;
};

export function modelRunDirectionsOf(models: ManualPanelInput["objects"]): ModelRunDirections {
  return Object.fromEntries(models.map(model => [model.id, normalizeModelRunDirection(model.modelRunDirection)]));
}

/** 自定义档的实体满行程、手动速度滑块和点动指令共用同一组轴上限。 */
export function modelJogSpeed(
  models: ManualPanelInput["objects"],
  motors: ManualPanelInput["motors"],
  axis: VirtualAxisId,
  velocity: number,
) {
  const max = panelJogSpeedLimit(Math.min(...models.map(item => virtualAxisMaxVelocityOf(item, motors, axis))));
  return { max, velocity: Math.min(panelJogSpeedLimit(velocity), max) };
}

function modelJogParams(
  models: ManualPanelInput["objects"],
  motors: ManualPanelInput["motors"],
  axis: VirtualAxisId,
  custom?: VirtualAxisJogParams,
): Pick<PanelMotionAxis, "maxSpeed" | "accelSeconds" | "deviceParams"> | undefined {
  if (custom) {
    const { velocity } = modelJogSpeed(models, motors, axis, custom.velocity);
    return { maxSpeed: velocity, accelSeconds: custom.accelDecelTime };
  }
  const key = motionAxisIdForVirtualAxis(axis);
  const deviceParams: Record<number, PanelJogDeviceParams[number]> = {};
  let maxSpeed = Infinity;
  let accelSeconds = 0;
  for (const model of models) {
    const params = model.motionParams?.[key];
    if (!params || !Number.isFinite(params.accelTime) || params.accelTime <= 0) return;
    const { velocity } = modelJogSpeed([model], motors, axis, params.speed);
    if (!velocity) return;
    deviceParams[model.id] = { maxSpeed: velocity, accelSeconds: params.accelTime };
    // 默认档的组级字段只作兼容摘要，点动和 P 影子均查本机参数。
    maxSpeed = Math.min(maxSpeed, velocity);
    accelSeconds = Math.max(accelSeconds, params.accelTime);
  }
  return { maxSpeed, accelSeconds, deviceParams };
}

/** 名字最多列三个，再多就写前两个 */
const nameTargets = (names: readonly string[]): string =>
  names.length === 1 ? names[0]!
    : `${names.length} 台：${names.length > 3 ? `${names.slice(0, 2).join("、")} 等` : names.join("、")}`;

/** 只描述当前手动页允许操作的对象；按住、调速与松开由面板统一处理。离线时只给影子，不给点动。 */
export function manualPanelTarget(input: ManualPanelInput): PanelMotionTarget | null {
  const { selectedIds, snapshots, objects, motors, editingPose } = input;
  if (!selectedIds.length || selectedIds.length !== snapshots.length || selectedIds.length !== objects.length) return null;
  if (snapshots.some((item, i) => item.descriptor.id !== selectedIds[i] || objects[i].id !== selectedIds[i])) return null;
  const offline = snapshots.some(isOfflineSnapshot);
  const offlineRefusal = `${offlineReason(snapshots, "所选物体离线")}，连上后才能点动`;
  // 有遥测但状态码不认识，不清楚设备能不能动，也不给影子
  if (!offline && snapshots.some(item => !item.live || item.descriptor.status === "offline")) return null;

  const participants = buildDimensionParticipants(snapshots, objects);
  const targets = Object.fromEntries(input.entries.map(entry => [entry.objectId, entry.target]));
  const approaches = Object.fromEntries(input.entries.map(entry => [entry.objectId, entry.approach]));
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
    const { maxSpeed = 0, accelSeconds = 0, deviceParams } =
      modelJogParams(models, motors, axis, input.customParams?.(dim)) ?? {};
    // 只接受明确的静止或普通运动，排除未耦合、耦合中、不可打断和故障状态。
    // 正在停的（19）只在本台刚松开点动或正为点动让路时算数，按住可以等到停稳。
    const available = !offline && group.every(({ snapshot }) => {
      const { modelStatus, descriptor: { id } } = snapshot;
      return isIdleModelStatus(modelStatus) || modelStatus === 17 ||
        (modelStatus === 19 && (readJogCoast("model", id) !== undefined || !!input.isYielding?.(id)));
    });
    const hasSpeed = maxSpeed > 0 && Number.isFinite(accelSeconds) && accelSeconds > 0;
    const canJog = available && hasSpeed;
    // 第一次设目标时其它轴要保留起点。任一物体缺基准就不生成这一组影子。
    const complete = group.every(({ objectId, axes, snapshot }) => {
      const current = shadowBaseValues(snapshot, axes);
      return axes.every(key => Number.isFinite(targets[objectId]?.[key] ?? current[key]));
    });
    const axisIndex = VIRTUAL_AXES.indexOf(axis);
    const states = group.map(({ snapshot: { descriptor: { id, name }, modelStatus } }) => ({ id, name, modelStatus }));
    const refusal = offline ? offlineRefusal : jogRefusalReason(states, axisIndex);
    // 默认档每台按各自的速度走，说最快的那台
    const fastest = Math.max(...(deviceParams ? Object.values(deviceParams).map(params => params.maxSpeed) : [maxSpeed]));
    const preview = (delta: number) => {
      if (!Number.isFinite(delta) || !delta) return;
      // P 按每台速度和方向积分。R/Y 已换算成角度，目标对齐一位小数，GO 和保存的就是界面上看到的值。
      // 两者都沿各自行程限幅。
      const entries = group.flatMap(item => {
        const id = item.snapshot.descriptor.id;
        const write = modelRunDirections
          ? { mode: "rel", axis, value: delta * (deviceParams?.[id].maxSpeed ?? maxSpeed) * v1JogSign(modelRunDirections[id]) } as const
          : item.rotary?.axis === axis ? { mode: "rel", axis, value: delta } as const
          : { mode: "abs", axis, value: roundProjectCoordinate(
              (targets[item.objectId]?.[axis] ?? shadowBaseValues(item.snapshot, item.axes)[axis]!) + delta) } as const;
        return buildDimensionEntries([item], write, targets, approaches).entries;
      });
      if (entries.length !== group.length) return;
      // 同一帧可能有多次输入。按刚写入的目标累加，不等待下一次 React 提交。
      for (const entry of entries) {
        targets[entry.objectId] = { ...targets[entry.objectId], ...entry.target };
        approaches[entry.objectId] = entry.approach ?? approaches[entry.objectId];
      }
      input.arm(entries, "rel");
    };
    return {
      label: dim.label,
      detail: editingPose ? "已选位姿，影子锁定" : !complete ? "位置不完整" : `${ids.length}/${selectedIds.length} 个物体`,
      summary: [nameTargets(states.map(state => state.name)),
        input.formatSpeed && `最快 ${input.formatSpeed(fastest, dim)}`].filter(Boolean).join(" · "),
      ids,
      modelRunDirections,
      deviceParams,
      maxSpeed: canJog ? maxSpeed : 0,
      accelSeconds,
      running: group.some(({ snapshot }) => snapshot.modelStatus === 17),
      refusal,
      clear: () => {
        // 选中的一组一起停，免得点动其中一台时别的还在往回走
        const moves = input.clearForJog?.(selectedIds);
        return moves && moves.state !== "ready" ? moves : modelJogClearance(states, axisIndex);
      },
      onJogStart: manualIds.length ? () => input.cancel(manualIds) : undefined,
      preview: !editingPose && (offline || available) && complete && (axis !== "v1" || hasSpeed) ? preview : undefined,
      previewRefusal: editingPose ? "已选位姿，影子锁定"
        : axis === "v1" && !hasSpeed ? "没有可用的点动速度，请检查速度参数"
          : complete ? refusal : "位置数据不完整，暂不能调影子",
    };
  });
  const mode = editingPose ? "pose" : "manual";
  // 联机、离线切换，或所在主控断过、切过仿真时换目标，按住的手势不跨过去
  const link = offline ? "offline" : input.session ?? "";
  return { kind: "model", key: `model/${input.projectId}/${selectedIds.join(",")}/${mode}/${link}`, axes };
}
