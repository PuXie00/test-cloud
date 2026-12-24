import { useEffect, useMemo } from "react";
import { useBuildDebugOptional } from "@/app/pages/console/components/build-debug/build-debug-context";
import { useControlledObjects } from "../hooks/use-controlled-objects";
import { useProjectStore } from "../hooks/use-project-store";
import { hoistTravelInputs } from "./hoist-travel-inputs";
import { useSceneCoupling } from "./use-scene-coupling";
import { useViz3DContext } from "./Viz3DProvider";

/** 搭建调试 tab 打开时、以及有未耦合物体时，按电机实时位置显示吊点粗线 / 表盘指针；吊点本身不动 */
export const Viz3DHoistTravelSync = () => {
  const engine = useViz3DContext();
  const armed = useBuildDebugOptional()?.armed ?? false;
  const { uncoupledIds, coupledIds } = useSceneCoupling();
  const active = armed || uncoupledIds.size > 0;
  const { motors } = useProjectStore();
  const { motorSnapshots } = useControlledObjects();
  // 已耦合的整机已经在实际位置上，吊点再画一段就重复了
  const separateMotors = useMemo(
    () => motors.filter(({ controlledObjectId }) => controlledObjectId === null || !coupledIds.has(controlledObjectId)),
    [motors, coupledIds],
  );

  useEffect(() => {
    if (!active) return;
    engine.setHoistTravel(hoistTravelInputs(separateMotors, motorSnapshots));
  }, [engine, active, separateMotors, motorSnapshots]);

  useEffect(() => {
    if (!active) return;
    return () => engine.clearHoistTravel();
  }, [engine, active]);

  return null;
};
