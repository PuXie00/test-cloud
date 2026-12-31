import { AXIS_EPSILON } from "@/app/project/action-sequence/initial-pose-gate";
import { resolveParticipants } from "@/app/project/action-sequence/resolve-sequence";
import { sequenceShape } from "@/app/project/action-sequence/sequence-shape";
import type { ActionSequenceConfig, KeyframePose } from "@/app/project/action-sequence/types";
import { setupObjectToTimelineObject } from "@/app/project/motion-adapters";
import type { ChannelTransitionConfig } from "@/app/project/program-channels";
import type { ProjectDocument, VirtualAxisId } from "@/app/project/project-document-types";
import { sequenceValidationContextFromSetup } from "@/app/project/project-motion-readiness";
import { planChannelPoses } from "../components/action-builder/channel-transition-plan";
import { trapezoidRatesOf } from "../components/action-builder/motion-profile/phase-rates";
import type { ControlledObjectSnapshot } from "../components/monitor-grid/monitor-data";
import { isIdleModelStatus } from "../components/monitor-grid/monitor-status";
import { goAxisTravel, goObjectInfoFromSetup, type GoObjectInfo, type GoObjectPlan } from "./go-motion";
import { buildMoveTargetItem, positionsToAxisValues, type MoveTargetItem } from "./go-ready";

type Destination = {
  objectId: number;
  pose: KeyframePose;
  rotaryAxis: GoObjectInfo["rotaryAxis"];
};

export type ChannelMove = {
  deviated: boolean;
  destinations: Destination[];
  items: MoveTargetItem[];
  durationMs: number;
};

const aligned = (axis: VirtualAxisId, from: number, to: number, rotaryAxis: Destination["rotaryAxis"]) =>
  goAxisTravel(axis, from, to, rotaryAxis) <= AXIS_EPSILON[axis] + 1e-9;

const readLive = (snapshot: ControlledObjectSnapshot | undefined, id: number, allowRunning: boolean) => {
  if (!snapshot?.live || !snapshot.positions) throw new Error(`模型 ${id} 没有实时位置`);
  const idle = isIdleModelStatus(snapshot.modelStatus);
  if (!idle && !(allowRunning && snapshot.descriptor.status === "running")) {
    throw new Error(`模型 ${id} 未停稳或状态异常`);
  }
  return { idle, current: positionsToAxisValues(snapshot.positions) };
};

/** 回执成功只表示收到指令。完成须逐轴到位并且所有目标模型都停稳。 */
export const channelMoveArrived = (
  destinations: Destination[],
  snapshots: readonly ControlledObjectSnapshot[],
): boolean => {
  let arrived = true;
  for (const { objectId, pose, rotaryAxis } of destinations) {
    const { idle, current } = readLive(snapshots.find((s) => s.descriptor.id === objectId), objectId, true);
    if (!idle) arrived = false;
    for (const key of Object.keys(pose) as VirtualAxisId[]) {
      if (!Number.isFinite(current[key])) throw new Error(`模型 ${objectId} 缺少轴位置`);
      if (!aligned(key, current[key]!, pose[key]!, rotaryAxis)) arrived = false;
    }
  }
  return arrived;
};

