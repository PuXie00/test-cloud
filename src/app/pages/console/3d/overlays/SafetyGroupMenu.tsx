import { useState } from "react";
import { Check, Ellipsis, Pencil, Plus, Minus, Replace, Trash2, X } from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/app/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/app/components/ui/popover";
import { Switch } from "@/app/components/ui/switch";
import { decodeControlType } from "@/app/project/control-type-code";
import type { SafetyGroupConfig } from "@/app/project/project-document-types";
import { useProject } from "@/app/project/use-project";
import { nextSafetyGroupId, useSafetyGroupSync } from "../../hooks/safety-group-sync";
import { useSelection } from "../../hooks/use-selection";
import { useViz3DContext } from "../Viz3DProvider";
import { resolveMonitorObjectIds, sameIdList } from "../viz3d-selection-sync";

type GroupProps = { canEdit: boolean };
type Editor =
  | { group: SafetyGroupConfig; mode: "rename"; name: string }
  | { group: SafetyGroupConfig; mode: "delete" | "empty" };

const inputClass = "min-w-0 flex-1 rounded border border-border/60 bg-input-background px-2 text-body-sm focus-visible:ring-1 focus-visible:ring-ring";
const iconClass = "shrink-0 rounded p-1.5 hover:bg-accent disabled:opacity-40";

