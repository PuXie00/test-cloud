import { useSyncExternalStore } from "react";
import { PanelDiagnostics } from "@/app/panel/panel-diagnostics";
import { panel } from "@/app/panel/panel-events";

export function CalibrationPanel({ allowMaintenance }: { allowMaintenance: boolean }) {
  const status = useSyncExternalStore(panel.subscribeStatus, panel.getStatus);
  return <PanelDiagnostics status={status} allowMaintenance={allowMaintenance} />;
}
