import { useCallback, useEffect, useRef, useState } from "react";
import { Plus, RefreshCw, Search } from "lucide-react";
import { isHoistId, type AssetWriteCommand } from "@shared/asset/commands";
import { Button } from "@/app/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/app/components/ui/dialog";
import { cn } from "@/app/components/ui/utils";
import { AlarmHistory, assetField, DailyStats, formatAssetTime, ProjectHistory } from "./asset-history";
import { AssetRemarks } from "./asset-remarks";

const reader = () => {
  if (!window.assetAPI) throw new Error("资产数据库读取服务不可用");
  return window.assetAPI;
};

/** 只有当前查询的结果可见。快速切换设备或筛选时，忽略已经过期的查询。 */
function useAssetRead<T>(read: () => Promise<T>, revision: number) {
  const [result, setResult] = useState<{ read: typeof read; value?: T; error?: string }>();
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(read).then((value) => {
      if (active) setResult({ read, value });
    }).catch((error) => {
      if (active) setResult({ read, error: error instanceof Error ? error.message : "资产数据读取失败" });
    });
    return () => { active = false; };
  }, [read, revision]);
  return result?.read === read ? result : undefined;
}

type Write = (command: AssetWriteCommand) => Promise<boolean>;

const readCandidates = () => reader().candidates();

function AddDevice({ revision, onWrite, onCancel }: { revision: number; onWrite: Write; onCancel: () => void }) {
  const [input, setInput] = useState("");
  const candidates = useAssetRead(readCandidates, revision);
  const ids = candidates?.value ?? [];
  const id = /^\d+$/.test(input.trim()) ? Number(input) : NaN;
  return <form className="max-w-xl space-y-4 p-5" onSubmit={(e) => {
    e.preventDefault();
    if (isHoistId(id)) void onWrite({ type: "deviceAdd", deviceId: id });
  }}>
    <h3 className="text-heading-md font-semibold">添加设备</h3>
    <label className="grid gap-1">有历史记录的未登记设备
      <select className={assetField} value={ids.includes(id) ? id : ""} onChange={(e) => setInput(e.target.value)}>
        <option value="">{!candidates ? "正在读取…" : ids.length ? "选择设备 ID" : "无可选设备，可手动填写 HoistId"}</option>
        {ids.map((deviceId) => <option key={deviceId} value={deviceId}>{deviceId}</option>)}
      </select>
    </label>
    {candidates?.error && <p role="alert" className="text-destructive">{candidates.error}</p>}
    <label className="grid gap-1">设备 ID（HoistId）
      <input autoFocus inputMode="numeric" min={1} max={65535} required className={assetField} value={input}
        placeholder="输入电机的设备 ID" onChange={(e) => setInput(e.target.value)} />
    </label>
    {input && !isHoistId(id) && <p className="text-destructive">请输入 1 至 65535 的整数设备 ID</p>}
    <div className="flex gap-2">
      <Button type="submit" disabled={!isHoistId(id)}>加入资产管理</Button>
      <Button type="button" variant="secondary" onClick={onCancel}>取消</Button>
    </div>
  </form>;
}

const tabs = ["运行统计", "使用工程", "报警记录", "设备备注"] as const;
type Tab = (typeof tabs)[number];

function DevicePanel({ id, revision, onWrite }: {
  id: number; revision: number; onWrite: Write;
}) {
  const read = useCallback(() => reader().detail(id), [id]);
  const result = useAssetRead(read, revision);
  const [tab, setTab] = useState<Tab>("运行统计");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [alarmId, setAlarmId] = useState<number | null>(null);
  if (!result) return <p className="p-5 text-muted-foreground">正在读取设备信息…</p>;
  if (result.error) return <p role="alert" className="p-5 text-destructive">{result.error}</p>;
  const detail = result.value;
  if (!detail) return <p className="p-5 text-muted-foreground">该设备已移出资产管理</p>;
  return <div className="flex min-h-0 flex-1 flex-col">
    <header className="space-y-2 border-b border-border px-5 pb-3 pt-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-heading-lg font-semibold">设备 {id}</h3>
        {!confirmRemove && <Button variant="secondary" size="sm" onClick={() => setConfirmRemove(true)}>移出设备</Button>}
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-1 text-muted-foreground">
        <span>登记时间 {formatAssetTime(detail.device.addedAt)}</span><span>登记人 {detail.device.addedBy || "—"}</span>
      </div>
      {confirmRemove && <div className="flex flex-wrap items-center gap-2 rounded-sm bg-muted/40 p-2">
        <span className="mr-auto">移出后将隐藏此设备，重新加入可查看历史数据。</span>
        <Button variant="secondary" size="sm" onClick={() => setConfirmRemove(false)}>取消</Button>
        <Button variant="destructive" size="sm" onClick={() => void onWrite({ type: "deviceEdit", deviceId: id })}>确认移出</Button>
      </div>}
    </header>
    <div className="flex flex-wrap gap-1 border-b border-border px-4 pt-2">
      {tabs.map((item) => <button type="button" key={item} aria-pressed={item === tab}
        className={cn("border-b-2 border-transparent px-3 py-2 text-muted-foreground hover:text-foreground", item === tab && "border-primary text-primary")}
        onClick={() => { setAlarmId(null); setTab(item); }}>{item}</button>)}
    </div>
    <div className="min-h-0 flex-1 overflow-auto p-4">
      {tab === "运行统计" && <DailyStats stats={detail.dailyStats} />}
      {tab === "使用工程" && <ProjectHistory projects={detail.projects} />}
      {tab === "报警记录" && <AlarmHistory alarms={detail.alarms} onRemark={(id) => { setAlarmId(id); setTab("设备备注"); }} />}
      {tab === "设备备注" && <AssetRemarks detail={detail} initialAlarm={alarmId} onWrite={onWrite} />}
    </div>
  </div>;
}

