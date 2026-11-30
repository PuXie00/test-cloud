import { useMemo, useState } from "react";
import type { AssetWriteCommand } from "@shared/asset/commands";
import type { AssetAlarm, AssetDetail, AssetRemark } from "@shared/asset/types";
import { Button } from "@/app/components/ui/button";
import { assetField, formatAssetTime } from "./asset-history";

type Draft = { id?: number; content: string; alarmId: number | null };
type Props = {
  detail: AssetDetail;
  initialAlarm: number | null;
  onWrite: (command: AssetWriteCommand) => Promise<boolean>;
};

const newRemark = (alarmId: number | null): Draft => ({ content: "", alarmId });
const alarmLabel = (alarm: AssetAlarm) => `报警 ${alarm.alarmCode} · ${formatAssetTime(alarm.triggeredAt)}`;

export function AssetRemarks({ detail, initialAlarm, onWrite }: Props) {
  const [draft, setDraft] = useState<Draft | null>(() => initialAlarm === null ? null : newRemark(initialAlarm));
  const [deleteId, setDeleteId] = useState<number | null>(null);
  const length = Array.from(draft?.content.trim() ?? "").length;
  const alarmsById = useMemo(() => new Map(detail.alarms.map((alarm) => [alarm.id, alarm])), [detail.alarms]);
  const edit = (remark: AssetRemark) => {
    setDeleteId(null);
    setDraft({ id: remark.id, content: remark.content, alarmId: remark.alarmId });
  };
  const save = async () => {
    if (!draft || length === 0 || length > 2000) return;
    const fields = { alarmId: draft.alarmId, content: draft.content.trim() };
    const command: AssetWriteCommand = draft.id === undefined
      ? { type: "remarkAdd", deviceId: detail.device.deviceId, ...fields }
      : { type: "remarkEdit", remarkId: draft.id, ...fields };
    if (await onWrite(command)) setDraft(null);
  };
  return <div className="space-y-4">
    {draft ? <form className="space-y-3 rounded-sm border border-border p-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <label className="block">
        <span className="mb-1 flex justify-between">
          {draft.id == null ? "新备注" : "编辑备注"}
          <span className={length > 2000 ? "text-destructive" : "text-muted-foreground"}>{length} / 2000 字</span>
        </span>
        <textarea autoFocus aria-label="备注正文" required value={draft.content}
          className="min-h-20 w-full resize-y rounded-sm border border-border bg-background p-2"
          placeholder="记录报警原因、处理方式或其他设备信息"
          onChange={(e) => setDraft({ ...draft, content: e.target.value })} />
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex min-w-0 items-center gap-2">关联报警
          <select className={assetField} value={draft.alarmId ?? ""} onChange={(e) => setDraft({ ...draft, alarmId: e.target.value ? Number(e.target.value) : null })}>
            <option value="">无</option>
            {detail.alarms.map((alarm) => <option key={alarm.id} value={alarm.id}>{alarmLabel(alarm)}</option>)}
          </select>
        </label>
        <div className="ml-auto flex gap-2">
          <Button type="button" size="sm" variant="secondary" onClick={() => setDraft(null)}>取消</Button>
          <Button type="submit" size="sm" disabled={length === 0 || length > 2000}>保存备注</Button>
        </div>
      </div>
    </form> : <Button size="sm" variant="outline" onClick={() => { setDeleteId(null); setDraft(newRemark(null)); }}>添加备注</Button>}
    {!detail.remarks.length && <p className="text-muted-foreground">暂无设备备注</p>}
    <ul className="divide-y divide-border">
      {detail.remarks.map((remark) => {
        const alarm = remark.alarmId === null ? undefined : alarmsById.get(remark.alarmId);
        return <li key={remark.id} className="space-y-1 py-3">
          <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
            <span>{remark.updatedBy || remark.createdBy || "未知用户"}</span>
            <time>{formatAssetTime(remark.updatedAt)}</time>
            {alarm && <span>关联{alarmLabel(alarm)}</span>}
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
        </li>;
      })}
    </ul>
  </div>;
}
