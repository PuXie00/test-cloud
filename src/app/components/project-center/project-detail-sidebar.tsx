import { ArchiveRestore, Copy, Download, History, Loader2, PackagePlus, Pencil, Play, Trash2 } from "lucide-react";
import { useEffect, useRef } from "react";
import { canOpenProject, formatVersionLabel } from "@/app/project/project-compat";
import type { ProjectRecord, ProjectVersionEntry } from "@/app/project/project-types";

type ProjectDetailSidebarProps = {
  project: ProjectRecord | null;
  opening?: boolean;
  onOpen: () => void;
  /** 下面几项没有对应权限时不传，按钮不显示 */
  onRename?: () => void;
  onSaveAs?: () => void;
  onExport?: () => void;
  onDelete?: () => void;
  /** 当前打开的工程不可删，按钮保留并说明原因 */
  deleteDisabled?: boolean;
  onRestore?: (entry: ProjectVersionEntry) => void;
  onBackup?: () => void;
  busy?: boolean;
  focusHistory?: boolean;
};

const ghostAction =
  "flex h-10 w-full items-center justify-center gap-2 rounded-md border border-border bg-transparent text-body-sm text-foreground transition-colors hover:bg-muted";

export const ProjectDetailSidebar = ({
  project,
  opening = false,
  onOpen,
  onRename,
  onSaveAs,
  onExport,
  onDelete,
  deleteDisabled = false,
  onRestore,
  onBackup,
  busy = false,
  focusHistory = false,
}: ProjectDetailSidebarProps) => {
  const historyHeading = useRef<HTMLHeadingElement>(null);
  const hasProject = project !== null;
  useEffect(() => {
    if (focusHistory && hasProject) historyHeading.current?.focus();
  }, [focusHistory, hasProject]);

  if (!project) {
    return (
      <aside className="flex w-[300px] shrink-0 flex-col overflow-y-auto border-l border-border bg-muted/30 p-6">
        <p className="text-body-sm text-muted-foreground">请选择左侧工程卡片查看详情</p>
      </aside>
    );
  }

  // 版本过高、读不了的工程不能打开 / 另存为；导出、删除、恢复历史版本照常
  const openable = canOpenProject(project);
  const needsRecovery = !openable && project.canRecover;

  return (
    <aside className="custom-scrollbar flex w-[300px] shrink-0 flex-col gap-5 overflow-y-auto border-l border-border bg-muted/30 p-6">
      <div>
        <p className="text-label-caps text-muted-foreground">工程详情</p>
        <div className="mt-1 flex items-start gap-1">
          <h2 className="min-w-0 flex-1 break-words py-2 text-heading-lg font-semibold text-primary">{project.name}</h2>
          {onRename && openable ? (
            <button type="button" aria-label="重命名工程" title="重命名工程" disabled={busy || opening}
              onClick={onRename} className="grid size-10 shrink-0 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40">
              <Pencil className="size-4" aria-hidden />
            </button>
          ) : null}
        </div>
      </div>

      <dl className="flex flex-col gap-2 text-body-sm">
        <div className="flex justify-between gap-2">
          <dt className="text-muted-foreground">工程格式</dt>
          <dd className="font-mono text-foreground">{formatVersionLabel(project)}</dd>
        </div>
        <div className="flex justify-between gap-2">
          <dt className="text-muted-foreground">创建日期</dt>
          <dd className="text-foreground">{project.createdAt}</dd>
        </div>
        <div className="flex justify-between gap-2">
          <dt className="text-muted-foreground">修改日期</dt>
          <dd className="text-foreground">{project.modifiedAt}</dd>
        </div>
        <div className="flex justify-between gap-2">
          <dt className="text-muted-foreground">作者</dt>
          <dd className="text-foreground">{project.author}</dd>
        </div>
      </dl>

      <div className="flex flex-col gap-1 text-body-sm text-muted-foreground">
        <span>受控物体 {project.controlledObjectCount}</span>
        <span>设备 {project.deviceCount}</span>
      </div>

      {project.compatMessage ? (
        <p
          className={
            openable
              ? "rounded-md bg-card px-3 py-2 text-body-sm text-muted-foreground"
              : "rounded-md bg-warning-surface px-3 py-2 text-body-sm text-warning"
          }
        >
          {project.compatMessage}
          {!openable && !needsRecovery ? "。可以从下面的版本历史恢复成本软件能读的版本。" : null}
        </p>
      ) : null}

      <div className="flex flex-col gap-2">
        <button
          data-guide="project-center-open"
          type="button"
          onClick={onOpen}
          disabled={project.status === "archived" || opening || busy || (!openable && !needsRecovery)}
          className="flex h-11 w-full items-center justify-center gap-2 rounded-md bg-primary font-semibold text-primary-foreground hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {opening ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          ) : needsRecovery ? (
            <ArchiveRestore className="h-4 w-4" aria-hidden />
          ) : (
            <Play className="h-4 w-4" aria-hidden />
          )}
          {opening ? "正在打开…" : needsRecovery ? "恢复工程" : "打开工程"}
        </button>
        {onSaveAs && openable ? (
          <button type="button" className={ghostAction} disabled={busy || opening} onClick={onSaveAs}>
            <Copy className="h-4 w-4" aria-hidden />
            另存为副本
          </button>
        ) : null}
        {onExport ? (
          <button type="button" className={ghostAction} disabled={busy || opening} onClick={onExport}>
            <Download className="h-4 w-4" aria-hidden />
            导出
          </button>
        ) : null}
        {onDelete ? (
          <button
            data-guide="project-center-delete"
            type="button"
            disabled={deleteDisabled || busy || opening}
            title={deleteDisabled ? "当前打开的工程不能删除" : undefined}
            className="flex h-10 w-full items-center justify-center gap-2 rounded-md border border-border bg-transparent text-body-sm text-destructive hover:bg-destructive/10 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
            onClick={() => {
              if (deleteDisabled) return;
              onDelete();
            }}
          >
            <Trash2 className="h-4 w-4" aria-hidden />
            删除工程
          </button>
        ) : null}
      </div>

      <div>
        <div className="mb-2 flex items-center gap-2 text-label-caps text-muted-foreground">
          <History className="h-4 w-4" aria-hidden />
          <h3 ref={historyHeading} tabIndex={-1}>版本历史</h3>
          {onBackup && openable && (
            <button type="button" aria-label="手动备份" title="手动备份" disabled={busy || opening}
              onClick={onBackup} className="ml-auto grid size-8 place-items-center rounded text-primary hover:bg-accent disabled:opacity-40">
              <PackagePlus className="size-4" aria-hidden />
            </button>
          )}
        </div>
        {project.versionHistory.length === 0 ? (
          <p className="text-body-sm text-muted-foreground">暂无备份版本</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {project.versionHistory.map((entry) => (
              <li
                key={entry.historyId ?? entry.version}
                className="flex items-center justify-between rounded-md bg-card/80 px-3 py-2 font-mono text-mono-sm text-foreground"
              >
                <div className="min-w-0 flex-1">
                  <div className="break-words text-body-sm">{entry.version}</div>
                  <div className="mt-0.5 text-mono-sm tabular-nums text-muted-foreground">
                    {entry.date}{entry.draftCount ? ` · ${entry.draftCount} 个草稿` : ""}
                  </div>
                </div>
                {onRestore ? (
                  <button
                    type="button"
                    className="grid size-8 shrink-0 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
                    disabled={!entry.historyId || busy || opening}
                    onClick={() => onRestore(entry)}
                    aria-label={`恢复 ${entry.version}`}
                    title="恢复此版本"
                  >
                    <ArchiveRestore className="size-4" aria-hidden />
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
};
