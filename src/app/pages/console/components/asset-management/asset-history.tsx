import { useCallback, useState, type ReactNode } from "react";
import type { AssetAlarm } from "@shared/asset/types";
import { Button } from "@/app/components/ui/button";
import { DatePicker } from "@/app/components/ui/date-picker";
import { Input } from "@/app/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/app/components/ui/table";
import { AssetPager, assetReader, useAssetPage } from "./asset-pagination";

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

type HistoryProps = { id: number; revision: number };

export function RecordPage<T extends { page: number; total: number }>({ label, empty, result, setPage, children }: {
  label: string;
  empty: string;
  result?: { value?: T; error?: string };
  setPage: (page: number) => void;
  children: (data: T) => ReactNode;
}) {
  if (result?.error) return <p role="alert" className="text-destructive">{result.error}</p>;
  if (!result?.value) return <p role="status" className="text-muted-foreground">正在读取…</p>;
  const data = result.value;
  if (!data.total) return <p className="text-muted-foreground">{empty}</p>;
  return <div className="flex min-h-0 flex-1 flex-col gap-2">
    <div key={data.page} className="min-h-0 overflow-auto">{children(data)}</div>
    <AssetPager label={label} page={data.page} total={data.total} onPageChange={setPage} />
  </div>;
}

export function DailyStats({ id, revision }: HistoryProps) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const read = useCallback((page: number) => assetReader().dailyStats(id, {
    page, from: from || undefined, to: to || undefined,
  }), [id, from, to]);
  const query = useAssetPage(read, revision);
  const totals = query.result?.value?.totals;
  return (
    <div className="flex h-full min-h-0 flex-col gap-4">
      <div className="flex shrink-0 flex-wrap items-center gap-3">
        <label className="flex items-center gap-2">起始日期
          <DatePicker label="起始日期" max={to} value={from} onValueChange={setFrom}>
            <Input className="w-auto" type="date" selectOnFocus={false} max={to || undefined} value={from} onChange={(e) => setFrom(e.target.value)} />
          </DatePicker>
        </label>
        <label className="flex items-center gap-2">截止日期
          <DatePicker label="截止日期" min={from} value={to} onValueChange={setTo}>
            <Input className="w-auto" type="date" selectOnFocus={false} min={from || undefined} value={to} onChange={(e) => setTo(e.target.value)} />
          </DatePicker>
        </label>
        {(from || to) && <Button size="sm" variant="ghost" onClick={() => { setFrom(""); setTo(""); }}>清除日期</Button>}
      </div>
      {totals && (
        <dl aria-label="所选日期合计" className="grid shrink-0 grid-cols-3 gap-3">
          {[["运行时长", duration(totals.runMs)], ["动作次数", numberText(totals.actions)], ["运行里程", numberText(totals.distance) + " km"]].map(([label, value]) =>
            <div className="rounded-sm bg-muted/40 px-3 py-2" key={label}>
              <dt className="text-muted-foreground">{label}</dt><dd className="mt-1 font-mono text-heading-md">{value}</dd>
            </div>)}
        </dl>
      )}
      <RecordPage {...query} label="运行统计" empty="所选日期内暂无运行统计">{({ rows }) =>
        <HistoryTable headings={["日期", "运行时长", "动作次数", "里程 (km)", "平均称重 (kg)", "最大称重 (kg)", "平均负载率 (%)", "最大负载率 (%)"]}>
          {rows.map((stat) => <TableRow key={stat.day}>
            <TableCell>{stat.day}</TableCell><TableCell>{duration(stat.runMs)}</TableCell>
            <TableCell>{numberText(stat.actionCount)}</TableCell><TableCell>{numberText(stat.distanceKm)}</TableCell>
            <TableCell>{numberText(stat.weightAvg)}</TableCell><TableCell>{numberText(stat.weightMax)}</TableCell>
            <TableCell>{numberText(stat.loadAvg)}</TableCell><TableCell>{numberText(stat.loadMax)}</TableCell>
          </TableRow>)}
        </HistoryTable>
      }</RecordPage>
    </div>
  );
}

export function ProjectHistory({ id, revision }: HistoryProps) {
  const read = useCallback((page: number) => assetReader().projects(id, { page }), [id]);
  const query = useAssetPage(read, revision);
  return <div className="flex h-full min-h-0 flex-col">
    <RecordPage {...query} label="使用工程" empty="暂无使用工程">{({ rows }) =>
      <HistoryTable headings={["工程名称", "工程电机 ID", "首次使用", "最近使用"]}>
        {rows.map((project) => <TableRow key={project.projectName}>
          <TableCell>{project.projectName}</TableCell><TableCell>{project.motorId ?? "—"}</TableCell>
          <TableCell>{formatAssetTime(project.firstSeenAt)}</TableCell><TableCell>{formatAssetTime(project.lastSeenAt)}</TableCell>
        </TableRow>)}
      </HistoryTable>}
    </RecordPage>
  </div>;
}

export function AlarmHistory({ id, revision, onRemark }: HistoryProps & { onRemark: (alarm: AssetAlarm) => void }) {
  const [state, setState] = useState<"active" | "recovered" | "">("");
  const read = useCallback((page: number) => assetReader().alarms(id, { page, state: state || undefined }), [id, state]);
  const query = useAssetPage(read, revision);
  return <div className="flex h-full min-h-0 flex-col gap-3">
    <label>报警状态 <select className={assetField} value={state} onChange={(e) => {
      const value = e.target.value;
      setState(value === "active" || value === "recovered" ? value : "");
    }}>
      <option value="">全部</option><option value="active">未恢复</option><option value="recovered">已恢复</option>
    </select></label>
    <RecordPage {...query} label="报警记录" empty="没有符合条件的报警">{({ rows }) =>
      <HistoryTable headings={["报警码", "描述", "工程", "触发时间", "恢复时间", "操作"]}>
        {rows.map((alarm) => <TableRow key={alarm.id}>
          <TableCell>{alarm.alarmCode}</TableCell><TableCell className="min-w-24 whitespace-normal">{alarm.message || "—"}</TableCell>
          <TableCell>{alarm.projectName || "—"}</TableCell><TableCell>{formatAssetTime(alarm.triggeredAt)}</TableCell>
          <TableCell>{alarm.recoveredAt === null ? "未恢复" : formatAssetTime(alarm.recoveredAt)}</TableCell>
          <TableCell><Button variant="ghost" size="sm" onClick={() => onRemark(alarm)}>添加备注</Button></TableCell>
        </TableRow>)}
      </HistoryTable>}
    </RecordPage>
  </div>;
}
