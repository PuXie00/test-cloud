import { motorRuntimeStatusFromLive } from "../components/monitor-grid/monitor-status";
import { useStableIdSet } from "./stable-id-set";
import { useControlledObjects } from "./use-controlled-objects";

/** 正在报警的电机：在线，并且轴报错或驱动器有报警码 */
export const useAlarmedMotorIds = (): ReadonlySet<number> => {
  const { motorSnapshots } = useControlledObjects();
  return useStableIdSet(
    motorSnapshots.filter((motor) => motorRuntimeStatusFromLive(motor) === "error").map(({ id }) => id),
  );
};
