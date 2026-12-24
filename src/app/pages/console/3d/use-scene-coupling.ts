import { useActionBuilder } from "../components/action-builder/use-action-builder";
import { useBuildDebugOptional } from "../components/build-debug/build-debug-context";
import { useAlarmedMotorIds } from "../hooks/alarmed-motors";
import { useOfflineObjectIds } from "../hooks/offline-objects";
import { useConsoleNav } from "../hooks/use-console-nav";
import { useSequencePreview } from "../hooks/use-sequence-preview";
import { useUncoupledObjectIds } from "../hooks/uncoupled-objects";

const NONE: ReadonlySet<number> = new Set();

export type SceneCoupling = {
  /** 电机还分着：机身画成玻璃、停在安装位，露出吊点 */
  uncoupledIds: ReadonlySet<number>;
  /** 没有实时数据：机身只剩虚线空壳 */
  offlineIds: ReadonlySet<number>;
  /** 调试标签里已耦合的：按整机跟着实际姿态，收起吊点（这些电机不能单独动） */
  coupledIds: ReadonlySet<number>;
  /** 正在报警的电机：按整机画的物体平时不画吊点，只露出这几台 */
  alarmedMotorIds: ReadonlySet<number>;
};

/**
 * 3D 里哪些物体按耦合、在线状态换画法。只在看设备实际状态时区分：控制页、动作页的「当前位置」、搭建页的调试标签；
 * 编排和预览看的是计划，一律按整机画。
 */
export const useSceneCoupling = (): SceneCoupling => {
  const { activeNav } = useConsoleNav();
  const { liveMode } = useActionBuilder();
  const previewing = useSequencePreview().sequenceId !== null;
  const debug = useBuildDebugOptional();
  const uncoupled = useUncoupledObjectIds();
  const offline = useOfflineObjectIds();
  const alarmed = useAlarmedMotorIds();
  const debugged = activeNav === "devices" && debug?.armed ? debug : null;
  const live = !previewing && (activeNav === "control" || (activeNav === "sequences" && liveMode));
  return {
    uncoupledIds: live || debugged ? uncoupled : NONE,
    offlineIds: live || debugged ? offline : NONE,
    coupledIds: debugged?.coupledObjectIds ?? NONE,
    alarmedMotorIds: live || debugged ? alarmed : NONE,
  };
};
