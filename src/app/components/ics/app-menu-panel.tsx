import {
  PackagePlus,
  Boxes,
  CircleHelp,
  Copy,
  FolderOpen,
  Globe,
  History,
  LockKeyhole,
  LogOut,
  Radio,
  Redo2,
  Save,
  ScrollText,
  Settings,
  Undo2,
  UserCog,
  UserRound,
  Zap,
} from "lucide-react";
import type { ElementType } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Dialog, DialogOverlay, DialogPortal } from "../ui/dialog";
import { cn } from "../ui/utils";

type MenuItem = {
  id: string;
  label: string;
  icon: ElementType;
  shortcut?: string;
};

type MenuSection = {
  items: MenuItem[];
};

const MENU_SECTIONS: MenuSection[] = [
  {
    items: [
      { id: "project", label: "工程管理", icon: FolderOpen },
      { id: "save", label: "保存工程", icon: Save },
      { id: "backup", label: "手动备份", icon: PackagePlus },
      { id: "save-as", label: "工程另存为", icon: Copy },
      { id: "history", label: "版本历史", icon: History },
    ],
  },
  {
    items: [
      { id: "undo", label: "撤销", icon: Undo2 },
      { id: "redo", label: "重做", icon: Redo2 },
    ],
  },
  {
    items: [
      { id: "log", label: "操作日志与回放", icon: ScrollText },
      { id: "assets", label: "设备资产管理", icon: Boxes },
      { id: "signals", label: "外部信号配置", icon: Radio },
      { id: "collab", label: "主备热备", icon: Globe },
      { id: "rules", label: "规则编辑器", icon: Zap },
      { id: "permissions", label: "用户与权限", icon: UserCog },
    ],
  },
  {
    items: [
      { id: "lock-screen", label: "锁屏", icon: LockKeyhole },
      { id: "system", label: "系统设置", icon: Settings },
      { id: "help", label: "帮助", icon: CircleHelp },
    ],
  },
  {
    items: [
      { id: "switch-user", label: "切换用户", icon: UserRound },
      { id: "logout", label: "退出登录", icon: LogOut },
    ],
  },
];

type AppMenuPanelProps = {
  open: boolean;
  onClose: () => void;
  projectName?: string;
  /** 保存进行中时禁用「保存工程」 */
  saveDisabled?: boolean;
  undoDisabled?: boolean;
  redoDisabled?: boolean;
  undoShortcutHint?: string;
  redoShortcutHint?: string;
  undoAriaKeyshortcuts?: string;
  redoAriaKeyshortcuts?: string;
  onUndo?: () => void;
  onRedo?: () => void;
  onLogout?: () => void;
  onProjectManage?: () => void;
  onSaveProject?: () => void;
  onProjectBackup?: () => void;
  onSaveProjectAs?: () => void;
  onVersionHistory?: () => void;
  onImportExport?: () => void;
  onOperationLog?: () => void;
  onSignals?: () => void;
  onAssetManage?: () => void;
  onPermissionsConfig?: () => void;
  onCollabManage?: () => void;
  onSystemSettings?: () => void;
  onLockScreen?: () => void;
  onSwitchUser?: () => void;
  /** 不显示的菜单项（没有权限、演出模式、已锁屏等） */
  hiddenItems?: ReadonlySet<string>;
};

