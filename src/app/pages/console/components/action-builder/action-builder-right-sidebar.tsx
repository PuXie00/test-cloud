import { useMemo } from "react";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import type { TimelineBlock } from "@/app/project/action-sequence/types";
import { previewPoseTargets } from "./pose-handle-targets";
import { ActionRightPanel, type ActionRightTab } from "./right-panel/action-right-panel";
import { AddPreviewPoseButton, PosePreviewPanel } from "./right-panel/pose-preview-panel";
import { selectionFromBlockIds } from "./sequence-selection";
import { useActionBuilder } from "./use-action-builder";

export const ActionBuilderRightSidebar = ({ propertiesOnly = false }: { propertiesOnly?: boolean }) => {
  const {
    activeRightTab,
    setActiveRightTab,
    liveMode,
    dockMode,
    sequence,
    channelTransitionDraft,
    selection,
    selectedObjectIds,
    sequenceMissingHint,
    posePreview,
    clearPosePreview,
    handlePreviewPoseAxisWrite,
    getTimelineObject,
    handleReplaceTimelineBlock,
    handleUpdateSegmentSettings,
    handleBlockDelete,
    handleCreatePose,
    handleCreateSetEnabled,
    handleApplyStaticPreset,
    handleApplyDynamicPreset,
  } = useActionBuilder();

  const resolved = useMemo(() => {
    if (!sequence) return null;
    try {
      return resolveActionSequence(sequence);
    } catch {
      return null;
    }
  }, [sequence]);

  const handleReplaceBlock = (block: TimelineBlock) => {
    handleReplaceTimelineBlock(block);
  };

  const pendingPoseIds = posePreview ? [...posePreview.values.keys()] : [];
  const activePreviewValues = new Map(
    (posePreview?.activeObjectIds ?? pendingPoseIds).flatMap((id) => {
      const values = posePreview?.values.get(id);
      return values === undefined ? [] : [[id, values] as const];
    }),
  );
  const previewObjectIds = [...activePreviewValues.keys()];
  // 选着位姿时拖手柄，改的就是这些位姿；没选着就看游标处有没有
  const previewTargets = posePreview && sequence && previewObjectIds.length > 0
    ? previewPoseTargets(sequence, selection, previewObjectIds, posePreview.atMs)
    : null;
  const previewSelection = previewTargets ? selectionFromBlockIds(previewTargets.map(({ id }) => id)) : null;
  const addPreviewPose = () => handleCreatePose(pendingPoseIds);

  const handleTabChange = (tab: ActionRightTab) => {
    if (tab === "selection" && activePreviewValues.size > 0) return;
    if (posePreview && tab !== "selection") clearPosePreview();
    setActiveRightTab(tab);
  };

  const posePreviewContent = posePreview && activePreviewValues.size > 0 && (previewSelection ? (
    <AddPreviewPoseButton updateCount={previewTargets?.length} onAddPose={addPreviewPose} />
  ) : (
    <PosePreviewPanel
      key={previewObjectIds.join(",")}
      atMs={posePreview.atMs}
      values={activePreviewValues}
      getTimelineObject={getTimelineObject}
      onWrite={handlePreviewPoseAxisWrite}
      onAddPose={addPreviewPose}
      onBack={clearPosePreview}
    />
  ));

  return (
    <ActionRightPanel
      propertiesOnly={propertiesOnly}
      posePreviewContent={posePreviewContent}
      posePreviewSelection={previewSelection}
      activeTab={activeRightTab}
      liveMode={liveMode}
      onTabChange={handleTabChange}
      dockMode={dockMode}
      sequence={sequence}
      channel={channelTransitionDraft}
      resolved={resolved}
      selection={selection}
      selectedObjectIds={selectedObjectIds}
      sequenceMissingHint={sequenceMissingHint}
      onReplaceBlock={handleReplaceBlock}
      onUpdateSegment={handleUpdateSegmentSettings}
      onDeleteBlock={handleBlockDelete}
      onCreatePose={handleCreatePose}
      onCreateSetEnabled={handleCreateSetEnabled}
      onApplyStaticPreset={handleApplyStaticPreset}
      onApplyDynamicPreset={handleApplyDynamicPreset}
    />
  );
};
