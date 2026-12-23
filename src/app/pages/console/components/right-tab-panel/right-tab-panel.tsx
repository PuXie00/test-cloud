import { useMemo } from "react";
import { cn } from "@/app/components/ui/utils";
import { TabBar } from "@/app/components/ics/tab-bar";
import { usePermissions } from "@/app/auth/permissions";
import { useConsoleMode } from "../../hooks/use-console-mode";
import {
  useControlLayout,
  type ControlRightTabId,
} from "../../hooks/use-control-layout";
import { ProgramPanel } from "../program-panel/program-panel";
import { ManualControlTab } from "./manual-control-tab/manual-control-tab";
import { LogTab } from "./log-tab/log-tab";
import { DetailTab } from "./detail-tab/detail-tab";

const TAB_LABEL: Record<ControlRightTabId, string> = {
  manual: "手动控制",
  program: "节目",
  log: "日志",
  detail: "详情",
};

type RightTabPanelProps = {
  className?: string;
  /** 右栏收起：只留藏着的手动控制，让摇杆、旋钮和功能键继续可用 */
  collapsed?: boolean;
};

export const RightTabPanel = ({ className, collapsed = false }: RightTabPanelProps) => {
  const { mode } = useConsoleMode();
  const { activeRightTab, setActiveRightTab } = useControlLayout();
  // 手动控制：有手动运动、设备状态、耦合其中之一才显示
  const { canAny } = usePermissions();
  const canManual = mode !== "show" && canAny("control.manual", "control.device", "control.couple");

  const tabs = useMemo(() => {
    const rehearsal: { id: ControlRightTabId; label: string; guide?: string }[] = [
      { id: "manual", label: TAB_LABEL.manual, guide: "console-manual-control-tab" },
      { id: "program", label: TAB_LABEL.program, guide: "console-control-program-tab" },
      { id: "log", label: TAB_LABEL.log },
      { id: "detail", label: TAB_LABEL.detail },
    ];
    return canManual ? rehearsal : rehearsal.filter((tab) => tab.id !== "manual");
  }, [canManual]);

  const safeActive: ControlRightTabId = activeRightTab === "manual" && !canManual ? "log" : activeRightTab;
  const shown = collapsed ? null : safeActive;

  return (
    <aside hidden={collapsed} className={cn("flex shrink-0 flex-col overflow-hidden rounded-lg bg-card", className)}>
      {!collapsed && (
        <TabBar
          tabs={tabs}
          active={safeActive}
          onChange={setActiveRightTab}
          variant="filled"
          className="min-w-0"
        />
      )}
      <div className="flex min-h-0 flex-1 flex-col">
        {canManual && <ManualControlTab background={shown !== "manual"} />}
        {shown === "program" && <ProgramPanel variant="control" />}
        {shown === "log" && <LogTab />}
        {shown === "detail" && <DetailTab />}
      </div>
    </aside>
  );
};
