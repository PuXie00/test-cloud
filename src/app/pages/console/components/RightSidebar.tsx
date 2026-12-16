import { useMemo } from "react";
import type { PermissionId } from "@shared/auth/permissions";
import { usePermissions } from "@/app/auth/permissions";
import { ReadOnlyScope } from "@/app/components/ics/read-only-scope";
import { TabBar } from "@/app/components/ics/tab-bar";
import { useAxisMotionLocks } from "../hooks/axis-motion";
import { BuildDebugMotorList } from "./build-debug/build-debug-motor-list";
import type { BuildDebugInspection } from "./build-debug/use-build-inspection";
import { ConfigWizardPanel } from "./right-sidebar/config-wizard/config-wizard-panel";
import { ProjectStructurePanel } from "./right-sidebar/project-structure-panel";
import { RulesPanel } from "./right-sidebar/rules-panel";

export type RightPanelTab = "structure" | "debug" | "wizard" | "rules";

/** 工程结构和规则跟着搭建页（只读也能看）；调试、配置向导要各自的权限 */
const RIGHT_TABS: {
  id: RightPanelTab;
  label: string;
  guide?: string;
  permission: PermissionId;
}[] = [
  {
    id: "structure",
    label: "工程结构",
    guide: "console-project-structure-tab",
    permission: "build.view",
  },
  {
    id: "debug",
    label: "调试",
    guide: "console-build-debug-tab",
    permission: "build.debug",
  },
  { id: "wizard", label: "配置向导", permission: "build.edit" },
  { id: "rules", label: "规则", permission: "build.view" },
];

export const isRightPanelTabAllowed = (
  tab: RightPanelTab,
  can: (permission: PermissionId) => boolean,
): boolean => {
  const entry = RIGHT_TABS.find((item) => item.id === tab);
  return entry ? can(entry.permission) : false;
};

type RightSidebarProps = {
  activeTab: RightPanelTab;
  onTabChange: (tab: RightPanelTab) => void;
  /** 三屏已有独立工程树与操作屏，设备工作区只需列表和属性联动。 */
  inspection?: BuildDebugInspection;
};

export const RightSidebar = ({ activeTab, onTabChange, inspection }: RightSidebarProps) => {
  const expanded = !!inspection;
  const { can } = usePermissions();
  // 轴运动中搭建只读；调试页的点动、停止照常
  const motionLock = useAxisMotionLocks().setup;
  const showMotionLock = motionLock !== null && activeTab !== "debug";
  const tabs = useMemo(
    () => RIGHT_TABS.filter((tab) => can(tab.permission) && (!expanded || tab.id !== "structure")).map(({ id, label, guide }) => ({ id, label, guide })),
    [can, expanded],
  );
  return (
    <aside className={`flex h-full min-w-0 flex-col overflow-hidden rounded-lg bg-card ${expanded ? "flex-1" : "w-[600px] shrink-0"}`}>
      <TabBar tabs={tabs} active={activeTab} onChange={onTabChange} variant="filled" />
      {showMotionLock ? (
        <p role="status" className="shrink-0 bg-warning/15 px-3 py-1.5 text-body-sm text-warning">
          {motionLock}
        </p>
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {activeTab === "structure" && <ProjectStructurePanel />}
        {activeTab === "debug" && can("build.debug") && <BuildDebugMotorList inspection={inspection} />}
        {activeTab === "wizard" && can("build.edit") && (
          <ReadOnlyScope
            readOnly={motionLock !== null}
            keepMounted
            className="flex min-h-0 flex-1 flex-col"
          >
            <ConfigWizardPanel />
          </ReadOnlyScope>
        )}
        {activeTab === "rules" && <RulesPanel />}
      </div>
    </aside>
  );
};
