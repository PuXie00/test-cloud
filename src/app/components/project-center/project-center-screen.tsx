import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { toast } from "sonner";
import { usePermissions } from "@/app/auth/permissions";
import { canOpenProject } from "@/app/project/project-compat";
import { ProjectIpcError } from "@/app/project/project-ipc";
import { RENAME_UNSAVED_REASON } from "@/app/project/project-provider";
import { useProject } from "@/app/project/use-project";
import type { ProjectVersionEntry } from "@/app/project/project-types";
import { NewProjectDialog } from "./new-project-dialog";
import { ProjectCardGrid } from "./project-card-grid";
import { ProjectCenterHeader } from "./project-center-header";
import { ProjectDetailSidebar } from "./project-detail-sidebar";
import { CreateProjectBackupDialog, RestoreProjectBackupDialog } from "./project-backup-dialogs";

type ProjectCenterScreenProps = {
  /** page = 独立路由页；overlay = Console 内全屏弹窗 */
  presentation?: "page" | "overlay";
  onDismiss?: () => void;
  focusHistory?: boolean;
};

export const ProjectCenterScreen = ({
  presentation = "page",
  onDismiss,
  focusHistory,
}: ProjectCenterScreenProps) => {
  const navigate = useNavigate();
  const location = useLocation();
  const isOverlay = presentation === "overlay";
  const {
    currentProject,
    filteredProjects,
    selectedProject,
    selectedProjectId,
    setSelectedProjectId,
    openProject,
    createProject,
    saveProjectAs,
    renameProject,
    isDirty,
    deleteProject,
    importProject,
    exportProject,
    pendingRecovery,
    refreshHistory,
    restoreVersion,
    restoreUnopenableVersion,
    loading,
    error,
    searchQuery,
    setSearchQuery,
  } = useProject();

  // 浏览、打开人人可用；新建 / 导入 / 导出 / 重命名 / 另存为 / 恢复要「工程文件管理」，删除要「删除工程」
  const { can } = usePermissions();
  const canManageFiles = can("project.files");
  const canDelete = can("project.delete");
  const [newDialogOpen, setNewDialogOpen] = useState(false);
  const [saveAsOpen, setSaveAsOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [opening, setOpening] = useState(false);
  const [backupTarget, setBackupTarget] = useState<string | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<{ name: string; entry: ProjectVersionEntry } | null>(null);
  const [historyBusy, setHistoryBusy] = useState(false);
  const startupRecoveryShown = useRef(false);

  useEffect(() => {
    if (isOverlay) return;
    if (loading && pendingRecovery) startupRecoveryShown.current = true;
    if (loading || pendingRecovery || !startupRecoveryShown.current) return;
    startupRecoveryShown.current = false;
    if (currentProject && !error) navigate("/console", { replace: true });
  }, [isOverlay, loading, pendingRecovery, currentProject, error, navigate]);

  useEffect(() => {
    if (currentProject) setSelectedProjectId(currentProject.id);
  }, [location.pathname, currentProject?.id, setSelectedProjectId]);

  useEffect(() => {
    if (filteredProjects.length === 0) return;
    const stillVisible = filteredProjects.some((p) => p.id === selectedProjectId);
    if (!stillVisible) setSelectedProjectId(filteredProjects[0].id);
  }, [searchQuery, filteredProjects, selectedProjectId, setSelectedProjectId]);

  useEffect(() => {
    if (!selectedProject?.folderName) return;
    void refreshHistory(selectedProject.folderName).catch(() => {
      // 列表历史失败不打断主流程
    });
  }, [selectedProject?.folderName, refreshHistory]);

  const handleBack = () => {
    if (isOverlay) {
      onDismiss?.();
      return;
    }
    navigate("/console", { replace: true });
  };

  const handleOpenProject = async () => {
    if (
      !selectedProject ||
      selectedProject.status === "archived" ||
      (!canOpenProject(selectedProject) && !selectedProject.canRecover) ||
      opening
    ) {
      return;
    }
    setOpening(true);
    try {
      await openProject(selectedProject.folderName);
      if (isOverlay) {
        onDismiss?.();
        return;
      }
      navigate("/console", { replace: true });
    } catch (err) {
      if (err instanceof ProjectIpcError && err.code === "CANCELLED") return;
      toast.error(err instanceof Error ? err.message : "打开工程失败");
    } finally {
      setOpening(false);
    }
  };

  const handleCreate = async (name: string) => {
    await createProject(name);
    toast.success(`已创建工程「${name}」`);
  };

  const handleImport = async () => {
    try {
      await importProject();
      toast.success("工程已导入");
    } catch (err) {
      const message = err instanceof Error ? err.message : "导入失败";
      if (message.includes("取消")) return;
      toast.error(message);
    }
  };

  const handleExport = async () => {
    if (!selectedProject) return;
    try {
      const filePath = await exportProject(selectedProject.folderName);
      if (filePath) toast.success(`已导出：${filePath}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : "导出失败";
      if (message.includes("取消")) return;
      toast.error(message);
    }
  };

  const selectedIsOpen = Boolean(
    selectedProject && currentProject?.folderName === selectedProject.folderName,
  );

  const handleDelete = async () => {
    if (!selectedProject || selectedIsOpen) return;
    const ok = await window.toolAPI.confirm({
      title: "删除工程",
      message: `确认删除工程「${selectedProject.name}」？`,
      detail: "此操作不可恢复。",
      danger: true,
    });
    if (!ok) return;
    try {
      await deleteProject(selectedProject.folderName);
      toast.success("工程已删除");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除失败");
    }
  };

  const handleRenameOpen = () => {
    if (selectedIsOpen && isDirty) toast.warning(RENAME_UNSAVED_REASON);
    else setRenameOpen(true);
  };

  /** 失败原因由弹窗显示，便于改完名字再试 */
  const handleRename = async (newName: string) => {
    if (!selectedProject || newName === selectedProject.folderName) return;
    await renameProject(selectedProject.folderName, newName);
    toast.success(`已重命名为「${newName}」`);
  };

  const handleSaveAs = async (newName: string) => {
    if (!selectedProject) return;
    try {
      if (currentProject?.folderName !== selectedProject.folderName) {
        await openProject(selectedProject.folderName);
      }
      await saveProjectAs(newName);
      toast.success(`已另存为「${newName}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "另存为失败");
      throw err;
    }
  };

  const handleRestore = async (entry: ProjectVersionEntry) => {
    if (!entry.historyId || !selectedProject || historyBusy) return;
    if (entry.kind === "manual") {
      setRestoreTarget({ name: selectedProject.folderName, entry });
      return;
    }
    const ok = await window.toolAPI.confirm({
      title: "恢复版本",
      message: `确认恢复到「${entry.version}」？`,
      detail: "当前配置将先自动备份。",
    });
    if (!ok) return;
    setHistoryBusy(true);
    try {
      if (!canOpenProject(selectedProject)) {
        // 版本过高、读不了的工程打不开，直接恢复成本软件能读的历史版本
        await restoreUnopenableVersion(selectedProject.folderName, entry.historyId);
      } else {
        if (currentProject?.folderName !== selectedProject.folderName) {
          await openProject(selectedProject.folderName);
        }
        await restoreVersion(entry.historyId);
      }
      toast.success(`已恢复版本「${entry.version}」`);
    } catch (err) {
      if (err instanceof ProjectIpcError && err.code === "CANCELLED") return;
      toast.error(err instanceof Error ? err.message : "恢复失败");
    } finally {
      setHistoryBusy(false);
    }
  };

  const showBack = isOverlay || !!currentProject;

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-background text-foreground">
      <ProjectCenterHeader
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        showBack={showBack}
        backLabel={isOverlay ? "关闭" : "返回控制台"}
        onBack={handleBack}
        onOpenFile={canManageFiles ? () => void handleImport() : undefined}
        onNewProject={canManageFiles ? () => setNewDialogOpen(true) : undefined}
      />

      {(loading || error) && (
        <div className="shrink-0 bg-muted px-6 py-2 text-center text-body-sm text-muted-foreground">
          {loading ? "正在加载本地工程…" : error}
        </div>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-hidden p-6">
          <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto">
            {!loading && filteredProjects.length === 0 ? (
              <p className="text-body-sm text-muted-foreground">
                {canManageFiles ? "暂无工程，请新建或导入" : "暂无工程"}
              </p>
            ) : (
              <ProjectCardGrid
                projects={filteredProjects}
                selectedId={selectedProject?.id ?? null}
                currentProjectFolderName={currentProject?.folderName ?? null}
                onSelect={setSelectedProjectId}
              />
            )}
          </div>
        </div>
        <ProjectDetailSidebar
          project={selectedProject}
          focusHistory={focusHistory}
          opening={opening}
          onOpen={() => void handleOpenProject()}
          onRename={canManageFiles ? handleRenameOpen : undefined}
          onSaveAs={canManageFiles ? () => setSaveAsOpen(true) : undefined}
          onExport={canManageFiles ? () => void handleExport() : undefined}
          onDelete={canDelete ? () => void handleDelete() : undefined}
          deleteDisabled={selectedIsOpen}
          onRestore={canManageFiles ? (entry) => void handleRestore(entry) : undefined}
          onBackup={can("project.save") && selectedProject ? () => setBackupTarget(selectedProject.folderName) : undefined}
          busy={historyBusy}
        />
      </div>

      <NewProjectDialog
        open={newDialogOpen}
        onOpenChange={setNewDialogOpen}
        onCreate={handleCreate}
      />
      {backupTarget && <CreateProjectBackupDialog name={backupTarget} onClose={() => setBackupTarget(null)} />}
      {restoreTarget && <RestoreProjectBackupDialog {...restoreTarget} onClose={() => setRestoreTarget(null)} />}
      <NewProjectDialog
        open={saveAsOpen}
        onOpenChange={setSaveAsOpen}
        onCreate={handleSaveAs}
        title="另存为副本"
        submitLabel="另存为"
      />
      <NewProjectDialog
        open={renameOpen}
        onOpenChange={setRenameOpen}
        onCreate={handleRename}
        title="重命名工程"
        submitLabel="保存"
        defaultValue={selectedProject?.name}
      />
    </div>
  );
};
