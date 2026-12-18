import { Keyboard } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { statusText } from "@/app/panel/panel-diagnostics";
import { panel } from "@/app/panel/panel-events";
import { useLogStream } from "../../hooks/use-log-stream";
import { LogBadge } from "../operation-log/log-badge";
import { formatClock } from "../operation-log/log-display";

const tickClock = () => new Date().toTimeString().slice(0, 8);

const configuredPanelStatus = () => panel.hasConfiguredHardware() ? panel.getStatus() : null;

const PanelStatusIcon = () => {
  const status = useSyncExternalStore(panel.subscribeStatus, configuredPanelStatus);
  if (!status) return null;
  const online = status.state === "online";
  return (
    <Keyboard
      role="img"
      aria-label={online && status.keyLocked ? "面板已锁" : statusText[status.state]}
      className={`size-3.5 shrink-0 ${online ? "text-show" : "text-warning"}`}
    />
  );
};

const LatestLog = () => {
  const { latest } = useLogStream();
  if (!latest) {
    return (
      <div className="flex min-w-0 max-w-[560px] items-center" aria-label="最新日志">
        <span className="text-body-sm text-muted-foreground">暂无日志</span>
      </div>
    );
  }
  return (
    <div
      className="flex min-w-0 max-w-[560px] items-center gap-2"
      title={`${formatClock(latest.timestamp)} ${latest.message}`}
      aria-label="最新日志"
    >
      <span className="shrink-0 font-mono text-mono-sm tabular-nums text-muted-foreground">
        {formatClock(latest.timestamp)}
      </span>
      <LogBadge record={latest} />
      <span className="min-w-0 truncate text-body-sm text-foreground">{latest.message}</span>
    </div>
  );
};

export const ConsoleFooter = () => {
  const [clock, setClock] = useState(tickClock);

  useEffect(() => {
    const id = setInterval(() => setClock(tickClock()), 1000);
    return () => clearInterval(id);
  }, []);

  return (
    <footer className="flex h-6 shrink-0 select-none items-center justify-between gap-4 bg-background px-3">
      <div className="flex shrink-0 items-center gap-2">
        <PanelStatusIcon />
        <span className="font-mono text-mono-sm text-warning">规则引擎: 3 激活</span>
      </div>
      <div className="flex min-w-0 items-center gap-4">
        {/* <span className="font-mono text-mono-sm text-muted-foreground">CPU: 12%</span> */}
        {/* <span className="font-mono text-mono-sm text-muted-foreground">MEM: 4.2GB</span> */}
        <LatestLog />
        <span className="shrink-0 font-mono text-mono-sm tabular-nums text-foreground">{clock}</span>
      </div>
    </footer>
  );
};
