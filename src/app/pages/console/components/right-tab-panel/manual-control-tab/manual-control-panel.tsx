import type { ReactNode } from "react";
import { Link2 } from "lucide-react";
import type { CapturedPoseRequest } from "@/app/project/capture-pose-sequence";
import { isOfflineSnapshot, pendingGoEntries } from "../../../hooks/go-ready";
import { useGoReady } from "../../../hooks/go-ready-provider";
import {
  sendEnableModel,
  sendResetModel,
  sendStopModel,
} from "../../../hooks/manual-commands";
import { useSelection } from "../../../hooks/use-selection";
import { useSequencePreview } from "../../../hooks/use-sequence-preview";
import { useProject } from "@/app/project/use-project";
import { usePermissions } from "@/app/auth/permissions";
import { usePanelMotionTarget } from "@/app/panel/panel-motion";
import { PanelMotionDisplay, PanelMotionNotice } from "@/app/panel/panel-motion-display";
import { useControlledObjects } from "../../../hooks/use-controlled-objects";
import { useCoupleFlow } from "../../../hooks/use-couple-flow";
import { StatusControlBar } from "./status-control-bar";
import { CouplePreviewDialog } from "./couple-preview-dialog";
import { JogControl } from "./jog-control";
import { DimensionControl } from "./dimension-control";
import type { PoseDimensionWrite } from "./dimension-edit";
import type { VirtualAxisId } from "@/app/project/project-document-types";
import { QuickActions } from "./quick-actions";
import { poseFromControlSnapshot, poseFromShadow } from "./pose-from-control-snapshot";
import { unionDimensions } from "./shared-dimensions";
import {
  formatPreviewExit,
  resolveManualControlAvailability,
  withoutWholeModelOperations,
} from "./manual-control-availability";
import { resolveObjectStatusLabel } from "../../monitor-grid/object-status-badge";
import { isCoupledModelStatus, isUncoupledSnapshot } from "../../monitor-grid/monitor-status";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/app/components/ui/alert-dialog";

/** 没有手动运动权限时没有点动面板，推了摇杆也要知道为什么不动 */
const NoJogPermission = () => {
  usePanelMotionTarget(null, "当前账号没有手动运动权限");
  return null;
};

type ManualControlPanelProps = {
  statusOnly?: boolean;
  /** 面板没显示，只供按键板使用：屏幕按钮和 3D 视图里的方向键不再点动，摇杆、旋钮和点动速度设置照旧 */
  background?: boolean;
  /** 三屏控制页已有常驻幅度表。动作页预览遮住手控时保留表单状态并撤销点动目标。 */
  panelMotion?: "workspace" | "compact" | "hidden";
  mainActions?: ReactNode;
  /** 保存到哪里由页面决定 */
  onSaveCurrentPose?: (request: CapturedPoseRequest) => void;
  /** 操作这些物体，不跟随全局选择（动作页联机编辑选中的位姿） */
  objectIds?: readonly number[];
  /** 保存按钮的文字，默认「保存当前位姿」 */
  saveLabel?: string;
  /** 不能保存的原因，显示在保存按钮下 */
  saveBlockedReason?: string | null;
  /** 顶部的联机说明 */
  liveLabel?: string | null;
  /** 联机说明下面的一句提示 */
  liveHint?: string | null;
  /** 维度控制写到别处而不是设 GO 目标（动作页选着位姿：直接改位姿） */
  onDimensionWrite?: (write: PoseDimensionWrite) => void;
  /** 维度控制每根轴下面显示当前实际位置 */
  showCurrentValues?: boolean;
  /** 维度控制的单轴取当前 */
  onCaptureAxis?: (axis: VirtualAxisId) => void;
  /** 维度控制「清除」时另外要做的事（动作页：取消选中的位姿） */
  onClearTargets?: () => void;
  /** 存为造型（动作页）：选中的物体，没选就是所有有位置数据的物体 */
  onSaveShape?: (request: CapturedPoseRequest) => void;
};

