import { CircleAlert, HardDrive, Loader2, Menu, Play } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { useNavigate } from "react-router";
import { ConsolePanelControls } from "@/app/panel/console-panel-controls";
import { panel } from "@/app/panel/panel-events";
import { useAuth } from "@/app/auth/use-auth";
import { usePermissions } from "@/app/auth/permissions";
import { useConsoleDisplays } from "@/app/display/console-displays";
import { AppMenuPanel } from "@/app/components/ics/app-menu-panel";
import { useExternalSignals } from "../hooks/external-signals";
import { EmergencyStopButton } from "@/app/components/ics/emergency-stop-button";
import { ProjectCenterDialog } from "@/app/components/project-center";
import { NewProjectDialog } from "@/app/components/project-center/new-project-dialog";
import { CreateProjectBackupDialog } from "@/app/components/project-center/project-backup-dialogs";
import { cn } from "@/app/components/ui/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/app/components/ui/tooltip";
import {
  formatProjectHistoryAriaKeyshortcuts,
  formatProjectHistoryShortcutHint,
  resolveProjectHistoryShortcut,
} from "@/app/project/project-history-shortcuts";
import { useProject } from "@/app/project/use-project";
import { isCppAckFailed } from "@shared/csocket/ack";
import { downloadBlockedByMotionMessage } from "@shared/csocket/axis-info";
import { useAxisMotion, useSetupMotionLock } from "../hooks/axis-motion";
import { useConsoleMode } from "../hooks/use-console-mode";
import { useConsoleNav } from "../hooks/use-console-nav";
import { useActionBuilder } from "./action-builder/use-action-builder";
import { transitionEditPermission } from "./action-builder/channel-transition-draft";
import { usePlcRuntime } from "../hooks/plc-runtime-provider";
import { useProgram } from "../hooks/use-program";
import { useConfirmProjectLeave } from "../hooks/project-leave-guard-provider";
import { useSaveProject } from "../hooks/use-save-project";
import { writeConfigOperationLog } from "../hooks/write-operation-log";
import { ShowModeConfirmDialog } from "./show-mode-confirm/show-mode-confirm-dialog";
import { ProjectMismatchDialog } from "./system-status/project-mismatch-dialog";
import { HotStandbyDialog } from "./hot-standby/hot-standby-dialog";
import { OperationLogDialog } from "./operation-log/operation-log-dialog";
import { AssetManagementDialog } from "./asset-management/asset-management-dialog";
import { HotStandbyPill } from "./hot-standby/hot-standby-pill";
import { useHaWholePlcBlock } from "@/app/hot-standby/use-ha-whole-plc-block";
import { useConsoleLogin } from "./login-overlay/console-login-context";
import { PermissionsDialog } from "./permissions/permissions-dialog";
import { SystemSettingsDialog } from "./system-settings/system-settings-dialog";
import { DEFAULT_SETTINGS_NAV } from "./system-settings/system-settings-constants";
import type { SettingsNavId } from "./system-settings/system-settings-types";
import { useAlignmentChecklist } from "./drive-debug/alignment-checklist/alignment-checklist-provider";
import { AlignmentChecklistDialog } from "./drive-debug/alignment-checklist/alignment-checklist-dialog";
import { SystemStatusPopover } from "./system-status/system-status-popover";

type TopBarProps = {
  onStop: (alreadySent?: Promise<boolean>) => void;
  connected?: string;
};

const ghostBtn =
  "inline-flex h-10 items-center gap-2 rounded-md bg-transparent px-3 text-body-sm transition-colors hover:bg-muted";

const solidShowBtn =
  "inline-flex h-10 items-center gap-2 rounded-md px-3 text-body-sm font-medium transition-colors bg-show text-background hover:bg-show/90";

