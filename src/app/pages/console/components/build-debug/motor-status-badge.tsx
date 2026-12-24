import { cn } from "@/app/components/ui/utils";
import { MOTOR_STATUS_LABEL, type MotorRuntimeStatus } from "../monitor-grid/monitor-status";
import { RUNTIME_BADGE_STYLES, RUNTIME_DOT_STYLES } from "../monitor-grid/runtime-status-styles";

export const MotorStatusBadge = ({ status }: { status: MotorRuntimeStatus }) => (
  <span
    className={cn(
      "inline-flex max-w-full items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium leading-none",
      RUNTIME_BADGE_STYLES[status],
    )}
  >
    <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", RUNTIME_DOT_STYLES[status])} aria-hidden />
    <span className="truncate">{MOTOR_STATUS_LABEL[status]}</span>
  </span>
);
