import { memo } from "react";
import { getMotionItemRepairIssue } from "@/app/project/project-motion-readiness";
import { PROGRAM_SLOTS_PER_PAGE } from "@/app/pages/console/components/program-panel/program-data";
import { useProject } from "@/app/project/use-project";
import { useProgram } from "../../../hooks/use-program";
import { useExecutorSlots } from "../../../hooks/use-executor-slots";
import { useSequencePreview } from "../../../hooks/use-sequence-preview";
import { useActionBuilder } from "../../action-builder/use-action-builder";
import { ExecutorPaginationBar } from "./executor-pagination-bar";
import { FaderSlot } from "./fader-slot";

type ExecutorsProps = {
  hardwareOnline?: boolean;
  onTriggerSequence: (slotIndex: number, sequenceId: number) => void;
  /** 传节目项身份 FaderSlotState.itemKey */
  onCancelReady: (itemKey: string) => void;
};

/** ExecArea 跟着任务卡每帧重渲染；推子槽只随自己的数据变化 */
export const Executors = memo(({ onTriggerSequence, onCancelReady, hardwareOnline }: ExecutorsProps) => {
  const { faderSlots, setFaderValue, setSlotRunOptions } = useExecutorSlots();
  const { program, reorderItemInChapter, moveItemAcrossChapter, currentChapterId, currentPageIndex } =
    useProgram();
  const { currentProject } = useProject();
  // 动作页里有没保存的草稿：推子槽提醒，运行的仍是上次保存的版本
  const { draftSequenceIds } = useActionBuilder();
  const { sequenceId: previewSequenceId, togglePreview, startPreview, stopPreview } =
    useSequencePreview();
  const document = currentProject?.document;

  const handleAssignFromDrag =
    (targetSlotIndex: number) =>
    (payload: { chapterId: string; index: number; kind: "sequence" }) => {
      if (payload.kind !== "sequence") return;
      const targetChapter = program.chapters.find((chapter) => chapter.id === currentChapterId);
      if (!targetChapter) return;
      const insertAt = Math.min(
        targetSlotIndex + currentPageIndex * PROGRAM_SLOTS_PER_PAGE,
        targetChapter.items.length,
      );
      if (payload.chapterId === currentChapterId) {
        reorderItemInChapter(currentChapterId, payload.index, insertAt);
      } else {
        moveItemAcrossChapter(payload.chapterId, payload.index, currentChapterId, insertAt);
      }
    };

  return (
    <section className="flex h-full flex-col bg-muted">
      <ExecutorPaginationBar />
      <div className="min-h-0 flex-1 overflow-y-hidden py-1 pr-2">
        <div className="h-full min-h-0 min-w-0 overflow-x-auto overflow-y-hidden">
          <div
            className="grid h-full w-full gap-1"
            style={{ gridTemplateColumns: `repeat(${PROGRAM_SLOTS_PER_PAGE}, minmax(72px, 1fr))` }}
          >
            {faderSlots.map((slot) => {
              const repairMessage =
                document && slot.sequence
                  ? getMotionItemRepairIssue(document, "sequence", slot.sequence.id)?.message ??
                    null
                  : null;
              return (
                <FaderSlot
                  key={slot.itemKey}
                  hardwareOnline={hardwareOnline}
                  slot={slot}
                  repairMessage={repairMessage}
                  unsaved={slot.sequence ? draftSequenceIds.has(slot.sequence.id) : false}
                  isPreviewing={previewSequenceId === slot.sequence?.id}
                  onPreviewToggle={() =>
                    slot.sequence &&
                    togglePreview(slot.sequence.id, {
                      faderPercent: slot.speedPercent,
                      ...slot.runOptions,
                    })
                  }
                  onPreviewHoldStart={() =>
                    slot.sequence &&
                    startPreview(slot.sequence.id, {
                      faderPercent: slot.speedPercent,
                      autoplay: true,
                      holdMode: true,
                      ...slot.runOptions,
                    })
                  }
                  onPreviewHoldEnd={stopPreview}
                  onGo={() => slot.sequence && onTriggerSequence(slot.index, slot.sequence.id)}
                  onCancelReady={() => onCancelReady(slot.itemKey)}
                  onRunOptionsChange={(patch) => setSlotRunOptions(slot.itemKey, patch)}
                  onFaderChange={(value) => setFaderValue(slot.itemKey, value)}
                  onAssignFromDrag={handleAssignFromDrag(slot.index)}
                />
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
});
