import { useEffect, useState, type ReactNode } from "react";
import { PanelBottom } from "lucide-react";
import { useAuth } from "@/app/auth/use-auth";
import { usePermissions } from "@/app/auth/permissions";
import { TabBar } from "@/app/components/ics/tab-bar";
import { ConsoleDisplayPortal } from "@/app/display/console-displays";
import { useDisplayDocument } from "@/app/display/display-document";
import { ViewportSlot } from "../../3d/viewport-slot-context";
import { useConsoleMode } from "../../hooks/use-console-mode";
import { useControlLayout } from "../../hooks/use-control-layout";
import { useProjectStore } from "../../hooks/use-project-store";
import { RulesProvider } from "../../hooks/use-rules";
import { useSelection } from "../../hooks/use-selection";
import { ActionManualControlTab } from "../action-builder/right-panel/action-manual-control-tab";
import { useActionBuilder } from "../action-builder/use-action-builder";
import type { LeftNavId } from "../LeftSidebar";
import { useConsoleLogin } from "../login-overlay/console-login-context";
import { MonitorGrid } from "../monitor-grid/monitor-grid";
import { RightSidebar, type RightPanelTab } from "../RightSidebar";
import { ProjectStructurePanel } from "../right-sidebar/project-structure-panel";
import { PropertySection } from "../right-sidebar/property-panel";
import { DetailTab } from "../right-tab-panel/detail-tab/detail-tab";
import { LogTab } from "../right-tab-panel/log-tab/log-tab";
import { ManualControlPanel } from "../right-tab-panel/manual-control-tab/manual-control-panel";
import { ManualControlTab } from "../right-tab-panel/manual-control-tab/manual-control-tab";
import { ActionWorkspace } from "./action-workspace";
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
const SETUP_TABS = [{ id: "object", label: "物体" }, { id: "motor", label: "轴" }, { id: "manual", label: "手控" }] as const;
type SetupTab = typeof SETUP_TABS[number]["id"];

const StageScreen = ({ view }: { view: LeftNavId }) => (
  <section data-console-screen="stage" aria-label="舞台工作区" className="flex min-h-0 min-w-0 flex-1 gap-1">
    <div className="flex w-[38%] min-w-0 flex-col gap-1 overflow-hidden">
      {view === "devices" ? <ProjectStructurePanel treeOnly /> : <>
        <MonitorGrid className="min-h-0 flex-[3]" />
        {view === "control" && (
          <section aria-label="运行日志" className="min-h-0 flex-[2] overflow-hidden rounded-lg bg-card"><LogTab /></section>
        )}
      </>}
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
        {active === "detail" ? <DetailTab /> : action ? <ActionManualControlTab /> : <ManualControlTab />}
      </div>
    </>
  );
};

const BuildScreen = ({ devicesTab, onDevicesTabChange }: Pick<Props, "devicesTab" | "onDevicesTabChange">) => {
  const { can, canAny } = usePermissions();
  const canManual = canAny("control.manual", "control.device", "control.couple");
  const { findMotor, getObjectMotors } = useProjectStore();
  const { selectedId, multiSelectedIds, multiSelectedMotorIds, objectSelectGeneration,
    treeFocus, select, setTreeFocus, replaceMotorSelection } = useSelection();
  const axisId = multiSelectedMotorIds.at(-1) ?? (treeFocus?.kind === "motor" ? treeFocus.id : null);
  const ownerId = selectedId ?? (axisId != null ? findMotor(axisId)?.controlledObjectId : null);
  const manualIds = multiSelectedIds.length ? multiSelectedIds : ownerId != null ? [ownerId] : [];
  const selectionTab = axisId != null ? "motor" : "object";
  const [tab, setTab] = useState<SetupTab>(selectionTab);
  const [selectionKey, setSelectionKey] = useState("");
  const currentKey = [treeFocus?.kind, treeFocus?.id, axisId, selectedId, objectSelectGeneration].join("/");
  if (selectionKey !== currentKey) {
    setSelectionKey(currentKey);
    setTab(selectionTab);
  }
  const inspectMotor = (id: number) => {
    replaceMotorSelection([id]);
    setTreeFocus({ kind: "motor", id });
    setTab("motor");
  };
  const switchTab = (next: SetupTab) => {
    if (next === "object" && selectionTab === "motor" && ownerId != null) {
      select(ownerId);
      setTreeFocus({ kind: "controlled-object", id: ownerId });
    }
    if (next === "motor" && selectionTab !== "motor" && ownerId != null) {
      const first = getObjectMotors(ownerId)[0];
      if (first) inspectMotor(first.id);
    }
    setTab(next);
  };
  const effectiveTab = devicesTab === "structure" ? can("build.debug") ? "debug" : can("build.edit") ? "wizard" : "rules" : devicesTab;
  const visibleTab = tab === "manual" && !canManual ? selectionTab : tab;
  return (
    <>
      <ConsoleDisplayPortal role="workspace">
        <AuxiliaryScreen role="workspace">
          <div className="flex min-h-0 min-w-0 flex-1 gap-1">
            <RulesProvider>
              <RightSidebar expanded activeTab={effectiveTab} onTabChange={onDevicesTabChange} onInspectMotor={inspectMotor} />
            </RulesProvider>
            {canManual && <section className="flex w-[28%] min-w-60 flex-col overflow-hidden rounded-md bg-card">
              <button type="button" className="flex h-11 items-center justify-between gap-2 bg-muted px-3 text-heading-md"
                onClick={() => setTab("manual")} aria-label="在下屏查看手动控制">
                手动控制 <PanelBottom className="size-4" aria-hidden />
              </button>
              <div className="min-h-0 flex-1"><ManualControlPanel objectIds={manualIds} statusOnly /></div>
            </section>}
          </div>
        </AuxiliaryScreen>
      </ConsoleDisplayPortal>
      <ConsoleDisplayPortal role="panel">
        <AuxiliaryScreen role="panel">
          <TabBar tabs={canManual ? SETUP_TABS : SETUP_TABS.filter(({ id }) => id !== "manual")} active={visibleTab} onChange={switchTab} />
          <div className="min-h-0 flex-1">
            {visibleTab === "manual" ? <ManualControlPanel objectIds={manualIds} showCurrentValues />
              : visibleTab === selectionTab ? <PropertySection className="w-full max-w-none" />
              : <p className="p-3 text-body-sm text-muted-foreground">{visibleTab === "motor" ? "请选择电机" : "请选择受控物体"}</p>}
          </div>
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
