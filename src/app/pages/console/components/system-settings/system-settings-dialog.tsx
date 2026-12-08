import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { usePermissions } from "@/app/auth/permissions";
import {
  Dialog,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
} from "@/app/components/ui/dialog";
import { ScrollArea } from "@/app/components/ui/scroll-area";
import { cn } from "@/app/components/ui/utils";
import { licenseStatusLabel } from "@/app/license/license-labels";
import { useLicense } from "@/app/license/use-license";
import { AboutPanel } from "./panels/about-panel";
import { CalibrationPanel } from "./panels/calibration-panel";
import { InterfaceSettingsPanel } from "./panels/interface-settings-panel";
import { NetworkSettingsPanel } from "./panels/network-settings-panel";
import { NotificationsPanel } from "./panels/notifications-panel";
import { UpdatePanel } from "./panels/update-panel";
import { UserPanel } from "./panels/user-panel";
import { SettingsNavItem } from "./settings-nav-item";
import {
  DEFAULT_SETTINGS_NAV,
  SETTINGS_NAV_ITEMS,
} from "./system-settings-constants";
import type { SettingsNavId } from "./system-settings-types";

export type SystemSettingsDialogProps = {
  section: SettingsNavId | null;
  onSectionChange: (section: SettingsNavId | null) => void;
  calibrationAvailable: boolean;
  showMode: boolean;
};

const renderPanel = (navId: Exclude<SettingsNavId, "calibration">, close: () => void) => {
  switch (navId) {
    case "user":
      return <UserPanel onRequestClose={close} />;
    case "interface":
      return <InterfaceSettingsPanel />;
    case "network":
      return <NetworkSettingsPanel />;
    case "notifications":
      return <NotificationsPanel />;
    case "update":
      return <UpdatePanel />;
    case "about":
      return <AboutPanel />;
  }
};

export const SystemSettingsDialog = ({
  section, onSectionChange, calibrationAvailable, showMode,
}: SystemSettingsDialogProps) => {
  const { can } = usePermissions();
  const { state: licenseState } = useLicense();
  const navItems = SETTINGS_NAV_ITEMS.filter((item) => item.id === "calibration"
    ? calibrationAvailable
    : !showMode && (!item.permission || can(item.permission)));
  const visibleNav = navItems.find((item) => item.id === section)?.id ?? DEFAULT_SETTINGS_NAV;
  const open = section !== null && (!showMode || visibleNav === "calibration");
  const close = () => onSectionChange(null);

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) close(); }}>
      <DialogPortal>
        <DialogOverlay className="bg-background/80 backdrop-blur-sm" />
        <DialogPrimitive.Content
          data-system-settings=""
          className={cn(
            "bg-card data-[state=open]:animate-in data-[state=closed]:animate-out",
            "data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0",
            "data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95",
            "fixed top-[50%] left-[50%] z-50 flex w-[calc(100%-1rem)] max-h-[calc(100dvh-2rem)]",
            visibleNav === "calibration" ? "h-[900px] max-w-[1200px]" : "h-[680px] max-w-[920px]",
            "-translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-lg",
            "shadow-[0_4px_24px_rgba(0,0,0,0.4)] duration-200 outline-none",
          )}
          aria-describedby={undefined}
        >
          <div className="flex h-12 shrink-0 items-center justify-between bg-muted px-4">
            <div className="flex min-w-0 flex-1 items-center gap-6">
              <DialogTitle className="shrink-0 text-heading-lg font-semibold text-foreground">
                系统设置
              </DialogTitle>
              <span className="truncate text-body-sm text-muted-foreground">
                授权{licenseStatusLabel(licenseState)}
                {licenseState.info?.expireAt && (
                  <>
                    {" · 到期 "}
                    <span className="font-mono tabular-nums">{licenseState.info.expireAt}</span>
                  </>
                )}
              </span>
            </div>
            <DialogPrimitive.Close
              className="shrink-0 rounded-sm text-muted-foreground transition-colors hover:text-foreground"
              aria-label="关闭"
            >
              <X className="h-5 w-5" />
            </DialogPrimitive.Close>
          </div>

          <DialogDescription className="sr-only">系统设置分类和内容</DialogDescription>

          <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
            <nav className="flex shrink-0 gap-1 overflow-auto bg-background p-2 max-sm:[&>button]:w-auto max-sm:[&>button]:shrink-0 sm:w-[164px] sm:flex-col lg:w-[200px]" aria-label="设置分类">
              {navItems.map((item) => (
                <SettingsNavItem
                  key={item.id}
                  label={item.label}
                  icon={item.icon}
                  active={visibleNav === item.id}
                  onClick={() => onSectionChange(item.id)}
                />
              ))}
            </nav>

            {visibleNav === "calibration" ? (
              <div className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-background p-3 sm:p-4">
                {open && <CalibrationPanel allowMaintenance={!showMode && can("system.settings")} />}
              </div>
            ) : (
              <ScrollArea key={visibleNav} className="min-h-0 min-w-0 flex-1 bg-card">
                <div className="p-6">{open && renderPanel(visibleNav, close)}</div>
              </ScrollArea>
            )}
          </div>
        </DialogPrimitive.Content>
      </DialogPortal>
    </Dialog>
  );
};
