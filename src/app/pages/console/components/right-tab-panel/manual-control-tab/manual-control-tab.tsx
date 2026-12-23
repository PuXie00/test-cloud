import { useState } from "react";
import { toast } from "sonner";
import { usePermissions } from "@/app/auth/permissions";
import { useProject } from "@/app/project/use-project";
import type { ModelPose } from "@/app/project/action-sequence/types";
import type { CapturedPoseRequest } from "@/app/project/capture-pose-sequence";
import { PanelMotionToast } from "@/app/panel/panel-motion-display";
import { useEditSequence } from "../../../hooks/use-edit-sequence";
import { useProgram } from "../../../hooks/use-program";
import { useConsoleDisplays } from "@/app/display/console-displays";
import { ManualControlPanel } from "./manual-control-panel";
import { SavePoseDialog } from "./save-pose-dialog";

/**
 * 控制页：保存当前位姿 = 新建动作序列并加入节目，先弹窗取名、选位置，确定后才加。
 * 停在别的页签或右栏收起时（background）藏起来但一直挂着：摇杆、旋钮和耦合、使能、复位、记录键照样可用，
 * 点动速度设置也不会变回默认；看不到面板，就用弹出提示说明点动的是谁、为什么不能动。
 */
export const ManualControlTab = ({ background = false }: { background?: boolean }) => {
  const { isTriple } = useConsoleDisplays();
  const { addCapturedPoseSequence, currentChapterId, program } = useProgram();
  const { can } = usePermissions();
  const captureChapterId =
    program.chapters.find((chapter) => chapter.id === currentChapterId)?.id ??
    program.chapters[0]?.id;

  const editSequence = useEditSequence();
  const { currentProject } = useProject();
  const existingNames = currentProject?.document?.motion.actionSequences.map(({ name }) => name) ?? [];
  const saveBlockedReason = !currentProject?.document ? "请先打开工程"
    : !captureChapterId && !can("program.edit") ? "新建章节需要节目编排权限" : null;
  const [captured, setCaptured] = useState<CapturedPoseRequest | null>(null);
  /** 连着存几个位姿时多半放在同一通道 */
  const [lastChannel, setLastChannel] = useState(0);

  // 按下时就把位姿记住：填名字期间设备或选择变了，存的仍是按下那一刻的
  const handleSaveCurrentPose = ({ objectIds, poseForObject }: CapturedPoseRequest) => {
    const poses = new Map<number, ModelPose>();
    for (const id of objectIds) {
      const pose = poseForObject(id);
      if (pose) poses.set(id, pose);
    }
    if (poses.size === 0) {
      toast.warning("没有保存：所选物体没有位置数据");
      return;
    }
    setCaptured({ objectIds: [...poses.keys()], poseForObject: (id) => poses.get(id) ?? null });
  };

  return (
    <div data-panel-manual hidden={background} className="h-full min-h-0">
      <ManualControlPanel
        background={background}
        panelMotion={isTriple ? "workspace" : "compact"}
        saveBlockedReason={saveBlockedReason}
        onSaveCurrentPose={handleSaveCurrentPose}
      />
      {background && <PanelMotionToast />}
      {captured && currentProject?.document && (
        <SavePoseDialog
          chapters={program.chapters}
          chapterId={captureChapterId}
          channelIndex={lastChannel}
          existingNames={existingNames}
          onSave={(placement) => {
            const result = addCapturedPoseSequence(captured, placement);
            if (!result.saved) return `没有保存：${result.reason}`;
            setLastChannel(result.channelIndex);
            toast.success(`已存为「${result.name}」，加到「${result.chapterName}」F${result.channelIndex + 1}`, editSequence
              ? { action: { label: "编辑", onClick: () => editSequence(result.sequenceId) } } : undefined);
            return null;
          }}
          onClose={() => setCaptured(null)}
        />
      )}
    </div>
  );
};
