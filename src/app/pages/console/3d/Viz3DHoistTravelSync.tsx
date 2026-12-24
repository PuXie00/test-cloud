import { useEffect } from "react";
import { useBuildDebugOptional } from "@/app/pages/console/components/build-debug/build-debug-context";
import { useControlledObjects } from "../hooks/use-controlled-objects";
import { useProjectStore } from "../hooks/use-project-store";
import { hoistTravelInputs } from "./hoist-travel-inputs";
import { useSceneCoupling } from "./use-scene-coupling";
import { useViz3DContext } from "./Viz3DProvider";

/**
 * 看实际状态时（调试标签，或有未耦合物体、有电机报警时的控制页和「当前位置」），
 * 按电机实时位置显示吊点粗线 / 表盘指针，并按电机状态着色；吊点本身不动
 */
export const Viz3DHoistTravelSync = () => {
  const engine = useViz3DContext();
  const armed = useBuildDebugOptional()?.armed ?? false;
  const { uncoupledIds, coupledIds, alarmedMotorIds } = useSceneCoupling();
  const active = armed || uncoupledIds.size > 0 || alarmedMotorIds.size > 0;
  const { motors } = useProjectStore();
  const { motorSnapshots } = useControlledObjects();

  useEffect(() => {
    if (!active) return;
    engine.setHoistTravel(hoistTravelInputs(motors, motorSnapshots,
      (objectId) => (armed ? coupledIds.has(objectId) : !uncoupledIds.has(objectId))));
  }, [engine, active, armed, motors, motorSnapshots, uncoupledIds, coupledIds]);

  useEffect(() => {
    if (!active) return;
    return () => engine.clearHoistTravel();
  }, [engine, active]);

  return null;
};
