import { useCallback, useRef, useState } from "react";
import { toast } from "sonner";
import { useProject } from "@/app/project/use-project";
import { reportMasterScanFailure, usePlcRuntime } from "./plc-runtime-provider";
import type { ScannedMaster } from "./plc-runtime-types";
import { readSeenScan, summarizeScan } from "./scan-memory";
import { useProjectStore } from "./use-project-store";

/**
 * 点「扫描主控」：刷新在线状态，和工程有差异就打开扫描结果，都对上只提示一句。
 * 看过、留着没动的差异不再弹，提示里可以点开。
 */
export const useMasterScan = () => {
  const { plcs, motors } = useProjectStore();
  const projectId = useProject().currentProject?.id;
  const { scan, scanAll } = usePlcRuntime();
  const [target, setTarget] = useState<{ plcId?: number } | null>(null);
  // 扫描要几秒，回来时按最新的工程比对
  const latest = useRef({ plcs, motors, projectId });
  latest.current = { plcs, motors, projectId };

  /** 打开扫描结果；从某台主控点进来时滚到它 */
  const openResults = useCallback((plcId?: number) => setTarget({ plcId }), []);
  const closeResults = useCallback(() => setTarget(null), []);

  const startScan = useCallback(() => {
    void (async () => {
      let masters: ScannedMaster[];
      try {
        masters = await scanAll();
      } catch (err) {
        reportMasterScanFailure(err);
        return;
      }
      const setup = latest.current;
      const { needsDecision, seenMasters, seenMotors, seenModels } =
        summarizeScan(masters, setup, readSeenScan(setup.projectId ?? ""));
      if (needsDecision) {
        openResults();
        return;
      }
      const left = [
        seenMasters && `${seenMasters} 台主控没加入`,
        seenMotors && `${seenMotors} 台电机没加入`,
        seenModels && `${seenModels} 处型号对不上`,
      ].filter(Boolean).join("、");
      if (left) {
        toast.success(`没有新的差异，仍有 ${left}`, { action: { label: "查看", onClick: () => openResults() } });
        return;
      }
      toast.success(setup.plcs.length > 0
        ? `${setup.plcs.length} 台主控、${setup.motors.length} 台电机都对上了` : "未发现主控");
    })();
  }, [openResults, scanAll]);

  return {
    scanning: scan.scanning,
    startScan,
    openResults,
    results: { open: target !== null, plcId: target?.plcId, onClose: closeResults },
  };
};
