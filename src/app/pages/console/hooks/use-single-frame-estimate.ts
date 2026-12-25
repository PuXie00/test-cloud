import { useContext, useMemo } from "react";
import { isSingleFrame, planSingleFrame, type SingleFramePlan } from "@/app/project/action-sequence/single-frame";
import type { ActionSequenceConfig, KeyframePose } from "@/app/project/action-sequence/types";
import { ProjectContext } from "@/app/project/project-provider";
import type { ControlledObjectConfig } from "@/app/project/project-document-types";
import { roundProjectCoordinate } from "@/app/project/project-quantity";
import { sequenceObjectIds } from "@/app/project/action-sequence/sequence-object-ids";
import type { ControlledObjectSnapshot } from "../components/monitor-grid/monitor-data";
import { shadowBaseValues } from "./go-ready";
import { useOptionalControlledObjects } from "./use-controlled-objects";

/** 编辑和预览用的起点：在线取实机位置；离线取断开前最后的位置，从没连上过就是安装姿态 */
export const displayedPoses = (
  objects: readonly ControlledObjectConfig[],
  snapshots: readonly ControlledObjectSnapshot[],
): Map<number, KeyframePose> => {
  const byId = new Map(snapshots.map((snapshot) => [snapshot.descriptor.id, snapshot]));
  return new Map(objects.map((object) => {
    const snapshot = byId.get(object.id);
    const values = snapshot ? shadowBaseValues(snapshot, object.enabledVirtualAxes) : {};
    return [object.id, Object.fromEntries(object.enabledVirtualAxes.map((axis) => [axis, values[axis] ?? 0]))];
  }));
};

/**
 * 单帧从设备现在的位置走要多久、怎么走，时间轴、3D 和属性栏用。只是估算：
 * 真正的起点是准备那一刻的实机位置，准备时另算。不是单帧时为 null。
 */
export const useSingleFrameEstimate = (sequence: ActionSequenceConfig | null | undefined): SingleFramePlan | null => {
  const setup = useContext(ProjectContext)?.currentProject?.document?.setup;
  const snapshots = useOptionalControlledObjects()?.snapshots;
  const active = sequence && isSingleFrame(sequence) ? sequence : null;
  // 按内容比较：别的模型在动、读数抖一点时都不重算，3D 和碰撞检测也不跟着刷新
  const poseKey = useMemo(() => {
    if (!active || !setup) return null;
    const members = sequenceObjectIds(active);
    const poses = displayedPoses(setup.controlledObjects.filter((object) => members.has(object.id)), snapshots ?? []);
    return JSON.stringify([...poses].map(([id, pose]) =>
      [id, Object.fromEntries(Object.entries(pose).map(([axis, value]) => [axis, roundProjectCoordinate(value)]))]));
  }, [active, setup, snapshots]);
  return useMemo(
    () => (active && setup && poseKey !== null
      ? planSingleFrame({
          sequence: active, objects: setup.controlledObjects, motors: setup.motors,
          livePoses: new Map(JSON.parse(poseKey) as [number, KeyframePose][]),
        })
      : null),
    [active, setup, poseKey],
  );
};
