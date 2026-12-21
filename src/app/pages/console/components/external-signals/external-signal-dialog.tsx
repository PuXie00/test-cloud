import * as DialogPrimitive from "@radix-ui/react-dialog";
import { MapPin, Plus, SlidersHorizontal, Timer, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { signalConditionError, type ExternalSignalRule } from "@shared/external-signals";
import { Button } from "@/app/components/ui/button";
import { Dialog, DialogOverlay, DialogPortal, DialogTitle } from "@/app/components/ui/dialog";
import { Switch } from "@/app/components/ui/switch";
import { allocateSignalRuleId, sameSignalTarget, useExternalSignals, type SignalsState } from "../../hooks/external-signals";
import { formatClock } from "../operation-log/log-display";
import {
  conditionSummary, defaultCondition, type RuleDraft, SignalEditor, signalNames, TargetState, targetPath,
} from "./signal-editor";

const icons = { timecode: Timer, dmx512: SlidersHorizontal, psn: MapPin };
const statusText = { idle: "待确认", syncing: "同步中…", synced: "已同步", offline: "连接已断开，未同步", error: "同步失败，未生效" };
const resultText = { started: "已启动", skipped: "已跳过", failed: "启动失败" };

function LastTrigger({ result }: { result?: SignalsState["last"][number] }) {
  if (!result) return <span className="text-muted-foreground">—</span>;
  const text = [resultText[result.status], result.reason].filter(Boolean).join(" · ");
  return (
    <>
      <div className={result.status === "started" ? "text-show" : "text-warning"} title={text}>{text}</div>
      <div className="font-mono text-mono-sm tabular-nums text-muted-foreground">{formatClock(result.timestamp)}</div>
    </>
  );
}

function SignalDialogBody({ signals }: { signals: SignalsState }) {
  const { rules, targets, canEdit, status, last, error } = signals;
  const [draft, setDraft] = useState<RuleDraft[] | null>(null);
  const [selectedId, setSelectedId] = useState<number>();
  const [issue, setIssue] = useState("");
  const [applied, setApplied] = useState(false);
  const selectedRow = useRef<HTMLTableRowElement>(null);
  const rows = draft ?? rules;
  const selected = rows.find(row => row.ruleId === selectedId) ?? rows[0];
  const disabled = !canEdit || status === "syncing";
  const dirty = useMemo(() => draft !== null && JSON.stringify(draft) !== JSON.stringify(rules), [draft, rules]);
  const unconfigured = !dirty && !rules.length && status === "idle";
  const savedById = useMemo(() => new Map(rules.map(rule => [rule.ruleId, rule])), [rules]);
  const multiplePrograms = targets.some(option => option.target.programId !== targets[0].target.programId);
  const retry = !dirty && (status === "error" || status === "offline" || (status === "idle" && rows.length > 0));
  const resolve = (rule: RuleDraft) => targets.find(option => rule.target && sameSignalTarget(option.target, rule.target));

  useEffect(() => {
    selectedRow.current?.scrollIntoView?.({ block: "nearest" });
  }, [selected?.ruleId]);

  function select(id: number | undefined) {
    setIssue("");
    setSelectedId(id);
  }

  function update(next: RuleDraft) {
    select(next.ruleId);
    setDraft(rows.map(row => row.ruleId === next.ruleId ? next : row));
  }

  function add() {
    try {
      // 保存前删除的 ID 仍在当前生效批次内，不复用它的触发记录。
      const ruleId = allocateSignalRuleId(draft ? [...rules, ...draft] : rules);
      setDraft([...rows, { ruleId, enabled: false, ...defaultCondition("timecode") }]);
      select(ruleId);
    } catch (cause) {
      setIssue(cause instanceof Error ? cause.message : "无法分配规则 ID");
    }
  }

  function remove(index: number) {
    const remaining = rows.filter((_, i) => index !== i);
    setDraft(remaining);
    select(rows[index] === selected ? remaining[Math.min(index, remaining.length - 1)]?.ruleId : selected.ruleId);
  }

  function save() {
    const next: ExternalSignalRule[] = [];
    for (const row of rows) {
      const option = resolve(row);
      const problem = signalConditionError(row)
        ?? (!row.target ? "请选择节目动作" : row.enabled && (!option || option.state === "待修复") ? "请重新绑定有效的节目动作或停用此条" : null);
      if (problem || !row.target) {
        setSelectedId(row.ruleId);
        setIssue(`ID ${row.ruleId} · ${problem}`);
        return;
      }
      next.push({ ...row, target: row.target });
    }
    const message = signals.apply(next);
    setIssue(message ?? "");
    if (!message) {
      setApplied(true);
      setDraft(null);
    }
  }

  return (
    <>
      <div className="flex h-12 shrink-0 items-center gap-3 bg-muted pr-1 pl-4">
        <DialogTitle className="text-heading-lg">外部信号配置</DialogTitle>
        <span className="text-body-sm text-muted-foreground">共 {rows.length} 条</span>
        <div className="ml-auto flex items-center gap-1">
          {canEdit && <Button variant="ghost" className="h-10 text-body-md text-primary" disabled={disabled} onClick={add}>
            <Plus aria-hidden />新增
          </Button>}
          <DialogPrimitive.Close asChild>
            <Button size="icon" variant="ghost" aria-label="关闭" className="size-10"><X aria-hidden /></Button>
          </DialogPrimitive.Close>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto bg-background p-3">
        <div className="min-h-36 flex-1 overflow-auto rounded-md">
          <table className="w-full min-w-[850px] table-fixed text-left text-body-sm">
            <thead className="sticky top-0 z-10 bg-muted text-muted-foreground">
              <tr className="h-9 [&>th]:px-2 [&>th]:font-medium">
                <th className="w-16 text-center">启用</th>
                <th className="w-16">ID</th>
                <th className="w-28">信号类型</th>
                <th>触发条件</th>
                <th className="w-[23%]">节目动作</th>
                <th className="w-24">准备状态</th>
                <th className="w-36">最近触发</th>
                <th className="w-12"><span className="sr-only">删除</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => {
                const active = row === selected;
                const option = resolve(row);
                const [main, detail] = conditionSummary(row);
                const Icon = icons[row.type];
                const name = signalNames[row.type];
                const saved = savedById.get(row.ruleId);
                const current = saved === row || (saved && row.target && sameSignalTarget(saved.target, row.target)
                  && saved.type === row.type && JSON.stringify(saved.condition) === JSON.stringify(row.condition));
                return (
                  <tr key={row.ruleId} ref={active ? selectedRow : undefined} aria-selected={active}
                    className={`h-[60px] scroll-mt-9 cursor-pointer break-words [&>td]:px-2 [&>td]:py-1 ${active ? "bg-accent" : "odd:bg-input-background even:bg-card hover:bg-muted"}`}
                    onClick={() => select(row.ruleId)}>
                    <td className={`border-l-2 text-center ${active ? "border-primary" : "border-transparent"}`}>
                      <label className="flex h-10 items-center justify-center">
                        <Switch aria-label={`启用规则 ${row.ruleId}`} disabled={disabled} checked={row.enabled}
                          onCheckedChange={enabled => update({ ...row, enabled })} />
                      </label>
                    </td>
                    <td className="font-mono tabular-nums">{row.ruleId}</td>
                    <td>
                      <button type="button" aria-pressed={active} aria-label={`选择规则 ${row.ruleId} ${name}`}
                        className={`flex h-10 items-center gap-1.5 rounded-sm focus-visible:ring-2 focus-visible:ring-ring ${active ? "text-primary" : ""}`}>
                        <Icon aria-hidden className="size-4" />{name}
                      </button>
                    </td>
                    <td className="font-mono tabular-nums">
                      <div>{main}</div><div className="text-mono-sm text-muted-foreground">{detail}</div>
                    </td>
                    <td>
                      {option ? <>
                        <div title={option.name}>{option.name}</div>
                        <div className="text-muted-foreground" title={option.program}>
                          {multiplePrograms && `${option.program} / `}{targetPath(option)}
                        </div>
                      </> : <span className="text-warning">{row.target ? "重新选择动作" : "选择动作"}</span>}
                    </td>
                    <td><TargetState rule={row} option={option} /></td>
                    <td><LastTrigger result={current ? last[row.ruleId] : undefined} /></td>
                    <td>
                      {canEdit && <Button size="icon" variant="ghost" className="size-10 hover:text-destructive" disabled={disabled}
                        aria-label={`删除规则 ${row.ruleId}`} title="删除" onClick={event => { event.stopPropagation(); remove(index); }}>
                        <Trash2 aria-hidden />
                      </Button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!rows.length && <p className="py-12 text-center text-body-md text-muted-foreground">暂无外部信号</p>}
        </div>
        {selected && <SignalEditor key={selected.ruleId} rule={selected} targets={targets} update={update} disabled={disabled} />}
        {(issue || error) && <p role="alert" className="text-body-sm text-destructive">{issue || error}</p>}
      </div>
      <div className="flex min-h-14 shrink-0 flex-wrap items-center gap-2 bg-muted px-4 py-2">
        <span role="status" className={`flex items-center gap-2 text-body-sm ${unconfigured ? "text-muted-foreground" : !dirty && status === "synced" ? "text-show" : "text-warning"}`}>
          <span aria-hidden className="size-1.5 rounded-full bg-current" />
          {!canEdit && "只读 · "}{unconfigured ? "未配置" : dirty ? "有未应用的更改" : statusText[status]}
          {dirty && (status === "offline" || status === "error") && ` · ${statusText[status]}`}
        </span>
        <span className="mr-auto text-body-sm text-muted-foreground">{canEdit && (dirty || applied) && "应用后还需保存工程"}</span>
        <DialogPrimitive.Close asChild>
          <Button className="h-10 text-body-sm" variant="secondary">{canEdit ? "取消" : "关闭"}</Button>
        </DialogPrimitive.Close>
        {canEdit && <Button className="h-10 text-body-sm" disabled={disabled || (!dirty && !retry)}
          onClick={retry ? signals.retry : save}>{retry ? "重新同步" : "保存并应用"}</Button>}
      </div>
    </>
  );
}

export function ExternalSignalDialog() {
  const signals = useExternalSignals();
  return (
    <Dialog open={signals.open} onOpenChange={signals.setOpen}>
      <DialogPortal>
        <DialogOverlay className="bg-background/80 backdrop-blur-sm" />
        <DialogPrimitive.Content aria-describedby={undefined}
          className="fixed top-1/2 left-1/2 z-50 flex h-[min(720px,calc(100dvh-2rem))] w-[min(1060px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-lg bg-card shadow-[0_4px_24px_rgba(0,0,0,0.4)] outline-none">
          <SignalDialogBody signals={signals} />
        </DialogPrimitive.Content>
      </DialogPortal>
    </Dialog>
  );
}