function AssetManagementBody() {
  const [keyword, setKeyword] = useState("");
  const [selected, setSelected] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [membersRevision, setMembersRevision] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [remarkRevision, setRemarkRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [writeError, setWriteError] = useState("");
  const inFlight = useRef(false);
  // 登记状态改变时立即丢弃旧列表和详情，普通刷新则保留当前选中项。
  const read = useCallback(() => reader().list({ keyword: keyword.trim() }), [keyword, membersRevision]);
  const list = useAssetRead(read, refresh);
  const rows = list?.value ?? [];
  const id = rows.find((row) => row.deviceId === selected)?.deviceId ?? rows[0]?.deviceId;

  const write: Write = async (command) => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    setWriteError("");
    try {
      if (!window.csocketApi?.assetWrite) throw new Error("C++ 资产写入服务不可用");
      const ack = await window.csocketApi.assetWrite(command);
      if (ack?.success !== true) throw new Error(ack?.message || "资产操作失败");
      if (command.type === "deviceAdd" || command.type === "deviceEdit") {
        setMembersRevision((n) => n + 1);
        setAdding(false);
        setSelected(command.type === "deviceAdd" ? command.deviceId : null);
        if (command.type === "deviceAdd") setKeyword("");
      } else {
        setRemarkRevision((n) => n + 1);
      }
      return true;
    } catch (error) {
      setWriteError(error instanceof Error ? error.message : "资产操作失败");
      return false;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return <>
    <div className="flex shrink-0 items-center gap-3 border-b border-border bg-muted/40 px-4 py-2 pr-14">
      <DialogTitle className="text-heading-lg">设备资产管理</DialogTitle>
      <Button className="ml-auto" variant="ghost" size="sm" disabled={busy} onClick={() => setRefresh((n) => n + 1)}><RefreshCw />刷新</Button>
      <Button size="sm" disabled={busy} onClick={() => { setAdding(true); setWriteError(""); }}><Plus />添加设备</Button>
    </div>
    {writeError && <p role="alert" className="border-b border-border px-4 py-2 text-destructive">{writeError}</p>}
    <fieldset disabled={busy} aria-busy={busy} className="flex min-h-0 min-w-0 flex-1 border-0 p-0 text-body-sm">
      <aside className="flex w-1/4 min-w-40 max-w-64 shrink-0 flex-col border-r border-border">
        <div className="relative m-3">
          <Search aria-hidden className="pointer-events-none absolute top-2.5 left-2 size-4 text-muted-foreground" />
          <input type="search" aria-label="按设备 ID 或工程名筛选" placeholder="设备 ID 或工程名" value={keyword}
            className={cn(assetField, "w-full pl-8")} onChange={(e) => setKeyword(e.target.value)} />
        </div>
        <p className="px-3 pb-2 text-muted-foreground">{list?.value ? `已登记设备 · ${rows.length}` : "已登记设备"}</p>
        <div className="min-h-0 overflow-auto">
          {list?.error && <p role="alert" className="p-3 text-destructive">{list.error}</p>}
          {!list && <p className="p-3 text-muted-foreground">正在读取…</p>}
          {rows.map((row) => <button type="button" key={row.deviceId} aria-label={`查看设备 ${row.deviceId}`} aria-pressed={!adding && id === row.deviceId}
            className={cn("block w-full border-l-2 border-transparent px-3 py-2 text-left hover:bg-muted/40", !adding && id === row.deviceId && "border-primary bg-muted")}
            onClick={() => { setSelected(row.deviceId); setAdding(false); setWriteError(""); }}>
            <span className="block font-mono font-semibold">{row.deviceId}</span><span className="block truncate text-muted-foreground">{row.lastProject || "暂无工程"}</span>
          </button>)}
          {list?.value && !rows.length && <p className="p-3 text-muted-foreground">{keyword ? "没有匹配的设备" : "暂无已登记设备"}</p>}
        </div>
      </aside>
      <section aria-label="设备详情" className="flex min-w-0 flex-1 flex-col">
        {adding ? <AddDevice revision={refresh} onWrite={write} onCancel={() => { setAdding(false); setWriteError(""); }} /> :
          id !== undefined && <DevicePanel key={id} id={id} revision={refresh + remarkRevision} onWrite={write} />}
      </section>
    </fieldset>
  </>;
}

export function AssetManagementDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent aria-describedby={undefined}
      className="flex h-[min(780px,calc(100vh-2rem))] w-[1200px] max-w-[calc(100vw-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[calc(100vw-2rem)]">
      <AssetManagementBody />
    </DialogContent>
  </Dialog>;
}