export const AppMenuPanel = ({
  open,
  onClose,
  projectName = "未选择工程",
  saveDisabled = false,
  undoDisabled = true,
  redoDisabled = true,
  undoShortcutHint,
  redoShortcutHint,
  undoAriaKeyshortcuts,
  redoAriaKeyshortcuts,
  onUndo,
  onRedo,
  onLogout,
  onProjectManage,
  onSaveProject,
  onProjectBackup,
  onSaveProjectAs,
  onVersionHistory,
  onImportExport,
  onOperationLog,
  onSignals,
  onAssetManage,
  onPermissionsConfig,
  onCollabManage,
  onSystemSettings,
  onLockScreen,
  onSwitchUser,
  hiddenItems,
}: AppMenuPanelProps) => {
  if (!open) return null;

  const visibleSections = MENU_SECTIONS.map((section) =>
    section.items.filter((item) => !hiddenItems?.has(item.id)),
  ).filter((items) => items.length > 0);

  const resolveItem = (item: MenuItem): MenuItem => {
    if (item.id === "undo") {
      return {
        ...item,
        shortcut: undoShortcutHint,
      };
    }
    if (item.id === "redo") {
      return {
        ...item,
        shortcut: redoShortcutHint,
      };
    }
    return item;
  };

  const handleItem = (id: string) => {
    if (id === "save" && saveDisabled) return;
    if (id === "undo" && undoDisabled) return;
    if (id === "redo" && redoDisabled) return;
    switch (id) {
      case "logout":
        onLogout?.();
        onClose();
        return;
      case "project":
        onProjectManage?.();
        onClose();
        return;
      case "save":
        onSaveProject?.();
        onClose();
        return;
      case "save-as":
        onSaveProjectAs?.();
        onClose();
        return;
      case "backup":
        onProjectBackup?.();
        onClose();
        return;
      case "undo":
        onUndo?.();
        onClose();
        return;
      case "redo":
        onRedo?.();
        onClose();
        return;
      case "history":
        onVersionHistory?.();
        onClose();
        return;
      case "import-export":
        onImportExport?.();
        onClose();
        return;
      case "signals":
        onSignals?.();
        onClose();
        return;
      case "log":
        onOperationLog?.();
        onClose();
        return;
      case "assets":
        onAssetManage?.();
        onClose();
        return;
      case "permissions":
        onPermissionsConfig?.();
        onClose();
        return;
      case "collab":
        onCollabManage?.();
        onClose();
        return;
      case "system":
        onSystemSettings?.();
        onClose();
        return;
      case "lock-screen":
        onLockScreen?.();
        onClose();
        return;
      case "switch-user":
        onClose();
        onSwitchUser?.();
        return;
      default:
        return;
    }
  };

  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogPortal>
        <DialogOverlay asChild className="z-40 bg-black/40">
          <button type="button" aria-label="关闭菜单" onClick={onClose} />
        </DialogOverlay>
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onInteractOutside={(event) => event.preventDefault()}
          className="fixed bottom-6 left-0 top-12 z-50 w-60"
        >
          <DialogPrimitive.Title className="sr-only">应用菜单</DialogPrimitive.Title>
          <nav
            aria-label="应用菜单"
            className="flex h-full flex-col border-r border-border bg-background shadow-[0_4px_24px_rgba(0,0,0,0.4)]"
          >
            <div className="border-b border-border px-3 py-2">
              <p className="truncate text-label-caps text-muted-foreground">当前工程</p>
              <p className="truncate text-body-sm text-foreground">{projectName}</p>
            </div>
            <div className="custom-scrollbar flex-1 overflow-y-auto py-1">
              {visibleSections.map((items, sectionIndex) => (
                <div key={items[0].id}>
                  {sectionIndex > 0 && <div className="mx-3 my-1 border-t border-border" role="separator" />}
                  <ul>
                    {items.map((item, itemIndex) => {
                      const resolved = resolveItem(item);
                      const Icon = resolved.icon;
                      const isEven = itemIndex % 2 === 0;
                      const disabled =
                        (resolved.id === "save" && saveDisabled) ||
                        (resolved.id === "undo" && undoDisabled) ||
                        (resolved.id === "redo" && redoDisabled);
                      const visibleLabel =
                        resolved.id === "save" && saveDisabled
                          ? "保存中…" : resolved.label;
                      return (
                        <li key={resolved.id}>
                          <button
                            data-guide={resolved.id === "save" ? "console-app-menu-save" : undefined}
                            type="button"
                            disabled={disabled}
                            aria-disabled={disabled || undefined}
                            aria-label={item.label}
                            title={item.label}
                            className={cn(
                              "flex w-full items-center gap-2.5 px-3 py-2 text-left text-body-sm transition-colors hover:bg-accent",
                              isEven ? "bg-background" : "bg-card/50",
                              disabled && "cursor-not-allowed opacity-50 hover:bg-transparent",
                            )}
                            onClick={() => handleItem(resolved.id)}
                          >
                            <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                            <span className="min-w-0 flex-1 truncate text-foreground">{visibleLabel}</span>
                            {resolved.shortcut ? (
                              <span className="shrink-0 font-mono text-mono-sm tabular-nums text-muted-foreground">
                                {resolved.shortcut}
                              </span>
                            ) : null}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
          </nav>
        </DialogPrimitive.Content>
      </DialogPortal>
    </Dialog>
  );
};