/** 手动控制：状态条 / 点动 / 维度控制 / 快捷操作；控制页与动作页共用 */
export const ManualControlPanel = ({
  statusOnly = false,
  background = false,
  panelMotion = "compact",
  mainActions,
  onSaveCurrentPose,
  objectIds,
  saveLabel,
  saveBlockedReason = null,
  liveLabel = null,
  liveHint = null,
  onDimensionWrite,
  showCurrentValues = false,
  onCaptureAxis,
  onClearTargets,
  onSaveShape,
}: ManualControlPanelProps) => {
  const { selectedId, multiSelectedIds } = useSelection();
  const { getById, snapshots: allSnapshots } = useControlledObjects();
  const { sequenceId: previewSequenceId } = useSequencePreview();
  const { currentProject } = useProject();
  const { state: goState, home } = useGoReady();
  // 点动、维度控制 / GO 要「手动运动」；取当前写进位姿要「编辑动作序列」；状态条按钮各自判断
  const { can } = usePermissions();
  const canMove = can("control.manual");
  const canWritePose = can("action.edit");
  // 预览中：手动操作不可用，头部提示
  const previewing = previewSequenceId !== null;
  const previewName = previewing
    ? currentProject?.document?.motion.actionSequences.find((sequence) => sequence.id === previewSequenceId)
        ?.name
    : undefined;

  const selectedIds =
    objectIds ??
    (multiSelectedIds.length > 0 ? multiSelectedIds : selectedId != null ? [selectedId] : []);
  const snapshots = selectedIds.flatMap((id) => {
    const snapshot = getById(id);
    return snapshot ? [snapshot] : [];
  });
  const couple = useCoupleFlow(selectedIds);
  // 未选物体、或任一所选物体状态不满足（如离线）时禁用对应操作
  const deviceAvailability = resolveManualControlAvailability(
    snapshots.map((snapshot) => ({
      name: snapshot.descriptor.name,
      status: snapshot.descriptor.status,
    })),
    previewing ? { name: previewName } : null,
  );
  // 有未耦合的就不能整体动，屏幕上的点动、维度控制、GO、回原变灰；按键板仍接着，推了由它说明原因
  const availability = snapshots.some(isUncoupledSnapshot)
    ? withoutWholeModelOperations(deviceAvailability, onDimensionWrite !== undefined)
    : deviceAvailability;
  // 离线编程：没有实际位置，保存的是影子。动作页选着位姿时维度控制已直接改位姿，不用再存
  const offline = snapshots.some(isOfflineSnapshot);
  const shadows = new Map(pendingGoEntries(goState.entries).map((entry) => [entry.objectId, entry.target]));
  const hasShadow = !onDimensionWrite && selectedIds.some((id) => shadows.has(String(id)));
  const poseForObject = (objectId: number) => {
    const snapshot = getById(objectId);
    if (!snapshot) return null;
    return offline ? poseFromShadow(snapshot, shadows.get(String(objectId))) : poseFromControlSnapshot(snapshot);
  };
  // 离线看状态徽标和灰掉的按钮，屏幕上不写提示；原因只在按了按键板却用不了时弹出
  const offlineReason = !offline ? null
    : onDimensionWrite ? "离线，没有实际位置可取" : hasShadow ? null : "离线时保存影子，先调出影子";
  const saveRefusal = saveBlockedReason ?? offlineReason;
  const canSave = availability.allowed("savePose") && !saveRefusal;
  // 面板没显示时看不到屏幕上的状态，按键板用不了的原因要能单独说清
  const panelReason = previewing ? formatPreviewExit(previewName, panelMotion !== "workspace")
    : deviceAvailability.notice ?? "所选物体没有状态数据，暂不能操作";
  const saveReason = !availability.allowed("savePose") ? panelReason : saveRefusal ?? panelReason;
  const showMotion = panelMotion === "compact" && !background;

  // 存为造型：选中的物体；没选就存所有有位置数据的物体
  const shapeIds =
    selectedIds.length > 0
      ? selectedIds
      : (allSnapshots ?? []).filter((snapshot) => snapshot.positions).map((snapshot) => snapshot.descriptor.id);
  const handleSaveShape = () => {
    onSaveShape?.({ objectIds: shapeIds, poseForObject });
  };

  const handleSaveCurrentPose = () => {
    onSaveCurrentPose?.({ objectIds: selectedIds, poseForObject });
  };

  const primary = snapshots[0];
  const dimensions = unionDimensions(snapshots.map((snapshot) => snapshot.descriptor.dimensions));
  const statusKeys = [...new Set(snapshots.map((snapshot) => snapshot.descriptor.status))];
  const statusLabels = [
    ...new Set(
      snapshots.map((snapshot) =>
        resolveObjectStatusLabel(snapshot.descriptor.status, snapshot.modelStatus),
      ),
    ),
  ];
  const objectLabel = !primary
    ? null
    : snapshots.length === 1
      ? primary.descriptor.name
      : `${primary.descriptor.name} +${snapshots.length - 1}`;
  const objectSummary = !primary
    ? ""
    : snapshots.length === 1
      ? `将对「${primary.descriptor.name}」执行此操作。`
      : `将对「${primary.descriptor.name}」等 ${snapshots.length} 个受控物体执行此操作。`;

  const handleCoupleChoice = (coupleFlag: 0 | 1) => {
    if (coupleFlag === 0) {
      couple.handleDecouple();
      return;
    }
    void couple.handleCouple();
  };

  const deviceIds = snapshots.map((snapshot) => snapshot.descriptor.id);

  const handleEnableChoice = (enableFlag: 0 | 1) => {
    void sendEnableModel(deviceIds, enableFlag);
  };

  const handleReset = () => {
    void sendResetModel(deviceIds);
  };

  const handleHome = () => {
    void home(deviceIds.map(String));
  };

  const handleStop = () => {
    void sendStopModel(deviceIds);
  };

  return (
    <div data-panel-command-scope className="custom-scrollbar h-full overflow-y-auto bg-card-muted">
      {liveLabel ? (
        <div className="px-3 pt-3">
          <div
            role="status"
            className="flex items-center gap-2 rounded-md bg-primary/10 px-3 py-2 text-body-sm font-semibold text-primary"
          >
            <Link2 className="h-4 w-4 shrink-0" aria-hidden />
            <span className="min-w-0 truncate">{liveLabel}</span>
          </div>
          {liveHint ? <p className="mt-1 px-1 text-body-sm text-muted-foreground">{liveHint}</p> : null}
        </div>
      ) : null}
      <StatusControlBar
        mainActions={mainActions}
        key={`${currentProject?.id}/${selectedIds.join(",")}/${deviceIds.join(",")}`}
        objectLabel={objectLabel}
        objectSummary={objectSummary}
        batchNames={snapshots.map((snapshot) => snapshot.descriptor.name)}
        status={statusLabels.join(" / ")}
        objectStatus={statusKeys.length === 1 ? (statusKeys[0] ?? "offline") : "offline"}
        notice={previewing ? availability.notice : null}
        panelReason={panelReason}
        allowed={operation => availability.allowed(operation) &&
          (selectedIds.length === snapshots.length || !["couple", "enable", "reset"].includes(operation))}
        coupleBusy={couple.busy}
        coupling={snapshots.some((snapshot) => snapshot.live && snapshot.modelStatus === 3)}
        coupled={snapshots.length > 0 && snapshots.length === selectedIds.length &&
          snapshots.every((snapshot) => snapshot.live && isCoupledModelStatus(snapshot.modelStatus))}
        hasAlarm={snapshots.some((snapshot) => snapshot.live && snapshot.descriptor.status === "alarm")}
        onCoupleChoice={handleCoupleChoice}
        onEnableChoice={handleEnableChoice}
        onReset={handleReset}
        onHome={handleHome}
        onStop={handleStop}
      />
      {!canMove && background && <NoJogPermission />}
      {canMove && !statusOnly && (
        <>
          <JogControl
            motionDisplay={showMotion && <PanelMotionDisplay variant="compact" />}
            motionNotice={showMotion && <PanelMotionNotice />}
            objectIds={selectedIds}
            dimensions={dimensions}
            editingPose={!!onDimensionWrite}
            disabled={background || panelMotion === "hidden" || !availability.allowed("jog")}
            panelDisabled={panelMotion === "hidden" || !deviceAvailability.allowed("dimension")}
            panelReason={panelReason}
            settingsDisabled={!availability.allowed("jogSettings")}
          />
          {!background && (
            <DimensionControl
              objectIds={selectedIds}
              disabled={!availability.allowed("dimension")}
              clearDisabled={!deviceAvailability.allowed("dimension")}
              goDisabled={!availability.allowed("go")}
              onClear={onClearTargets}
              onWrite={onDimensionWrite}
              showCurrent={showCurrentValues}
              onCaptureAxis={onCaptureAxis}
            />
          )}
        </>
      )}
      {canWritePose && onSaveCurrentPose && !statusOnly && (
        <QuickActions
          canSave={canSave}
          onSave={handleSaveCurrentPose}
          label={offline && !onDimensionWrite ? "保存影子位姿" : saveLabel}
          hint={saveBlockedReason}
          panelReason={saveReason}
          onSaveShape={onSaveShape ? handleSaveShape : undefined}
          canSaveShape={!previewing && shapeIds.length > 0 && (!offline || hasShadow)}
        />
      )}
      <AlertDialog open={couple.phase === "solving"}>
        <AlertDialogContent className="bg-card" data-panel-pending-command="Couple" data-panel-escape-disabled>
          <AlertDialogHeader>
            <AlertDialogTitle>正在计算耦合姿态…</AlertDialogTitle>
            <AlertDialogDescription>请等待反解完成，不要重复点击。</AlertDialogDescription>
          </AlertDialogHeader>
        </AlertDialogContent>
      </AlertDialog>
      <CouplePreviewDialog
        open={couple.phase === "preview"}
        preview={couple.preview}
        onCancel={couple.reset}
        onConfirm={couple.handleConfirmPreview}
      />
      <AlertDialog open={couple.phase === "error"} onOpenChange={(open) => { if (!open) couple.reset(); }}>
        <AlertDialogContent className="bg-card">
          <AlertDialogHeader>
            <AlertDialogTitle>耦合失败</AlertDialogTitle>
            <AlertDialogDescription>{couple.errorMessage || "未知错误"}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogAction onClick={couple.reset}>关闭</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};
