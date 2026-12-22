import { Keyboard, Radio } from "lucide-react";
import { useConsoleDisplays } from "@/app/display/console-displays";
import { sameSignalTarget, useExternalSignals } from "../../hooks/external-signals";
import { TimecodeDisplay } from "../external-signals/timecode-display";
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
  const { isTriple } = useConsoleDisplays();
  const { rules, targets, status, setOpen } = useExternalSignals();
  const active = rules.filter(rule => rule.enabled && targets.some(option =>
    option.state !== "待修复" && sameSignalTarget(option.target, rule.target))).length;
  const summary = { idle: "待确认", syncing: "同步中", synced: `${active} 已生效`, offline: "离线", error: "同步失败" };

  useEffect(() => {
    const id = setInterval(() => setClock(tickClock()), 1000);
    return () => clearInterval(id);
  }, []);

  return (
    <footer className="flex h-6 shrink-0 select-none items-center justify-between gap-4 bg-background px-3">
      <div className="flex shrink-0 items-center gap-2">
        <PanelStatusIcon />
        <button type="button" title="外部信号配置" onClick={() => setOpen(true)}
          className="inline-flex h-6 items-center gap-1.5 rounded-sm px-1 text-body-sm text-foreground hover:bg-accent focus-visible:outline-1 focus-visible:outline-ring">
          <Radio className="size-3.5" aria-hidden />
          外部信号 {rules.length} 条
          {(rules.length > 0 || status !== "idle" && status !== "synced") && (
            <span className={status !== "synced" ? "text-warning" : active ? "text-show" : "text-muted-foreground"}>
              · {summary[status]}
            </span>
          )}
        </button>
        {!isTriple && <TimecodeDisplay variant="compact" />}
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
