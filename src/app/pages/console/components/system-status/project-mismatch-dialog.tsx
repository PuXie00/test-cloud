import * as AlertDialogPrimitive from "@radix-ui/react-alert-dialog";
import { AlertDialog, AlertDialogOverlay, AlertDialogPortal } from "@/app/components/ui/alert-dialog";

type ProjectMismatchDialogProps = {
  open: boolean;
  onCancel: () => void;
  onCloseProject: () => void;
  onDownload: () => void;
  /** 没有「主控操作」权限时不给下载 */
  canDownload?: boolean;
};

export const ProjectMismatchDialog = ({
  open,
  onCancel,
  onCloseProject,
  onDownload,
  canDownload = true,
}: ProjectMismatchDialogProps) => {
  if (!open) return null;
  return (
    <AlertDialog open onOpenChange={(next) => { if (!next) onCancel(); }}>
      <AlertDialogPortal>
        <AlertDialogOverlay className="z-40 bg-background/80 backdrop-blur-sm" />
        <AlertDialogPrimitive.Content className="fixed left-1/2 top-1/2 z-40 w-[420px] -translate-x-1/2 -translate-y-1/2 rounded-md border border-border bg-card p-5 shadow-[0_4px_24px_rgba(0,0,0,0.4)]">
          <AlertDialogPrimitive.Title className="text-heading-md font-semibold text-foreground">工程不匹配</AlertDialogPrimitive.Title>
          <AlertDialogPrimitive.Description className="mt-2 text-body-sm text-muted-foreground">
            {canDownload
              ? "主控的工程与当前工程不匹配，是否下载当前工程到主控？"
              : "主控的工程与当前工程不匹配。当前用户没有下载权限，请找有「主控操作」权限的用户下载。"}
          </AlertDialogPrimitive.Description>
          <div className="mt-5 flex justify-end gap-2">
            <AlertDialogPrimitive.Cancel
              type="button"
              aria-label="取消"
              className="h-10 rounded-sm border border-border bg-background px-4 text-body-md text-foreground hover:bg-muted"
            >
              取消
            </AlertDialogPrimitive.Cancel>
            <button
              type="button"
              onClick={onCloseProject}
              className="h-10 rounded-sm border border-border bg-background px-4 text-body-md text-foreground hover:bg-muted"
            >
              关闭工程
            </button>
            {canDownload ? (
              <button
                type="button"
                onClick={onDownload}
                className="h-10 rounded-sm bg-primary px-4 font-semibold text-primary-foreground hover:bg-primary/90"
              >
                下载
              </button>
            ) : null}
          </div>
        </AlertDialogPrimitive.Content>
      </AlertDialogPortal>
    </AlertDialog>
  );
};
