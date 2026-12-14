import { toast } from "sonner";
import { usePermissions } from "@/app/auth/permissions";
import { useProject } from "@/app/project/use-project";
import { useSceneObjectClipboard } from "../../3d/use-scene-object-edit-actions";
import { useAxisMotionLocks } from "../../hooks/axis-motion";
import { useConsoleMode } from "../../hooks/use-console-mode";
import { useSaveProject } from "../../hooks/use-save-project";
import { EditActionRow } from "./edit-action-row";

/** 撤销和重做只操作工程历史，复制与粘贴跟随场景物体选区，均与实轴勾选无关。 */
export const BuildEditActions = () => {
  const { currentProject, isSaving, canUndo, canRedo, undoProjectConfiguration, redoProjectConfiguration } = useProject();
  const { can, canAny } = usePermissions();
  const { mode } = useConsoleMode();
  const { setup } = useAxisMotionLocks();
  const save = useSaveProject();
  const { copySelection, pasteClipboard, canCopy, canPaste } = useSceneObjectClipboard();
  const historyAllowed = canAny("build.edit", "build.rules");
  const editable = !!currentProject && mode !== "show" && setup === null;
  const applyHistory = (command: typeof undoProjectConfiguration) => {
    const result = command();
    if (!result.ok) toast.error(result.reason);
  };
  return <EditActionRow label="搭建编辑" actions={{
    undo: historyAllowed && { title: "撤销工程修改", enabled: editable && canUndo, onClick: () => applyHistory(undoProjectConfiguration) },
    redo: historyAllowed && { title: "重做工程修改", enabled: editable && canRedo, onClick: () => applyHistory(redoProjectConfiguration) },
    copy: { title: "复制选中的场景物体", enabled: !!currentProject && canCopy, onClick: copySelection },
    paste: can("build.edit") && { title: "粘贴场景物体", enabled: editable && canPaste, onClick: () => pasteClipboard("shortcut") },
    save: can("project.save") && { title: "保存当前工程", enabled: !!currentProject && !isSaving, onClick: () => void save() },
  }} />;
};
