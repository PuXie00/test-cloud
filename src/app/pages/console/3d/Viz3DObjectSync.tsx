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
  a.showHoistLabels === b.showHoistLabels &&
  a.uncoupled === b.uncoupled &&
  (a.selectedMotorIds?.join(",") ?? "") === (b.selectedMotorIds?.join(",") ?? "") &&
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
  const { uncoupledIds, coupledIds } = useSceneCoupling();
  const engineReadyVersion = useViz3DReadyVersion(engine);
  const buildDebug = useBuildDebugOptional();
  const prevConfigsRef = useRef<Map<string, SceneObjectConfig>>(new Map());

  const showHoistPoints = activeNav === "devices";
  const inspectBuild = isTriple && showHoistPoints;
  const inspectedMotor = !multiSelectedIds.length && treeFocus?.kind === "motor" &&
    (!multiSelectedMotorIds.length || multiSelectedMotorIds.includes(treeFocus.id))
    ? treeFocus.id : multiSelectedMotorIds.at(-1) ?? null;
  const selectedMotorId = inspectBuild ? inspectedMotor
    : buildDebug?.armed && buildDebug.primaryMotorId
      ? buildDebug.primaryMotorId
      : treeFocus?.kind === "motor"
        ? treeFocus.id
        : null;
  const selectedMotorIds = inspectBuild && multiSelectedMotorIds.length ? multiSelectedMotorIds :
    !inspectBuild && buildDebug?.armed && buildDebug.selectedMotorIds.size > 0
      ? [...buildDebug.selectedMotorIds]
      : selectedMotorId
        ? [selectedMotorId]
        : undefined;

  const syncObjects = useCallback(() => {
    const selectedAxisMotors = new Set(selectedMotorIds?.map(String));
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
      const ownSelected = (hoistAxes ?? []).flatMap(({ motorId }) =>
        motorId !== null && selectedAxisMotors.has(motorId) ? [motorId] : []);
      const uncoupled = uncoupledIds.has(object.id);
      // 三屏里查看已耦合物体的某台电机时露出它的吊点，否则在 3D 里找不到这台
      const pointsShown = showHoistPoints
        ? !coupledIds.has(object.id) || (inspectBuild && ownSelected.length > 0)
        : uncoupled;
      return {
        ...config,
        hoistAxes,
        selectedMotorIds: pointsShown ? ownSelected : [],
        showHoistPoints: pointsShown,
        // 控制页、动作页只画吊环，编号留给搭建页
        showHoistLabels: showHoistPoints,
        uncoupled,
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
  }, [engine, objects, motors, selectedMotorIds, showHoistPoints, inspectBuild, uncoupledIds, coupledIds]);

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
