import { useEffect, type ReactNode } from "react";
import { PanelTopOpen } from "lucide-react";
import { useAuth } from "@/app/auth/use-auth";
import { usePermissions } from "@/app/auth/permissions";
import { TabBar } from "@/app/components/ics/tab-bar";
import { ConsoleDisplayPortal } from "@/app/display/console-displays";
import { useDisplayDocument } from "@/app/display/display-document";
import { ViewportSlot } from "../../3d/viewport-slot-context";
import { useConsoleMode } from "../../hooks/use-console-mode";
import { useControlLayout } from "../../hooks/use-control-layout";
import { RulesProvider } from "../../hooks/use-rules";
import { ActionEditActions, ActionManualControlTab } from "../action-builder/right-panel/action-manual-control-tab";
import { useActionBuilder } from "../action-builder/use-action-builder";
import { BuildDebugBar } from "../build-debug/build-debug-bar";
import { useBuildInspection } from "../build-debug/use-build-inspection";
import type { LeftNavId } from "../LeftSidebar";
import { useConsoleLogin } from "../login-overlay/console-login-context";
import { MonitorGrid } from "../monitor-grid/monitor-grid";
import { RightSidebar, type RightPanelTab } from "../RightSidebar";
import { ProjectStructurePanel } from "../right-sidebar/project-structure-panel";
import { PropertySection } from "../right-sidebar/property-panel";
import { DetailTab } from "../right-tab-panel/detail-tab/detail-tab";
import { LogTab } from "../right-tab-panel/log-tab/log-tab";
import { ManualControlTab } from "../right-tab-panel/manual-control-tab/manual-control-tab";
import { ActionWorkspace } from "./action-workspace";
import { BuildEditActions } from "./build-edit-actions";
import { ControlWorkspace } from "./control-workspace";

/** 两块业务屏直接展示工作区。锁屏或切换用户时，与主屏同时拦住操作。 */
const AuxiliaryScreen = ({ role, children }: { role: "workspace" | "panel"; children: ReactNode }) => {
  const { isAuthenticated } = useAuth();
  const { switchUserOpen } = useConsoleLogin();
  const { isLocked } = useConsoleMode();
  const doc = useDisplayDocument();
  const blocked = isLocked || !isAuthenticated || switchUserOpen;
  useEffect(() => {
    if (!blocked) return;
    const blockBackgroundShortcut = (event: KeyboardEvent) => {
      if (event.key === "Tab") return;
      event.stopImmediatePropagation();
    };
    doc.defaultView?.addEventListener("keydown", blockBackgroundShortcut, true);
    return () => doc.defaultView?.removeEventListener("keydown", blockBackgroundShortcut, true);
  }, [doc, blocked]);
  return (
    <div data-console-screen={role} className="relative flex h-screen w-full min-w-0 flex-col overflow-hidden bg-background text-body-md text-foreground">
      <main ref={(element) => { if (element) element.inert = blocked; }} aria-hidden={blocked || undefined} className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {children}
      </main>
      {blocked && (
        <div className="absolute inset-0 z-50 grid place-items-center bg-background text-center" role="status">
          {isLocked ? "已锁屏，请在左屏解锁" : "请在左屏登录"}
        </div>
      )}
    </div>
  );
};

type Props = {
  activeNav: LeftNavId;
  isShow: boolean;
  devicesTab: RightPanelTab;
  onDevicesTabChange: (tab: RightPanelTab) => void;
};

const CONTROL_TABS = [{ id: "manual", label: "手控" }, { id: "detail", label: "详情" }] as const;

const StageMonitoring = ({ isControl }: { isControl: boolean }) => {
  const { monitorPanelVisible } = useControlLayout();
  return (
    <>
      {(!isControl || monitorPanelVisible) && <MonitorGrid className="min-h-0 flex-[3]" />}
      {isControl && (
        <section aria-label="运行日志" className="min-h-0 flex-[2] overflow-hidden rounded-lg bg-card"><LogTab /></section>
      )}
    </>
  );
};

const StageScreen = ({ view }: { view: LeftNavId }) => (
  <section data-console-screen="stage" aria-label="舞台工作区" className="flex min-h-0 min-w-0 flex-1 gap-1">
    <div className={`flex w-[38%] min-w-0 flex-col gap-1 overflow-hidden ${view === "devices" ? "order-last" : ""}`}>
      {view === "devices" ? <ProjectStructurePanel treeOnly /> : <StageMonitoring isControl={view === "control"} />}
    </div>
    <ViewportSlot />
  </section>
);

