import { usePermissions } from "@/app/auth/permissions";
import { Fragment, type ReactNode } from "react";
import { ReadOnlyScope } from "@/app/components/ics/read-only-scope";
import { TabBar } from "@/app/components/ics/tab-bar";
import { cn } from "@/app/components/ui/utils";
import type { ResolvedActionSequence } from "@/app/project/action-sequence/resolve-sequence";
import type {
  ActionSequenceConfig,
  MotionSegmentSettings,
  TimelineBlock,
} from "@/app/project/action-sequence/types";
import type { EditorDockMode } from "../action-builder-context-types";
import { transitionEditPermission, type ChannelTransitionDraft } from "../channel-transition-draft";
import { selectionBlockIds, type SequenceSelection } from "../sequence-selection";
import { ProgramPanel } from "../../program-panel/program-panel";
import { ActionManualControlTab } from "./action-manual-control-tab";
import { LivePoseGoBinding } from "./live-edit";
import { SelectionTabContent } from "./selection-tab-content";
import { ChannelTransitionProperties } from "./channel-transition-properties";

/** "manual" 与视口「当前位置」同步：选中该 tab 即显示设备实时位置 */
export type ActionRightTab = "selection" | "manual" | "program";

const RIGHT_TABS: { id: ActionRightTab; label: string; guide?: string }[] = [
  { id: "selection", label: "属性", guide: "console-action-properties-tab" },
  { id: "manual", label: "手动控制" },
  { id: "program", label: "节目管理", guide: "console-action-program-tab" },
];

type ActionRightPanelProps = {
  propertiesOnly?: boolean;
  posePreviewContent?: ReactNode;
  posePreviewSelection?: SequenceSelection;
  activeTab: ActionRightTab;
  /** 「当前位置」开着（在「手动控制」页）：选中位姿绑成 GO 目标 */
  liveMode?: boolean;
  onTabChange: (tab: ActionRightTab) => void;
  dockMode: EditorDockMode;
  sequence: ActionSequenceConfig | null;
  channel?: ChannelTransitionDraft | null;
  resolved: ResolvedActionSequence | null;
  selection: SequenceSelection;
  selectedObjectIds: number[];
  sequenceMissingHint: boolean;
  onReplaceBlock: (block: TimelineBlock) => void;
  onUpdateSegment: (
    fromRef: string,
    toRef: string,
    settings: MotionSegmentSettings,
  ) => void;
  onDeleteBlock: (blockIds?: string | string[]) => void;
  onCreatePose: (objectIds: number[]) => void;
  onCreateSetEnabled: (objectIds: number[], enabled: boolean) => void;
  onApplyStaticPreset: (presetId: string, objectIds: number[]) => void;
  onApplyDynamicPreset: (presetId: string, objectIds: number[]) => void;
};

export const ActionRightPanel = ({
  propertiesOnly = false,
  posePreviewContent,
  posePreviewSelection,
  activeTab,
  liveMode = false,
  onTabChange,
  dockMode,
  sequence,
  channel,
  resolved,
  selection,
  selectedObjectIds,
  sequenceMissingHint,
  onReplaceBlock,
  onUpdateSegment,
  onDeleteBlock,
  onCreatePose,
  onCreateSetEnabled,
  onApplyStaticPreset,
  onApplyDynamicPreset,
}: ActionRightPanelProps) => {
  const { can, canAny } = usePermissions();
  // 没有「编辑动作序列」属性只读；手动控制要手动运动 / 设备状态 / 耦合之一
  const readOnly = !can(transitionEditPermission(channel));
  const canManual = canAny("control.manual", "control.device", "control.couple");
  const tabs = canManual ? RIGHT_TABS : RIGHT_TABS.filter((tab) => tab.id !== "manual");
  const shownTab: ActionRightTab = propertiesOnly || (activeTab === "manual" && !canManual) ? "selection" : activeTab;
  const renderSelection = (current: SequenceSelection) => channel && sequence && resolved ? (
    <ChannelTransitionProperties
      key={channel.index}
      sequence={sequence}
      resolved={resolved}
      objectId={channel.objectId}
      onReplaceBlock={onReplaceBlock}
      onUpdateSegment={onUpdateSegment}
    />
  ) : (
    <SelectionTabContent
      dockMode={dockMode}
      sequence={sequence}
      resolved={resolved}
      selection={current}
      selectedObjectIds={selectedObjectIds}
      sequenceMissingHint={sequenceMissingHint}
      onReplaceBlock={onReplaceBlock}
      onUpdateSegment={onUpdateSegment}
      onDeleteBlock={onDeleteBlock}
      onCreatePose={onCreatePose}
      onCreateSetEnabled={onCreateSetEnabled}
      onApplyStaticPreset={onApplyStaticPreset}
      onApplyDynamicPreset={onApplyDynamicPreset}
    />
  );

  return (
  <aside aria-label={propertiesOnly ? "属性" : undefined}
    className={cn("flex h-full min-w-0 flex-col overflow-hidden rounded-lg bg-card",
      propertiesOnly ? "w-full" : "w-[320px] shrink-0")}>
    {liveMode ? <LivePoseGoBinding /> : null}
    {!propertiesOnly && (
      <TabBar tabs={tabs} active={posePreviewContent ? "selection" : shownTab} onChange={onTabChange} variant="underline" />
    )}
    {posePreviewContent && (
      <ReadOnlyScope readOnly={readOnly} className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {posePreviewSelection && (
          <Fragment key={selectionBlockIds(posePreviewSelection).join(",")}>
            {renderSelection(posePreviewSelection)}
          </Fragment>
        )}
        {posePreviewContent}
      </ReadOnlyScope>
    )}
    <div hidden={Boolean(posePreviewContent)} className={cn("min-h-0 flex-1 flex-col overflow-hidden", posePreviewContent ? "hidden" : "flex")}>
      {shownTab === "selection" && readOnly && (
        <p className="shrink-0 bg-muted/60 px-3 py-1.5 text-body-sm text-muted-foreground">
          只读：没有「{channel ? "节目编排" : "编辑动作序列"}」权限
        </p>
      )}
      {shownTab === "selection" && (
        <div data-guide="console-action-selection-properties" className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <ReadOnlyScope readOnly={readOnly} className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {renderSelection(selection)}
        </ReadOnlyScope>
        </div>
      )}
      {shownTab === "manual" && <ActionManualControlTab hidden={Boolean(posePreviewContent)} />}
      {shownTab === "program" && <ProgramPanel variant="authoring" />}
    </div>
  </aside>
  );
};
