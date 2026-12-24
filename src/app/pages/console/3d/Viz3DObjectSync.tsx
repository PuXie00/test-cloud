import { useCallback, useEffect, useRef } from "react";
import type { SceneObjectConfig } from "@/app/viz3d";
import { useBuildDebugOptional } from "@/app/pages/console/components/build-debug/build-debug-context";
import { getMotorIdForAxis } from "../hooks/binding-utils";
import { getMotorDisplayIndex } from "@/app/pages/console/hooks/motor-mid";
import { hoistAxesEqual } from "@/app/viz3d/hoist-axis-config";
import { positionsToAxisValues } from "../hooks/go-ready";
import { useControlledObjects } from "../hooks/use-controlled-objects";
import { useProjectStore } from "../hooks/use-project-store";
import { sceneKinematicsEqual } from "./scene-kinematics";
import { useConsoleNav } from "../hooks/use-console-nav";
import { useSelection } from "../hooks/use-selection";
import { useConsoleDisplays } from "@/app/display/console-displays";
import { useViz3DContext } from "./Viz3DProvider";
import { sceneConfigForObject } from "./scene-object-config";
import { useSceneCoupling } from "./use-scene-coupling";
import { useViz3DReadyVersion } from "./use-viz3d-ready-version";

const sceneConfigsEqual = (a: SceneObjectConfig, b: SceneObjectConfig): boolean =>
  a.id === b.id &&
  a.name === b.name &&
  a.shape === b.shape &&
  a.dimensions.w === b.dimensions.w &&
  a.dimensions.h === b.dimensions.h &&
  a.dimensions.d === b.dimensions.d &&
  a.holeDimensions?.w === b.holeDimensions?.w &&
  a.holeDimensions?.d === b.holeDimensions?.d &&
  a.position.x === b.position.x &&
  a.position.y === b.position.y &&
  a.position.z === b.position.z &&
  a.centerOffset.x === b.centerOffset.x &&
  a.centerOffset.y === b.centerOffset.y &&
  a.centerOffset.z === b.centerOffset.z &&
  a.rotation.x === b.rotation.x &&
  a.rotation.y === b.rotation.y &&
  a.rotation.z === b.rotation.z &&
  (a.rotationAxes?.join(",") ?? "") === (b.rotationAxes?.join(",") ?? "") &&
  a.color === b.color &&
  (a.tintModel ?? false) === (b.tintModel ?? false) &&
  a.model?.id === b.model?.id &&
  a.showHoistPoints === b.showHoistPoints &&
  a.hoistMotorIds?.join(",") === b.hoistMotorIds?.join(",") &&
  a.hoistLabels === b.hoistLabels &&
  a.uncoupled === b.uncoupled &&
  a.offline === b.offline &&
  (a.selectedMotorIds?.join(",") ?? "") === (b.selectedMotorIds?.join(",") ?? "") &&
  (a.inspectedMotorIds?.join(",") ?? "") === (b.inspectedMotorIds?.join(",") ?? "") &&
  hoistAxesEqual(a.hoistAxes, b.hoistAxes) &&
  sceneKinematicsEqual(a.kinematics, b.kinematics) &&
  (a.parentId ?? null) === (b.parentId ?? null);