const PerformancePanel = ({ action, isShow }: { action: boolean; isShow: boolean }) => {
  const { canAny } = usePermissions();
  const canManual = !isShow && canAny("control.manual", "control.device", "control.couple");
  const { activeRightTab, setActiveRightTab } = useControlLayout();
  const { liveMode, setLiveMode } = useActionBuilder();
  const active = canManual && (action ? liveMode : activeRightTab !== "detail") ? "manual" : "detail";
  return (
    <>
      <TabBar tabs={canManual ? CONTROL_TABS : CONTROL_TABS.filter(({ id }) => id !== "manual")}
        active={active} onChange={(tab) => action ? setLiveMode(tab === "manual") : setActiveRightTab(tab)} />
      <div className="min-h-0 flex-1 bg-card">
        {canManual && !action && <ManualControlTab background={active === "detail"} />}
        {active === "detail" ? <DetailTab />
          : action && <ActionManualControlTab mainActions={<ActionEditActions />} />}
      </div>
    </>
  );
};

/** 工程操作常驻下屏，只有右屏展示调试目标时才挂载实轴控制。 */
const BuildOperationPanel = ({ devicesTab, onDevicesTabChange }: Pick<Props, "devicesTab" | "onDevicesTabChange">) => {
  const canDebug = usePermissions().can("build.debug");
  if (canDebug && devicesTab === "debug") {
    return <BuildDebugBar layout="panel" mainActions={<BuildEditActions />} />;
  }
  return (
    <div className="min-h-0 flex-1 space-y-3 bg-card px-3 py-1">
      <BuildEditActions />
      {canDebug ? (
        <button type="button" onClick={() => onDevicesTabChange("debug")}
          className="flex h-11 w-full items-center justify-center gap-2 rounded-sm bg-primary text-body-md text-primary-foreground">
          <PanelTopOpen className="size-4" aria-hidden />打开右屏调试列表
        </button>
      ) : <p className="text-body-sm text-muted-foreground">当前账号无实轴调试权限</p>}
    </div>
  );
};

const BuildScreen = ({ devicesTab, onDevicesTabChange }: Pick<Props, "devicesTab" | "onDevicesTabChange">) => {
  const { can } = usePermissions();
  const inspection = useBuildInspection();
  const effectiveTab = devicesTab === "structure" ? can("build.debug") ? "debug" : can("build.edit") ? "wizard" : "rules" : devicesTab;
  return (
    <>
      <ConsoleDisplayPortal role="workspace">
        <AuxiliaryScreen role="workspace">
          <div className="flex min-h-0 min-w-0 flex-1 gap-1">
            <PropertySection />
            <RulesProvider>
              <RightSidebar activeTab={effectiveTab} onTabChange={onDevicesTabChange} inspection={inspection} />
            </RulesProvider>
          </div>
        </AuxiliaryScreen>
      </ConsoleDisplayPortal>
      <ConsoleDisplayPortal role="panel">
        <AuxiliaryScreen role="panel">
          <BuildOperationPanel devicesTab={effectiveTab} onDevicesTabChange={onDevicesTabChange} />
        </AuxiliaryScreen>
      </ConsoleDisplayPortal>
    </>
  );
};

export const TripleConsoleContent = ({ activeNav, isShow, devicesTab, onDevicesTabChange }: Props) => {
  return (
    <>
      <StageScreen view={activeNav} />
      {activeNav === "devices" ? <BuildScreen devicesTab={devicesTab} onDevicesTabChange={onDevicesTabChange} /> : (
        <>
          <ConsoleDisplayPortal role="workspace">
            <AuxiliaryScreen role="workspace">
              {activeNav === "sequences" ? <ActionWorkspace /> : <ControlWorkspace />}
            </AuxiliaryScreen>
          </ConsoleDisplayPortal>
          <ConsoleDisplayPortal role="panel">
            <AuxiliaryScreen role="panel">
              <PerformancePanel action={activeNav === "sequences"} isShow={isShow} />
            </AuxiliaryScreen>
          </ConsoleDisplayPortal>
        </>
      )}
    </>
  );
};
