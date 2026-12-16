import { createContext, useContext, useLayoutEffect, useMemo, type ReactNode } from "react";
import { COUPLED_SETUP_REASON, isCoupledMotor } from "@/app/project/coupled-setup-lock";
import { useProject } from "@/app/project/use-project";

type MotorBinding = { id: number; controlledObjectId?: number | null };
const EMPTY: ReadonlySet<number> = new Set();

export const coupledSetupLock = (objectIds: ReadonlySet<number>, motors: readonly MotorBinding[]) => {
  const motorIds: ReadonlySet<number> = objectIds.size
    ? new Set(motors.filter(motor => isCoupledMotor(motor, objectIds)).map(motor => motor.id))
    : EMPTY;
  const reasonFor = (objects: readonly number[] = [], axes: readonly number[] = []) =>
    objects.some(id => objectIds.has(id)) || axes.some(id => motorIds.has(id))
      ? COUPLED_SETUP_REASON
      : null;
  return { objectIds, motorIds, reasonFor };
};

export const CoupledSetupLockContext = createContext(coupledSetupLock(EMPTY, []));
export const useCoupledSetupLock = () => useContext(CoupledSetupLockContext);

/** 沿用调试页的实时耦合判定。位置、速度刷新不改变锁，解耦要等遥测确认。 */
export const CoupledSetupLockProvider = ({ objectIds, motors, children }: {
  objectIds: ReadonlySet<number>;
  motors: readonly MotorBinding[];
  children: ReactNode;
}) => {
  const { setCoupledObjectIds } = useProject();
  const lock = useMemo(() => coupledSetupLock(objectIds, motors), [objectIds, motors]);
  useLayoutEffect(() => {
    setCoupledObjectIds(objectIds);
  }, [setCoupledObjectIds, objectIds]);
  useLayoutEffect(() => () => setCoupledObjectIds(EMPTY), [setCoupledObjectIds]);
  return <CoupledSetupLockContext.Provider value={lock}>{children}</CoupledSetupLockContext.Provider>;
};
