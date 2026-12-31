import { useEffect, useMemo, type ReactNode } from "react";
import { isIdleModelStatus } from "./components/monitor-grid/monitor-status";
import { useActionCardSeed } from "./hooks/action-card-seed";
import { NO_PROBLEMS, useMemberProblems } from "./hooks/member-problems";
import { usePlcSessions, useTelemetryListening } from "./hooks/plc-runtime-provider";
import { useControlledObjects } from "./hooks/use-controlled-objects";
import { ExecCardsProvider } from "./hooks/use-exec-cards";
import { useExecutorSlotActions } from "./hooks/use-executor-slots";

/**
 * 任务卡里 PLC 没上报的信息（名称、时长、方向等）从当前工程的序列和执行槽取；
 * 没有能用的主控时不处理 Info|act
 */
export const ProjectExecCardsProvider = ({ children }: { children: ReactNode }) => {
  const resolveActionSeed = useActionCardSeed();
  const listening = useTelemetryListening();
  const { snapshots, getById } = useControlledObjects();
  const idleObjectIds = useMemo(() => new Set(snapshots
    .filter(snapshot => snapshot.live && isIdleModelStatus(snapshot.modelStatus))
    .map(snapshot => snapshot.descriptor.id)), [snapshots]);
  const problems = useMemberProblems();
  const { reachable } = usePlcSessions();
  // 已准备的节目项跟着变，不管在不在控制页、在不在当前章节
  const { trackMemberProblems } = useExecutorSlotActions();
  useEffect(() => trackMemberProblems(problems), [problems, trackMemberProblems]);
  return (
    <ExecCardsProvider resolveActionSeed={resolveActionSeed} listenActionReports={listening} idleObjectIds={idleObjectIds}
      getById={getById} problems={listening ? problems : NO_PROBLEMS} reachable={reachable}>
      {children}
    </ExecCardsProvider>
  );
};