/** 只下发独立的目标位置运动，不下发下一条的时间轴或指令。 */
export const buildChannelMove = (input: {
  document: ProjectDocument;
  /** 前后两条，已标好这次不参加的模型：不看它们的位置，也不带它们过渡 */
  from: ActionSequenceConfig;
  to: ActionSequenceConfig;
  fromReverse: boolean;
  toReverse: boolean;
  config?: ChannelTransitionConfig;
  snapshots: readonly ControlledObjectSnapshot[];
}): ChannelMove => {
  const { document, from, to, snapshots } = input;
  const { controlledObjects, motors } = document.setup;
  const resolvedTo = resolveParticipants(to);
  const previous = sequenceShape(resolveParticipants(from), input.fromReverse ? "start" : "end");
  const target = sequenceShape(resolvedTo, input.toReverse ? "end" : "start");
  const live = new Map<number, KeyframePose>();
  const start = new Map<number, KeyframePose>();
  const destinations: Destination[] = [];
  let deviated = false;
  // 卡片结束可能来自运行上报静默。即使某台只出现在前一条，也须先确认它已停稳。
  for (const [objectId, pose] of previous) {
    const object = controlledObjects.find((item) => item.id === objectId);
    if (!object) throw new Error(`找不到模型 ${objectId}`);
    const { current } = readLive(snapshots.find((s) => s.descriptor.id === objectId), objectId, false);
    const { rotaryAxis } = goObjectInfoFromSetup(object, motors);
    for (const axis of object.enabledVirtualAxes) {
      const expected = pose[axis];
      if (expected === undefined) continue;
      if (!Number.isFinite(current[axis])) throw new Error(`模型 ${objectId} 缺少轴位置`);
      if (!aligned(axis, current[axis]!, expected, rotaryAxis)) deviated = true;
    }
  }
  for (const [objectId, pose] of target) {
    const object = controlledObjects.find((item) => item.id === objectId);
    if (!object) throw new Error(`找不到模型 ${objectId}`);
    const { current } = readLive(snapshots.find((s) => s.descriptor.id === objectId), objectId, false);
    const { rotaryAxis } = goObjectInfoFromSetup(object, motors);
    const origin: KeyframePose = {};
    const wanted: KeyframePose = {};
    for (const axis of object.enabledVirtualAxes) {
      // 目标位置指令包含设备的所有轴。未参与本段的轴也必须有实位，不能补零。
      const actual = current[axis];
      if (actual === undefined || !Number.isFinite(actual)) throw new Error(`模型 ${objectId} 缺少轴位置`);
      const end = pose[axis];
      if (end === undefined) continue;
      wanted[axis] = end;
      origin[axis] = aligned(axis, actual, end, rotaryAxis) ? end : actual;
    }
    if (!Object.keys(wanted).length) continue;
    live.set(objectId, current);
    start.set(objectId, origin);
    destinations.push({ objectId, pose: wanted, rotaryAxis });
  }
  const plan = planChannelPoses({
    to, resolvedTo, start, target, programmedStart: previous,
    config: deviated ? undefined : input.config,
    validation: sequenceValidationContextFromSetup(document),
    objectOf: (id) => {
      const object = controlledObjects.find((item) => item.id === id);
      return object && setupObjectToTimelineObject(object, motors);
    },
  });
  if (plan.issues.length) throw new Error(plan.issues[0]);
  const items: MoveTargetItem[] = [];
  for (const object of plan.objects) {
    const current = live.get(object.objectId)!;
    const axes: GoObjectPlan["axes"] = {};
    const position: KeyframePose = {};
    for (const axis of Object.keys(object.to) as VirtualAxisId[]) {
      const end = object.to[axis]!;
      const distance = Math.abs(end - object.from[axis]!);
      if (distance === 0) continue;
      const rates = trapezoidRatesOf(object.profiles[axis], distance, object.durationByAxis?.[axis] ?? plan.durationMs);
      if (!rates || !Object.values(rates).every((value) => Number.isFinite(value) && value > 0)) {
        throw new Error(`模型 ${object.objectId} 过渡速度无效`);
      }
      // 转动轴的区间按短弧展开，指令仍下发目标序列里的 0–360° 角度。
      position[axis] = target.get(object.objectId)![axis]!;
      axes[axis] = { velocity: rates.cruiseSpeed, acceleration: rates.acceleration, deceleration: rates.deceleration };
    }
    // moveTargetModel 的速度 0 会采用搭建默认速度，同位模型不发运动指令。
    if (Object.keys(axes).length) {
      const axis = destinations.find((item) => item.objectId === object.objectId)?.rotaryAxis;
      items.push(buildMoveTargetItem(
        { objectId: String(object.objectId), current, target: position }, { axes }, axis && { axis, from: current[axis] },
      ));
    }
  }
  return { items, destinations, durationMs: plan.durationMs, deviated };
};