const GroupContent = ({ canEdit, onRecall }: GroupProps & { onRecall?: () => void }) => {
  const { currentProject, runTrackedDocumentUpdate } = useProject();
  const { selectedId, multiSelectedIds, replaceSelection, setTreeFocus } = useSelection();
  const { pendingIds, failedIds, retry } = useSafetyGroupSync(currentProject?.id);
  const engine = useViz3DContext();
  const [name, setName] = useState("");
  const [editor, setEditor] = useState<Editor | null>(null);
  const [error, setError] = useState("");
  const setup = currentProject?.document?.setup;
  if (!setup) return null;

  const groups = setup.safetyGroup ?? [];
  const eligible = new Set(setup.controlledObjects
    .filter(object => decodeControlType(object.controlType) !== "staticProp")
    .map(object => object.id));
  const selection = new Set(resolveMonitorObjectIds(selectedId, multiSelectedIds));
  const selected = [...selection].filter(id => eligible.has(id));
  const pendingDeletes = pendingIds.filter(id => !groups.some(group => group.groupId === id));

  const update = (label: string, change: (current: SafetyGroupConfig[]) => SafetyGroupConfig[]) => {
    const result = runTrackedDocumentUpdate(label, doc => ({
      ...doc,
      setup: { ...doc.setup, safetyGroup: change(doc.setup.safetyGroup ?? []) },
    }), "project-command");
    setError(result.ok ? "" : result.reason);
    if (result.ok) setEditor(null);
    return result.ok;
  };
  const validName = (value: string, exceptId?: number) => {
    if (!value) return false;
    if (groups.some(group => group.name === value && group.groupId !== exceptId)) {
      setError("安全组名称已存在");
      return false;
    }
    return true;
  };
  const syncStatus = (id: number, label: string) => {
    if (!pendingIds.includes(id)) return null;
    if (!failedIds.includes(id)) return <span className="shrink-0 text-muted-foreground">下发中</span>;
    return (
      <span className="flex shrink-0 items-center gap-1 text-warning" role="alert">
        下发失败
        {canEdit && <button type="button" aria-label={`重试${label}`} onClick={() => retry(id)}
          className="rounded px-1 py-1 underline hover:bg-accent">重试</button>}
      </span>
    );
  };

  return (
    <>
      {canEdit && (
        <form className="flex shrink-0 gap-1" onSubmit={event => {
          event.preventDefault();
          const trimmed = name.trim();
          if (!selected.length || !validName(trimmed)) return;
          if (update("新建安全组", current => [...current, {
            groupId: nextSafetyGroupId(current, pendingIds), name: trimmed, enable: 1, modelList: selected,
          }])) setName("");
        }}>
          <input aria-label="安全组名称" placeholder="安全组名称" className={inputClass}
            value={name} onChange={event => { setName(event.target.value); setError(""); }}
            onKeyDown={event => event.stopPropagation()} />
          <button disabled={!name.trim() || !selected.length}
            className="shrink-0 whitespace-nowrap rounded bg-primary px-2 py-1 text-primary-foreground disabled:opacity-40">
            保存（{selected.length}）
          </button>
        </form>
      )}
      {canEdit && selection.size > selected.length && (
        <p className="px-1 text-muted-foreground">已忽略 {selection.size - selected.length} 个不可控模型</p>
      )}
      {error && <p role="alert" className="px-1 text-destructive">{error}</p>}
      {!groups.length && !pendingDeletes.length && <p className="px-1 text-muted-foreground">暂无安全组</p>}
      <div className="min-h-0 overflow-y-auto">
        {pendingDeletes.map(id => (
          <div key={id} className="flex items-center justify-between gap-1 px-2 py-1">
            删除安全组 #{id}{syncStatus(id, `删除安全组 #${id}`)}
          </div>
        ))}
        {groups.map(group => {
          const { groupId, modelList } = group;
          const patch = (label: string, fields: Partial<Omit<SafetyGroupConfig, "groupId">>) =>
            update(label, current => current.map(item => item.groupId === groupId ? { ...item, ...fields } : item));
          const remaining = modelList.filter(id => !selection.has(id));
          const matches = sameIdList(selected, modelList);
          const canAdd = selected.some(id => !modelList.includes(id));
          const cancel = () => { setEditor(null); setError(""); };

          if (canEdit && editor?.group === group) {
            if (editor.mode === "rename") {
              return (
                <form key={groupId} className="flex gap-1 py-1" onSubmit={event => {
                  event.preventDefault();
                  const trimmed = editor.name.trim();
                  if (validName(trimmed, groupId)) patch("重命名安全组", { name: trimmed });
                }}>
                  <input autoFocus aria-label="新安全组名称" className={inputClass} value={editor.name}
                    onFocus={event => event.target.select()}
                    onChange={event => { setEditor({ ...editor, name: event.target.value }); setError(""); }}
                    onKeyDown={event => {
                      event.stopPropagation();
                      if (event.key === "Escape") cancel();
                    }} />
                  <button aria-label="确认重命名" className={iconClass} disabled={!editor.name.trim()}><Check className="size-4" /></button>
                  <button type="button" aria-label="取消重命名" className={iconClass} onClick={cancel}><X className="size-4" /></button>
                </form>
              );
            }
            return (
              <div key={groupId} className="rounded bg-muted p-2" role="alert">
                <p className="break-all">{editor.mode === "empty" && "移除后将没有成员。"}删除安全组「{group.name}」？</p>
                <div className="mt-1 flex justify-end gap-2">
                  <button type="button" onClick={cancel} className="rounded px-2 py-1 hover:bg-accent">取消</button>
                  <button type="button" className="rounded bg-destructive px-2 py-1 text-destructive-foreground"
                    onClick={() => update("删除安全组", current => current.filter(item => item.groupId !== groupId))}>
                    确认删除
                  </button>
                </div>
              </div>
            );
          }
          return (
            <div key={groupId} className="flex items-center gap-1 py-0.5">
              <button type="button" title={group.name} aria-pressed={matches && selected.length === selection.size}
                className="min-w-0 flex-1 truncate rounded px-2 py-1.5 text-left hover:bg-accent aria-pressed:bg-accent aria-pressed:text-primary"
                onClick={() => {
                  engine.clearMotorSelection();
                  setTreeFocus(null);
                  replaceSelection(modelList);
                  cancel();
                  onRecall?.();
                }}>
                {group.name}（{modelList.length}）
              </button>
              {syncStatus(groupId, `下发安全组 ${group.name}`)}
              <Switch checked={group.enable === 1} disabled={!canEdit}
                aria-label={`启用安全组 ${group.name}`} title={group.enable ? "已启用" : "已停用"}
                onCheckedChange={checked => patch(checked ? "启用安全组" : "停用安全组", { enable: checked ? 1 : 0 })} />
              {canEdit && (
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <button type="button" className={iconClass} aria-label={`管理安全组 ${group.name}`} title="管理安全组">
                      <Ellipsis className="size-4" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="z-[210]" onKeyDown={event => event.stopPropagation()}>
                    <DropdownMenuItem onSelect={() => setEditor({ group, mode: "rename", name: group.name })}>
                      <Pencil />重命名
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={!canAdd} onSelect={() =>
                      patch("添加安全组成员", { modelList: [...new Set([...modelList, ...selected])] })}>
                      <Plus />添加选中模型
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={remaining.length === modelList.length} onSelect={() => {
                      if (!remaining.length) setEditor({ group, mode: "empty" });
                      else patch("移除安全组成员", { modelList: remaining });
                    }}>
                      <Minus />移除选中模型
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={!selected.length || matches}
                      onSelect={() => patch("替换安全组成员", { modelList: selected })}>
                      <Replace />替换为当前选择
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" onSelect={() => setEditor({ group, mode: "delete" })}>
                      <Trash2 />删除安全组
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
};

export const SafetyGroupList = ({ canEdit }: GroupProps) => {
  const { currentProject } = useProject();
  return (
    <div role="group" aria-label="安全组" className="flex min-h-0 flex-col gap-2 p-2 text-body-sm">
      <GroupContent key={`${currentProject?.id}-${canEdit}`} canEdit={canEdit} />
    </div>
  );
};

export const SafetyGroupMenu = ({ canEdit }: GroupProps) => {
  const [open, setOpen] = useState(false);
  const { currentProject } = useProject();
  if (!currentProject?.document) return null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className="h-7 rounded-sm px-2 text-body-sm hover:bg-accent">安全组</button>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label="安全组"
        className="z-[200] flex max-h-[min(24rem,var(--radix-popover-content-available-height))] w-72 max-w-[var(--radix-popover-content-available-width)] flex-col gap-2 p-2 text-body-sm"
        onPointerDown={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
        <GroupContent key={String(canEdit)} canEdit={canEdit} onRecall={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
};