export const Viz3DObjectSync = () => {
  const engine = useViz3DContext();
  const { objects, motors } = useProjectStore();
  const { activeNav } = useConsoleNav();
  const { treeFocus, multiSelectedMotorIds, multiSelectedIds } = useSelection();
  const { isTriple } = useConsoleDisplays();
  const { snapshots } = useControlledObjects();
  const { uncoupledIds, offlineIds, coupledIds, alarmedMotorIds } = useSceneCoupling();
  const engineReadyVersion = useViz3DReadyVersion(engine);
  const buildDebug = useBuildDebugOptional();
  const prevConfigsRef = useRef<Map<string, SceneObjectConfig>>(new Map());

  const building = activeNav === "devices";
  const debugTargets = building && buildDebug?.armed ? buildDebug.selectedMotorIds : null;
  const debugging = debugTargets !== null;
  // 三屏能同时看属性和勾选要动的电机：正在看的画浅色圈，青色只留给勾选的。单屏只有一种选中
  const separateInspection = building && isTriple;
  const treeMotorIds = treeFocus?.kind === "motor" ? [treeFocus.id] : [];
  const inspectedMotorIds = !separateInspection ? []
    : multiSelectedMotorIds.length > 0 ? multiSelectedMotorIds
      : multiSelectedIds.length > 0 ? [] : treeMotorIds;
  const selectedMotorIds = debugTargets ? [...debugTargets] : building && !separateInspection ? treeMotorIds : [];
  // 拼成串再进依赖：每次渲染数组都是新的，成员没变就不用重新同步
  const selectedKey = selectedMotorIds.join(",");
  const inspectedKey = inspectedMotorIds.join(",");

  const syncObjects = useCallback(() => {
    const selected = new Set(selectedKey.split(","));
    const inspected = new Set(inspectedKey.split(","));
    const configs: SceneObjectConfig[] = objects.map((object) => {
      const config = sceneConfigForObject(object);
      const hoistAxes = config.hoistAxes?.map((axis) => {
        const motorId = getMotorIdForAxis(object.id, axis.key, motors);
        return {
          ...axis,
          motorId: motorId == null ? null : String(motorId),
          motorDisplayIndex: motorId == null ? null : getMotorDisplayIndex(motors, motorId),
        };
      });
      // 只记自己的电机：别的物体选中电机时配置不变，不会被打回安装位
      const ownMotorIds = (hoistAxes ?? []).flatMap(({ motorId }) => (motorId === null ? [] : [motorId]));
      const uncoupled = uncoupledIds.has(object.id);
      const whole = building ? coupledIds.has(object.id) : !uncoupled;
      // 按整机画时不画吊点，只露出报警的和三屏里正在查看的那几台，否则在 3D 里找不到是哪台
      const exposed = ownMotorIds.filter((id) => alarmedMotorIds.has(Number(id)) || inspected.has(id));
      return {
        ...config,
        hoistAxes,
        selectedMotorIds: ownMotorIds.filter((id) => selected.has(id)),
        inspectedMotorIds: ownMotorIds.filter((id) => inspected.has(id)),
        showHoistPoints: !whole || exposed.length > 0,
        hoistMotorIds: whole ? exposed : undefined,
        // 调试时绑好的电机另有带位置的牌子，只给没绑的留空框；控制页、动作页不带编号
        hoistLabels: debugging ? "unbound" : building ? "all" : "none",
        uncoupled,
        offline: offlineIds.has(object.id),
      };
    });

    const prev = prevConfigsRef.current;
    const nextIds = new Set(configs.map((config) => config.id));
    const structureChanged =
      configs.length !== prev.size ||
      configs.some((config) => !prev.has(config.id)) ||
      [...prev.keys()].some((id) => !nextIds.has(id));

    if (structureChanged) {
      engine.setObjects(configs);
    } else {
      for (const config of configs) {
        const prior = prev.get(config.id);
        if (!prior || !sceneConfigsEqual(prior, config)) {
          engine.updateObject(config.id, config);
        }
      }
    }

    prevConfigsRef.current = new Map(configs.map((config) => [config.id, config]));
  }, [engine, objects, motors, selectedKey, inspectedKey, building, debugging, uncoupledIds, offlineIds, coupledIds, alarmedMotorIds]);

  useEffect(() => {
    const handleReady = () => {
      prevConfigsRef.current = new Map();
      syncObjects();
    };

    /** Template may arrive after first sync (cube fallback) — force remount onto object root. */
    const handleModelLoaded = (payload: { ok: boolean; id: string }) => {
      if (!payload.ok) return;
      for (const [id, config] of prevConfigsRef.current) {
        if (config.model?.id === payload.id) {
          prevConfigsRef.current.delete(id);
        }
      }
      syncObjects();
    };

    syncObjects();
    engine.events.on("ready", handleReady);
    engine.events.on("modelLoaded", handleModelLoaded);
    return () => {
      engine.events.off("ready", handleReady);
      engine.events.off("modelLoaded", handleModelLoaded);
    };
  }, [engine, syncObjects]);

  // 调试标签里已耦合的按整机跟着实际姿态。更新配置（比如选中它的电机）会把物体打回安装位，所以每次同步后都接着摆
  useEffect(() => {
    for (const { descriptor, positions } of snapshots) {
      if (coupledIds.has(descriptor.id) && positions) {
        engine.applyVirtualAxisPose(String(descriptor.id), positionsToAxisValues(positions));
      }
    }
  }, [engine, engineReadyVersion, syncObjects, snapshots, coupledIds]);

  return null;
};
