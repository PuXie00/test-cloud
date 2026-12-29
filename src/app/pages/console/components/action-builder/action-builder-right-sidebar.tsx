import { useMemo } from "react";
import { resolveActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import type { TimelineBlock } from "@/app/project/action-sequence/types";
import { ActionRightPanel, type ActionRightTab } from "./right-panel/action-right-panel";
import { CommitPreviewButton, PosePreviewPanel } from "./right-panel/pose-preview-panel";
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
  // 改的全是已有的位姿，就显示它们的属性；有要新加的，显示「新位姿」
  const previewTargets = previewObjectIds.flatMap((id) => posePreview?.targets.get(id) ?? []);
  const added = previewTargets.find((target) => target.blockId === null);
  const previewSelection = added
    ? null
    : selectionFromBlockIds(previewTargets.flatMap(({ blockId }) => blockId ?? []));
  const addPreviewPose = () => handleCreatePose(pendingPoseIds);

  const handleTabChange = (tab: ActionRightTab) => {
    if (tab === "selection" && activePreviewValues.size > 0) return;
    if (posePreview && tab !== "selection") clearPosePreview();
    setActiveRightTab(tab);
  };

  const posePreviewContent = posePreview && activePreviewValues.size > 0 && (previewSelection ? (
    <CommitPreviewButton targets={posePreview.targets} onCommit={addPreviewPose} />
  ) : (
    <PosePreviewPanel
      key={previewObjectIds.join(",")}
      atMs={added?.atMs ?? 0}
      targets={posePreview.targets}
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
