import { useCallback, useState } from "react";
import type { AssetWriteCommand } from "@shared/asset/commands";
import type { AssetAlarm, AssetRemark } from "@shared/asset/types";
import { Button } from "@/app/components/ui/button";
import { Textarea } from "@/app/components/ui/textarea";
import { assetField, formatAssetTime, RecordPage } from "./asset-history";
import { AssetPager, assetReader, useAssetPage } from "./asset-pagination";

type AlarmSummary = NonNullable<AssetRemark["alarm"]>;
type AlarmOption = { id: number; label: string };
type Draft = { id?: number; content: string; alarm: AlarmOption | null };
type Props = {
  id: number;
  revision: number;
  initialAlarm: AssetAlarm | null;
  onWrite: (command: AssetWriteCommand) => Promise<boolean>;
};

const alarmLabel = (alarm: AlarmSummary) => `报警 ${alarm.alarmCode} · ${formatAssetTime(alarm.triggeredAt)}`;
const alarmOption = (alarm: AlarmSummary): AlarmOption => ({ id: alarm.id, label: alarmLabel(alarm) });

function AlarmPicker({ id, revision, selected, onChange }: {
  id: number; revision: number; selected: AlarmOption | null; onChange: (option: AlarmOption | null) => void;
}) {
  const read = useCallback((page: number) => assetReader().alarms(id, { page }), [id]);
  const { result, setPage } = useAssetPage(read, revision);
  const data = result?.value;
  const rows = data?.rows ?? [];
  return <div className="min-w-0 space-y-1">
    <label className="flex min-w-0 items-center gap-2">关联报警
      <select className={assetField} value={selected?.id ?? ""} onChange={(e) => {
        const value = e.target.value;
        const alarm = value === "" ? undefined : rows.find((row) => row.id === Number(value));
        onChange(alarm ? alarmOption(alarm) : null);
      }}>
        <option value="">无</option>
        {selected && !rows.some((row) => row.id === selected.id) && <option value={selected.id}>{selected.label}</option>}
        {rows.map((alarm) => <option key={alarm.id} value={alarm.id}>{alarmLabel(alarm)}</option>)}
      </select>
    </label>
    {!result && <p role="status" className="text-muted-foreground">正在读取报警…</p>}
    {result?.error && <p role="alert" className="text-destructive">{result.error}</p>}
    {data && <AssetPager label="关联报警" page={data.page} total={data.total} onPageChange={setPage} />}
  </div>;
}

export function AssetRemarks({ id, revision, initialAlarm, onWrite }: Props) {
  const [draft, setDraft] = useState<Draft | null>(() => initialAlarm ? { content: "", alarm: alarmOption(initialAlarm) } : null);
  const [deleteId, setDeleteId] = useState<number | null>(null);
  const read = useCallback((page: number) => assetReader().remarks(id, { page }), [id]);
  const query = useAssetPage(read, revision);
  const length = Array.from(draft?.content.trim() ?? "").length;
  const edit = (remark: AssetRemark) => {
    setDeleteId(null);
    const alarm = remark.alarm ? alarmOption(remark.alarm)
      : remark.alarmId === null ? null : { id: remark.alarmId, label: `报警 #${remark.alarmId}` };
    setDraft({ id: remark.id, content: remark.content, alarm });
  };
  const save = async () => {
    if (!draft || length === 0 || length > 2000) return;
    const fields = { alarmId: draft.alarm?.id ?? null, content: draft.content.trim() };
    const command: AssetWriteCommand = draft.id === undefined
      ? { type: "remarkAdd", deviceId: id, ...fields }
      : { type: "remarkEdit", remarkId: draft.id, ...fields };
    if (await onWrite(command)) {
      if (draft.id === undefined) query.setPage(1);
      setDraft(null);
    }
  };
  return <div className="flex h-full min-h-0 flex-col gap-4">
    {draft ? <form className="shrink-0 space-y-3 rounded-sm border border-border p-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <label className="block">
        <span className="mb-1 flex justify-between">
          {draft.id == null ? "新备注" : "编辑备注"}
          <span className={length > 2000 ? "text-destructive" : "text-muted-foreground"}>{length} / 2000 字</span>
        </span>
        <Textarea autoFocus aria-label="备注正文" required value={draft.content}
          className="min-h-20 w-full resize-y rounded-sm border border-border bg-background p-2"
          placeholder="记录报警原因、处理方式或其他设备信息"
          onChange={(e) => setDraft({ ...draft, content: e.target.value })} />
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <AlarmPicker id={id} revision={revision} selected={draft.alarm} onChange={(alarm) => setDraft({ ...draft, alarm })} />
        <div className="ml-auto flex gap-2">
          <Button type="button" size="sm" variant="secondary" onClick={() => setDraft(null)}>取消</Button>
          <Button type="submit" size="sm" disabled={length === 0 || length > 2000}>保存备注</Button>
        </div>
      </div>
    </form> : <Button size="sm" variant="outline" className="self-start" onClick={() => { setDeleteId(null); setDraft({ content: "", alarm: null }); }}>添加备注</Button>}
    <RecordPage {...query} label="设备备注" empty="暂无设备备注">{({ rows }) =>
      <ul className="divide-y divide-border">
        {rows.map((remark) => <li key={remark.id} className="space-y-1 py-3">
          <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
            <span>{remark.updatedBy || remark.createdBy || "未知用户"}</span>
            <time>{formatAssetTime(remark.updatedAt)}</time>
            {remark.alarm && <span>关联{alarmLabel(remark.alarm)}</span>}
            {!draft && <div className="ml-auto flex gap-1">
              {deleteId === remark.id ? <>
                <Button size="sm" variant="secondary" onClick={() => setDeleteId(null)}>取消</Button>
                <Button size="sm" variant="destructive" onClick={async () => {
                  if (await onWrite({ type: "remarkDelete", remarkId: remark.id })) setDeleteId(null);
                }}>确认删除备注</Button>
              </> : <>
                <Button size="sm" variant="ghost" onClick={() => edit(remark)}>编辑</Button>
                <Button size="sm" variant="ghost" onClick={() => setDeleteId(remark.id)}>删除</Button>
              </>}
            </div>}
          </div>
          <p className="whitespace-pre-wrap break-words">{remark.content}</p>
        </li>)}
      </ul>}
    </RecordPage>
  </div>;
}