export const TopBar = ({
  onStop,
  connected = "24/24 Connected",
}: TopBarProps) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [settingsNav, setSettingsNav] = useState<SettingsNavId | null>(null);
  const [permissionsOpen, setPermissionsOpen] = useState(false);
  const [collabOpen, setCollabOpen] = useState(false);
  // 主备热备：下载是整台 PLC 的操作，备机上不能做，提示到主机上下载
  const haWholePlcBlock = useHaWholePlcBlock();
  const [operationLogOpen, setOperationLogOpen] = useState(false);
  const [assetOpen, setAssetOpen] = useState(false);
  const [projectCenterOpen, setProjectCenterOpen] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [saveAsOpen, setSaveAsOpen] = useState(false);
  const [backupOpen, setBackupOpen] = useState(false);
  const [confirmDirection, setConfirmDirection] = useState<"enter" | "exit">("enter");
  const { can, canAny, isAdmin } = usePermissions();
  const { views } = useConsoleDisplays();
  const signals = useExternalSignals();
  const { isAuthenticated } = useAuth();
  const { openSwitchUser, logoutInPlace, switchUserOpen } = useConsoleLogin();
  const navigate = useNavigate();
  const { mode, isLocked, enterShow, exitShow, lock } = useConsoleMode();
  const { allConfirmed: alignmentConfirmed, openDialog: openAlignmentDialog, dialogOpen: alignmentDialogOpen } =
    useAlignmentChecklist();
  const [alignmentGateMessage, setAlignmentGateMessage] = useState<string | null>(null);
  const {
    currentProject,
    isDirty,
    isSaving,
    autosaveStatus,
    saveProjectAs,
    closeProject,
    cancelRecoveryDiscardOnSwitch,
    importProject,
    exportProject,
    canUndo,
    canRedo,
    undoProjectConfiguration,
    redoProjectConfiguration,
  } = useProject();
  const { shouldShowMismatchDialog, markMismatchDialogConsumed, summary, sessions } = usePlcRuntime();
  // 下载只发给工程不匹配的主控，别的主控照常在跑
  const downloadTargets = summary.plcs.filter((plc) => plc.projectMismatch).map((plc) => plc.plcId);
  const downloadPlcInFlightRef = useRef(false);
  // 轴运动中：搭建不能撤销重做；下载按下时提示（主进程发送前还会再查一次 Info|axis）
  const { movingAxisIds } = useAxisMotion();
  const setupMotionLock = useSetupMotionLock();

  useEffect(() => {
    if (!alignmentDialogOpen) setAlignmentGateMessage(null);
  }, [alignmentDialogOpen]);
  const { program } = useProgram();
  const projectName = currentProject?.name ?? "未选择工程";
  const projectLabel = isDirty && currentProject ? `${projectName}*` : projectName;
  const isShow = mode === "show";
  const hardwareEnabled = useSyncExternalStore(panel.subscribeStatus, panel.hasConfiguredHardware);
  const calibrationAvailable = hardwareEnabled && isAuthenticated && !isLocked && !switchUserOpen;
  const sectionAvailable = settingsNav === "calibration" ? calibrationAvailable : !isShow;
  const settingsSection = sectionAvailable ? settingsNav : null;
  useEffect(() => {
    if (settingsNav !== null && settingsSection === null) setSettingsNav(null);
  }, [settingsNav, settingsSection]);
  const { activeNav } = useConsoleNav();
  const { canUndoEdit, canRedoEdit, handleUndoEdit, handleRedoEdit, channelTransitionDraft } = useActionBuilder();
  // 动作编辑页的撤销 / 重做走编辑器自己的记录，不碰搭建的工程历史
  const isActionEditor = activeNav === "sequences" && !isShow;
  // 撤销 / 重做跟着页面的编辑权限：动作页看动作编辑，其他页面的记录只有工程配置和规则
  const undoPermitted = isActionEditor
    ? can(transitionEditPermission(channelTransitionDraft))
    : canAny("build.edit", "build.rules") && setupMotionLock === null;
  const undoEnabled = undoPermitted && (isActionEditor ? canUndoEdit : !isShow && canUndo);
  const redoEnabled = undoPermitted && (isActionEditor ? canRedoEdit : !isShow && canRedo);
  const undoShortcutHint = formatProjectHistoryShortcutHint("undo");
  const redoShortcutHint = formatProjectHistoryShortcutHint("redo");
  const undoAriaKeyshortcuts = formatProjectHistoryAriaKeyshortcuts("undo");
  const redoAriaKeyshortcuts = formatProjectHistoryAriaKeyshortcuts("redo");

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const action = resolveProjectHistoryShortcut(event);
      if (!action) return;
      const enabled = action === "undo" ? undoEnabled : redoEnabled;
      if (!enabled) return;
      event.preventDefault();
      if (isActionEditor) {
        if (action === "undo") handleUndoEdit();
        else handleRedoEdit();
        return;
      }
      const result =
        action === "undo"
          ? undoProjectConfiguration()
          : redoProjectConfiguration();
      if (!result.ok) toast.error(result.reason);
    };
    const windows = views ? [window, views.workspace.view, views.panel.view] : [window];
    for (const view of windows) view.addEventListener("keydown", handleKeyDown);
    return () => { for (const view of windows) view.removeEventListener("keydown", handleKeyDown); };
  }, [
    views,
    handleRedoEdit,
    handleUndoEdit,
    isActionEditor,
    redoEnabled,
    redoProjectConfiguration,
    undoEnabled,
    undoProjectConfiguration,
  ]);

  // 原地退出：控制台不卸载，登录框盖在上面，设备照常运行
  const handleLogout = () => {
    setMenuOpen(false);
    void logoutInPlace();
  };

  const handleSaveProject = useSaveProject();
  const confirmProjectLeave = useConfirmProjectLeave();

  // 进了工程管理就能换工程：有没保存的修改先在这里问，进去后不再问
  const handleProjectManage = async (history = false) => {
    setMenuOpen(false);
    if (!(await confirmProjectLeave("manage"))) return;
    setShowHistory(history);
    setProjectCenterOpen(true);
  };

  const handleSaveProjectAs = () => {
    if (!can("project.files")) return;
    setSaveAsOpen(true);
  };

  const handleSaveAsConfirm = async (newName: string) => {
    try {
      await saveProjectAs(newName);
      writeConfigOperationLog("saveProjectAs", `工程另存为「${newName}」`);
      toast.success(`已另存为「${newName}」`);
    } catch (err) {
      writeConfigOperationLog("saveProjectAs", `工程另存为「${newName}」`, err);
      toast.error(err instanceof Error ? err.message : "另存为失败");
      throw err;
    }
  };

  const handleCloseProject = async () => {
    if (!(await confirmProjectLeave("close"))) return;
    try {
      await closeProject();
      navigate("/project-center", { replace: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "关闭失败");
    }
  };

  const handleDownloadPlcProject = async () => {
    if (downloadPlcInFlightRef.current || !can("build.plc")) return;
    if (downloadTargets.length === 0) {
      markMismatchDialogConsumed();
      toast.warning("主控离线，连上后再下载");
      return;
    }
    // 不在工程里的轴也算：可能是要下载的主控里原来那个工程的
    const moving = movingAxisIds.filter((id) => {
      const plcId = sessions.plcOf(id);
      return plcId === undefined || downloadTargets.includes(plcId);
    });
    if (moving.length > 0) {
      toast.warning(downloadBlockedByMotionMessage(moving.length));
      return;
    }
    downloadPlcInFlightRef.current = true;
    markMismatchDialogConsumed();
    try {
      const result = await window.csocketApi.downloadPlcProject(
        downloadTargets.map((deviceId) => ({ deviceId })),
      );
      if (isCppAckFailed(result)) {
        toast.error(result.message ?? "下载失败");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "下载失败");
    } finally {
      downloadPlcInFlightRef.current = false;
    }
  };

  const handleImportExport = async () => {
    const doImport = await window.toolAPI.confirm({
      title: "导入 / 导出",
      message: "导入工程？",
      detail: "确定 = 导入，取消 = 导出当前工程",
      confirmLabel: "导入",
      cancelLabel: "导出",
    });
    try {
      if (doImport) {
        await importProject();
        toast.success("工程已导入");
        return;
      }
      const filePath = await exportProject();
      if (filePath) toast.success(`已导出：${filePath}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : "操作失败";
      if (message.includes("取消")) return;
      toast.error(message);
    }
  };

  const handleUndo = () => {
    if (!undoEnabled) return;
    if (isActionEditor) {
      handleUndoEdit();
      return;
    }
    const result = undoProjectConfiguration();
    if (!result.ok) toast.error(result.reason);
  };

  const handleRedo = () => {
    if (!redoEnabled) return;
    if (isActionEditor) {
      handleRedoEdit();
      return;
    }
    const result = redoProjectConfiguration();
    if (!result.ok) toast.error(result.reason);
  };

  const hiddenMenuItems = new Set<string>();
  if (!can("project.save")) hiddenMenuItems.add("save");
  if (!can("project.save") || !currentProject) hiddenMenuItems.add("backup");
  if (!can("project.files")) hiddenMenuItems.add("save-as");
  if (!undoPermitted) {
    hiddenMenuItems.add("undo");
    hiddenMenuItems.add("redo");
  }
  if (!can("log.view")) hiddenMenuItems.add("log");
  if (!can("collab.manage")) hiddenMenuItems.add("collab");
  if (!isAdmin) hiddenMenuItems.add("permissions");
  if (isShow) hiddenMenuItems.add("system");
  if (isLocked) hiddenMenuItems.add("lock-screen");

  const requestEnterShow = () => {
    if (!alignmentConfirmed) {
      setAlignmentGateMessage("进入演出模式前必须完成全部物理对齐确认。");
      openAlignmentDialog();
      toast.warning("未完成物理对齐确认，无法进入演出模式");
      return;
    }
    setConfirmDirection("enter");
    setConfirmOpen(true);
  };
  const requestExitShow = () => {
    setConfirmDirection("exit");
    setConfirmOpen(true);
  };
  const handleConfirm = () => {
    if (confirmDirection === "enter") enterShow();
    else exitShow();
    setConfirmOpen(false);
  };

  let autosaveHint = "";
  if (autosaveStatus?.state === "saving") autosaveHint = "正在自动存档";
  if (autosaveStatus?.state === "saved") {
    autosaveHint = autosaveStatus.savedAt
      ? `最近自动存档 ${new Date(autosaveStatus.savedAt).toLocaleTimeString("zh-CN", { hour12: false })}`
      : "已自动存档";
  }
  if (autosaveStatus?.state === "error") {
    autosaveHint = autosaveStatus.error ? `自动存档失败：${autosaveStatus.error}` : "自动存档失败";
  }

  return (
    <>
      <header className="flex h-12 shrink-0 items-center justify-between bg-background px-4">
        <div className="flex min-w-0 items-center gap-2">
          <button
            data-guide="console-app-menu-trigger"
            type="button"
            aria-label="打开应用菜单"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((prev) => !prev)}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <Menu className="h-4 w-4" />
          </button>
          <span className="font-medium text-foreground">YZDITEC</span>
          <span className="mx-1 text-border">/</span>
          <span
            className="truncate text-body-md font-medium text-foreground"
            title={
              isSaving
                ? "正在保存…"
                : isDirty && currentProject
                  ? "有未保存的修改"
                  : undefined
            }
            aria-label={
              isSaving
                ? `${projectName}（保存中）`
                : isDirty && currentProject
                  ? `${projectName}（未保存）`
                  : projectName
            }
          >
            {projectLabel}
          </span>
          {isSaving && (
            <Loader2
              className="h-3.5 w-3.5 shrink-0 animate-spin text-primary"
              aria-hidden
            />
          )}
          {currentProject && autosaveHint && (
            <Tooltip>
              <TooltipTrigger asChild>
                <span role={autosaveStatus.state === "error" ? "status" : "img"} tabIndex={0} aria-label={autosaveHint}
                  className={cn("flex shrink-0 items-center gap-1 rounded-sm text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring",
                    autosaveStatus.state === "error" && "text-warning")}>
                  {autosaveStatus.state === "error" ? (
                    <><CircleAlert className="size-3.5" aria-hidden /><span className="text-body-sm">自动存档失败</span></>
                  ) : autosaveStatus.state === "saving" ? (
                    <Loader2 className="size-3.5 animate-spin" aria-hidden />
                  ) : (
                    <HardDrive className="size-3.5" aria-hidden />
                  )}
                </span>
              </TooltipTrigger>
              <TooltipContent side="bottom">{autosaveHint}</TooltipContent>
            </Tooltip>
          )}
        </div>

        {/* <div className="flex items-center gap-4">
          {!isShow ? (
            <button
              type="button"
              aria-label="演出模式"
              onClick={requestEnterShow}
              className={cn(ghostBtn, "text-show")}
            >
              <Play className="h-4 w-4 shrink-0" aria-hidden />
              <span>演出模式</span>
            </button>
          ) : (
            <button
              type="button"
              aria-label="退出演出模式"
              onClick={requestExitShow}
              className={solidShowBtn}
            >
              <Play className="h-4 w-4 shrink-0" aria-hidden />
              <span>退出演出模式</span>
            </button>
          )}
        </div> */}

        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2">
            <SystemStatusPopover />
            {hardwareEnabled && <ConsolePanelControls onStop={onStop} onShow={isShow ? requestExitShow : requestEnterShow}
              calibrationOpen={settingsSection === "calibration"}
              canUndo={undoEnabled} canRedo={redoEnabled} canSave={can("project.save") && !!currentProject} saving={isSaving}
              onUndo={handleUndo} onRedo={handleRedo} onSave={() => void handleSaveProject()} />}
            {downloadTargets.length > 0 && can("build.plc") ? (
              <button
                data-guide="console-download-configuration"
                type="button"
                aria-label="下载当前工程到主控"
                onClick={() => void handleDownloadPlcProject()}
                disabled={haWholePlcBlock !== null}
                title={haWholePlcBlock ?? undefined}
                className="inline-flex h-10 items-center rounded-md bg-primary px-3 text-body-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50"
              >
                下载
              </button>
            ) : null}
            <HotStandbyPill onOpen={() => setCollabOpen(true)} />
            {/* <AlignmentStatusPill /> */}
          </div>
          <EmergencyStopButton data-guide="console-emergency-stop" onClick={() => onStop()} />
        </div>
      </header>
      <AppMenuPanel
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        projectName={projectLabel}
        saveDisabled={isSaving}
        undoDisabled={!undoEnabled}
        redoDisabled={!redoEnabled}
        undoShortcutHint={undoShortcutHint}
        redoShortcutHint={redoShortcutHint}
        undoAriaKeyshortcuts={undoAriaKeyshortcuts}
        redoAriaKeyshortcuts={redoAriaKeyshortcuts}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onLogout={handleLogout}
        onProjectManage={() => void handleProjectManage()}
        onSaveProject={() => void handleSaveProject()}
        onProjectBackup={() => setBackupOpen(true)}
        onSaveProjectAs={() => void handleSaveProjectAs()}
        onVersionHistory={() => void handleProjectManage(true)}
        onImportExport={() => void handleImportExport()}
        onOperationLog={() => setOperationLogOpen(true)}
        onSignals={() => signals.setOpen(true)}
        onAssetManage={() => setAssetOpen(true)}
        onPermissionsConfig={() => setPermissionsOpen(true)}
        onCollabManage={() => setCollabOpen(true)}
        onSystemSettings={() => setSettingsNav(DEFAULT_SETTINGS_NAV)}
        onLockScreen={lock}
        onSwitchUser={openSwitchUser}
        hiddenItems={hiddenMenuItems}
      />
      <ShowModeConfirmDialog
        open={confirmOpen}
        direction={confirmDirection}
        programName={program.name}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={handleConfirm}
      />
      <ProjectMismatchDialog
        open={shouldShowMismatchDialog}
        canDownload={can("build.plc")}
        onCancel={markMismatchDialogConsumed}
        onCloseProject={() => void handleCloseProject()}
        onDownload={() => void handleDownloadPlcProject()}
      />
      <SystemSettingsDialog section={settingsSection} onSectionChange={setSettingsNav}
        calibrationAvailable={calibrationAvailable} showMode={isShow} />
      <PermissionsDialog open={permissionsOpen} onOpenChange={setPermissionsOpen} />
      <HotStandbyDialog open={collabOpen} onOpenChange={setCollabOpen} />
      <OperationLogDialog open={operationLogOpen} onOpenChange={setOperationLogOpen} />
      <AssetManagementDialog open={assetOpen && !isLocked} onOpenChange={setAssetOpen} />
      <ProjectCenterDialog
        open={projectCenterOpen}
        onOpenChange={(open) => {
          if (!open) cancelRecoveryDiscardOnSwitch();
          setProjectCenterOpen(open);
        }}
        focusHistory={showHistory}
      />
      {backupOpen && currentProject && <CreateProjectBackupDialog name={currentProject.folderName} onClose={() => setBackupOpen(false)} />}
      <NewProjectDialog
        open={saveAsOpen}
        onOpenChange={setSaveAsOpen}
        onCreate={handleSaveAsConfirm}
        title="另存为工程"
        submitLabel="另存为"
        defaultValue={`${currentProject?.name ?? "工程"}_副本`}
      />
      <AlignmentChecklistDialog gateMessage={alignmentGateMessage} />
    </>
  );
};
