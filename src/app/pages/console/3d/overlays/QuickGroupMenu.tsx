import { useState } from "react";
import { X } from "lucide-react";
import { toast } from "sonner";
import { Popover, PopoverContent, PopoverTrigger } from "@/app/components/ui/popover";
import { cn } from "@/app/components/ui/utils";
import { decodeControlType } from "@/app/project/control-type-code";
import { useProject } from "@/app/project/use-project";
import type { ControlledObjectConfig, SceneGroupConfig } from "@/app/project/project-document-types";
import { objectColorInk } from "../../hooks/object-color";
import { usePoseEditStore } from "../../components/action-builder/pose-edit-store";
import { useSelection } from "../../hooks/use-selection";
import { useViz3DContext } from "../Viz3DProvider";
import { resolveMonitorObjectIds, sameIdList } from "../viz3d-selection-sync";

type QuickGroupProps = {
  canEdit: boolean;
  /** 动作页：选了一组，3D 里只露出这一组 */
  focusPicked?: boolean;
};

/** 配了同一种颜色的物体算一组，按工程里的顺序；占位物体不能动，不算 */
const groupByColor = (objects: readonly Pick<ControlledObjectConfig, "id" | "color" | "controlType">[]) => {
  const byColor = new Map<string, number[]>();
  for (const { id, color, controlType } of objects) {
    if (decodeControlType(controlType) === "staticProp") continue;
    const key = color.toLowerCase();
    byColor.set(key, [...(byColor.get(key) ?? []), id]);
  }
  return [...byColor].map(([color, objectIds]) => ({ color, objectIds }));
};

const QuickGroups = ({ canEdit, focusPicked = false, inline }: QuickGroupProps & { inline: boolean }) => {
  const { currentProject, runTrackedDocumentUpdate } = useProject();
  const { selectedId, multiSelectedIds, replaceSelection, setTreeFocus } = useSelection();
  const engine = useViz3DContext();
  const poseEdit = usePoseEditStore();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const setup = currentProject?.document?.setup;
  if (!setup) return null;

  const groups = setup.scene?.groups ?? [];
  const knownIds = new Set(setup.controlledObjects.map((object) => object.id));
  const selected = resolveMonitorObjectIds(selectedId, multiSelectedIds).filter(id => knownIds.has(id));
  const colorGroups = groupByColor(setup.controlledObjects);
  const isSelected = (objectIds: readonly number[]) => selected.length > 0 && sameIdList(selected, objectIds);
  const selectObjects = (objectIds: number[]) => {
    engine.clearMotorSelection();
    setTreeFocus(null);
    replaceSelection(objectIds);
    if (focusPicked) poseEdit.set({ focusIds: objectIds });
    setError("");
    if (!inline) setOpen(false);
  };
  const reportError = (message: string) => {
    if (inline) setError(message);
    else toast.error(message);
  };
  const updateGroups = (label: string, change: (groups: SceneGroupConfig[]) => SceneGroupConfig[]) => {
    const result = runTrackedDocumentUpdate(label, doc => ({
      ...doc,
      setup: {
        ...doc.setup,
        scene: { ...doc.setup.scene, groups: change(doc.setup.scene?.groups ?? []) },
      },
    }));
    if (!result.ok) reportError(result.reason);
    else setError("");
    return result.ok;
  };

  const content = (
    <>
      {/* 都是一种颜色时没得挑，不占地方 */}
      {colorGroups.length > 1 && (
        <div role="group" aria-label="按颜色选" className="flex flex-wrap gap-2">
          {colorGroups.map(({ color, objectIds }) => (
            <button key={color} type="button" aria-label={`选中同色的 ${objectIds.length} 个物体`}
              aria-pressed={isSelected(objectIds)}
              className={cn(
                "size-8 rounded font-mono text-body-sm font-semibold tabular-nums hover:brightness-110 focus-visible:outline-none",
                "ring-offset-2 ring-offset-card focus-visible:ring-2 focus-visible:ring-ring aria-pressed:ring-2 aria-pressed:ring-primary",
                objectColorInk(color),
              )}
              style={{ backgroundColor: color }}
              onClick={() => selectObjects(objectIds)}>
              {objectIds.length}
            </button>
          ))}
        </div>
      )}
      {canEdit && (
        <form className="flex gap-1" onSubmit={event => {
          event.preventDefault();
          const trimmed = name.trim();
          if (!trimmed || !selected.length) return;
          if (groups.some(group => group.name === trimmed)) {
            reportError("分组名称已存在");
            return;
          }
          const group = { id: crypto.randomUUID(), name: trimmed, objectIds: selected };
          if (updateGroups("新建快捷分组", current => [...current, group])) setName("");
        }}>
          <input aria-label="分组名称" placeholder="分组名称" value={name}
            onChange={event => { setName(event.target.value); setError(""); }}
            onKeyDown={event => event.stopPropagation()}
            className="min-w-0 flex-1 rounded border border-border/60 bg-input-background px-2 text-body-sm focus-visible:ring-1 focus-visible:ring-ring" />
          <button disabled={!name.trim() || !selected.length} className="shrink-0 whitespace-nowrap rounded bg-primary px-2 py-1 text-body-sm text-primary-foreground disabled:opacity-40">
            保存（{selected.length}）
          </button>
        </form>
      )}
      {canEdit && error && <p role="alert" className="px-1 text-body-sm text-destructive">{error}</p>}
      {!groups.length && <p className="px-1 text-body-sm text-muted-foreground">暂无分组</p>}
      <div className={inline ? "min-h-0 overflow-y-auto" : "max-h-64 overflow-y-auto"}>
        {groups.map(group => (
          <div key={group.id} className="flex items-center">
            <button type="button" disabled={!group.objectIds.length} title={group.name}
              aria-pressed={isSelected(group.objectIds)}
              className="min-w-0 flex-1 truncate rounded px-2 py-1 text-left text-body-sm hover:bg-accent aria-pressed:bg-accent aria-pressed:text-primary disabled:opacity-40"
              onClick={() => selectObjects(group.objectIds)}>
              {group.name}（{group.objectIds.length}）
            </button>
            {canEdit && <button type="button" aria-label={`删除分组 ${group.name}`}
              className="rounded p-1 hover:bg-accent"
              onClick={() => updateGroups("删除快捷分组", current => current.filter(item => item.id !== group.id))}>
              <X className="size-4" />
            </button>}
          </div>
        ))}
      </div>
    </>
  );

  if (inline) {
    return <div role="group" aria-label="快捷分组" className="flex min-h-0 flex-col gap-2 p-2">{content}</div>;
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className="h-7 rounded-sm px-2 text-body-sm hover:bg-accent">快捷分组</button>
      </PopoverTrigger>
      <PopoverContent align="start" className="z-[200] w-52 max-w-[var(--radix-popover-content-available-width)] space-y-2 p-2" aria-label="快捷分组"
        onPointerDown={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
        {content}
      </PopoverContent>
    </Popover>
  );
};

export const QuickGroupMenu = (props: QuickGroupProps) => <QuickGroups {...props} inline={false} />;
export const QuickGroupList = (props: QuickGroupProps) => <QuickGroups {...props} inline />;
