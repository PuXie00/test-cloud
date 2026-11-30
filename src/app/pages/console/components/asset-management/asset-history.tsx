import { useState, type ReactNode } from "react";
import type { AssetAlarm, AssetDailyStat, AssetProject } from "@shared/asset/types";
import { Button } from "@/app/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/app/components/ui/table";

export const assetField = "h-9 rounded-sm border border-border bg-background px-2 text-body-sm text-foreground";

const timeFormat = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "medium", hour12: false });
export const formatAssetTime = (time: number) => timeFormat.format(time);
const valueFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 3 });
const numberText = (value: number | null) => value === null ? "—" : valueFormat.format(value);

const duration = (ms: number) => {
  const seconds = Math.floor(ms / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((value) => String(value).padStart(2, "0")).join(":");
};

function HistoryTable({ headings, children }: { headings: string[]; children: ReactNode }) {
  return (
    <Table>
      <TableHeader><TableRow>{headings.map((heading) => <TableHead key={heading}>{heading}</TableHead>)}</TableRow></TableHeader>
      <TableBody>{children}</TableBody>
    </Table>
  );
}

export function DailyStats({ stats }: { stats: AssetDailyStat[] }) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const records = stats.filter(({ day }) => (!from || day >= from) && (!to || day <= to));
  const totals = records.reduce((acc, row) => ({
    runMs: acc.runMs + row.runMs,
    actions: acc.actions + row.actionCount,
    distance: acc.distance + row.distanceKm,
  }), { runMs: 0, actions: 0, distance: 0 });
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <label>起始日期 <input className={assetField} type="date" max={to || undefined} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label>截止日期 <input className={assetField} type="date" min={from || undefined} value={to} onChange={(e) => setTo(e.target.value)} /></label>
        {(from || to) && <Button size="sm" variant="ghost" onClick={() => { setFrom(""); setTo(""); }}>清除日期</Button>}
      </div>
      {records.length === 0 ? <p className="text-muted-foreground">所选日期内暂无运行统计</p> : <>
        <dl className="grid grid-cols-3 gap-3">
          {[["运行时长", duration(totals.runMs)], ["动作次数", numberText(totals.actions)], ["运行里程", numberText(totals.distance) + " km"]].map(([label, value]) =>
            <div className="rounded-sm bg-muted/40 px-3 py-2" key={label}>
              <dt className="text-muted-foreground">{label}</dt><dd className="mt-1 font-mono text-heading-md">{value}</dd>
            </div>)}
        </dl>
        <HistoryTable headings={["日期", "运行时长", "动作次数", "里程 (km)", "平均称重 (kg)", "最大称重 (kg)", "平均负载率 (%)", "最大负载率 (%)"]}>
          {records.map((stat) => <TableRow key={stat.day}>
            <TableCell>{stat.day}</TableCell><TableCell>{duration(stat.runMs)}</TableCell>
            <TableCell>{numberText(stat.actionCount)}</TableCell><TableCell>{numberText(stat.distanceKm)}</TableCell>
            <TableCell>{numberText(stat.weightAvg)}</TableCell><TableCell>{numberText(stat.weightMax)}</TableCell>
            <TableCell>{numberText(stat.loadAvg)}</TableCell><TableCell>{numberText(stat.loadMax)}</TableCell>
          </TableRow>)}
        </HistoryTable>
      </>}
    </div>
  );
}

export function ProjectHistory({ projects }: { projects: AssetProject[] }) {
  if (!projects.length) return <p className="text-muted-foreground">暂无使用工程</p>;
  return <HistoryTable headings={["工程名称", "工程电机 ID", "首次使用", "最近使用"]}>
    {projects.map((project) => <TableRow key={project.projectName}>
      <TableCell>{project.projectName}</TableCell><TableCell>{project.motorId ?? "—"}</TableCell>
      <TableCell>{formatAssetTime(project.firstSeenAt)}</TableCell><TableCell>{formatAssetTime(project.lastSeenAt)}</TableCell>
    </TableRow>)}
  </HistoryTable>;
}

export function AlarmHistory({ alarms, onRemark }: { alarms: AssetAlarm[]; onRemark: (id: number) => void }) {
  const [state, setState] = useState("");
  const rows = alarms.filter((alarm) => !state || (alarm.recoveredAt == null ? "active" : "recovered") === state);
  return <div className="space-y-3">
    <label>报警状态 <select className={assetField} value={state} onChange={(e) => setState(e.target.value)}>
      <option value="">全部</option><option value="active">未恢复</option><option value="recovered">已恢复</option>
    </select></label>
    {!rows.length ? <p className="text-muted-foreground">没有符合条件的报警</p> :
      <HistoryTable headings={["报警码", "描述", "工程", "触发时间", "恢复时间", "操作"]}>
        {rows.map((alarm) => <TableRow key={alarm.id}>
          <TableCell>{alarm.alarmCode}</TableCell><TableCell className="min-w-24 whitespace-normal">{alarm.message || "—"}</TableCell>
          <TableCell>{alarm.projectName || "—"}</TableCell><TableCell>{formatAssetTime(alarm.triggeredAt)}</TableCell>
          <TableCell>{alarm.recoveredAt === null ? "未恢复" : formatAssetTime(alarm.recoveredAt)}</TableCell>
          <TableCell><Button variant="ghost" size="sm" onClick={() => onRemark(alarm.id)}>添加备注</Button></TableCell>
        </TableRow>)}
      </HistoryTable>}
  </div>;
}
