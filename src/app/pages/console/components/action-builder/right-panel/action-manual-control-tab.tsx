import type { ReactNode } from "react";
import { usePermissions } from "@/app/auth/permissions";
import { ManualControlPanel } from "../../right-tab-panel/manual-control-tab/manual-control-panel";
import { EditActionRow } from "../../triple-display/edit-action-row";
import { selectionBlockIds } from "../sequence-selection";
import { useActionBuilder } from "../use-action-builder";
import { useLiveCapture } from "./live-edit";

/** 三屏的下屏手控与右屏时间轴共用选区、播放头和序列草稿。 */
export const ActionEditActions = () => {
  const {
    sequence, selection, selectedObjectIds, draftSequenceIds,
    canUndoEdit, canRedoEdit, canPasteBlock,
    handleUndoEdit, handleRedoEdit, handleBlockCopy, handleBlockPaste, handleSave,
  } = useActionBuilder();
  const canEdit = usePermissions().can("action.edit");
  const canCopy = !!sequence && selectionBlockIds(selection).length > 0;
  const canPaste = !!sequence && canPasteBlock && selectedObjectIds.length > 0;
  const canSave = !!sequence && draftSequenceIds.has(sequence.id);
  return <EditActionRow label="动作编辑" actions={{
    undo: canEdit && { title: "撤销动作编辑", enabled: canUndoEdit, onClick: handleUndoEdit },
    redo: canEdit && { title: "重做动作编辑", enabled: canRedoEdit, onClick: handleRedoEdit },
    copy: { title: "复制选中的动作块", enabled: canCopy, onClick: handleBlockCopy },
    paste: canEdit && { title: "将动作块粘贴到播放头", enabled: canPaste, onClick: handleBlockPaste },
    save: canEdit && { title: "保存当前动作序列", enabled: canSave, onClick: handleSave },
  }} />;
};

/**
 * 动作页手动控制：联机编辑时点动、维度控制和「取当前」。
 * - 选中的位姿是 GO 目标（由 LivePoseGoBinding 绑定），手动控制操作这些位姿的物体，维度控制直接改位姿
 * - 没选位姿时影子跟着游标，维度控制改的是手动目标
 * - 「取当前」把实时位置写进选中位姿；没选位姿时写到播放头，没选序列则新建序列（不加入节目）
 */
export const ActionManualControlTab = ({ mainActions, hidden }: { mainActions?: ReactNode; hidden?: boolean }) => {
  const { handleSelectionChange, handleSaveShape } = useActionBuilder();
  const { live, poses, saveLabel, saveBlockedReason, liveLabel, liveHint, save, writePoseAxis, captureAxis } =
    useLiveCapture();

  return (
    <ManualControlPanel
      mainActions={mainActions}
      panelMotion={hidden ? "hidden" : "compact"}
      objectIds={live.kind === "poses" ? poses.map((block) => block.objectId) : undefined}
      liveLabel={liveLabel}
      liveHint={liveHint}
      // 选着位姿时维度控制直接改位姿，影子跟着位姿动；每根轴对照当前位置，可以只取一根轴
      onDimensionWrite={writePoseAxis}
      showCurrentValues
      onCaptureAxis={captureAxis}
      saveLabel={saveLabel}
      saveBlockedReason={saveBlockedReason}
      onSaveCurrentPose={save}
      // 选着位姿时「清除」连选中的位姿一起清掉，手动控制回到操作选中的物体
      onClearTargets={live.kind === "none" ? undefined : () => handleSelectionChange(null)}
      onSaveShape={handleSaveShape}
    />
  );
};
