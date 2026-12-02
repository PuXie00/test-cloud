import { memo, useCallback, useLayoutEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { getMotionItemRepairIssue } from "@/app/project/project-motion-readiness";
import { PROGRAM_CHANNEL_COUNT } from "@/app/project/program-channels";
import { useProject } from "@/app/project/use-project";
import { useProgram } from "../../../hooks/use-program";
import { useExecutorSlots } from "../../../hooks/use-executor-slots";
import { useExecCards } from "../../../hooks/use-exec-cards";
import { faderToSpeedPercent, speedPercentToFader } from "../../../hooks/speed-cap";
import { useSequencePreview } from "../../../hooks/use-sequence-preview";
import { useActionBuilder } from "../../action-builder/use-action-builder";
import { ExecutorPaginationBar } from "./executor-pagination-bar";
import { FaderSlot } from "./fader-slot";
import { ChannelTask, UnavailableChannelShortcuts, type ChannelTaskProps } from "./channel-task";
import { OtherExecTasks } from "../exec-cards/exec-cards";

type ExecutorsProps = {
  onTriggerSequence: (slotIndex: number, sequenceId: number) => void;
  /** 传节目项身份 FaderSlotState.itemKey */
  onCancelReady: (itemKey: string) => void;
  onNextSequence: (cardId: string, prepareOnly?: boolean) => void;
  onContinue: (cardId: string) => void;
  onReverseBack: (cardId: string) => void;
};

/** ExecArea 跟着任务卡每帧重渲染；推子槽只随自己的数据变化 */
export const Executors = memo(({ onTriggerSequence, onCancelReady, onNextSequence, onContinue, onReverseBack }: ExecutorsProps) => {
  const { faderSlots, setFaderValue, setSlotRunOptions, nextFaderSlot } = useExecutorSlots();
  const { currentChapterId, moveItemToChannel, selectChannelEntry } = useProgram();
  const { cards, setSpeed, stop, close } = useExecCards();
  const attached = faderSlots.map((slot) => cards.find((card) =>
    card.source.kind === "fader" && card.source.itemKey === slot.itemKey && card.sequenceId === slot.sequence?.id,
  ));
  const others = cards.filter((card) => !attached.includes(card));
  const { currentProject } = useProject();
  // 动作页里有没保存的草稿：推子槽提醒，运行的仍是上次保存的版本
  const { draftSequenceIds } = useActionBuilder();
  const { sequenceId: previewSequenceId, togglePreview, startPreview, stopPreview } =
    useSequencePreview();
  const document = currentProject?.document;
  const railRef = useRef<HTMLDivElement>(null);
  const [scrollEdges, setScrollEdges] = useState({ left: false, right: false });
  const measureScroll = useCallback(() => {
    const rail = railRef.current;
    if (!rail) return;
    const left = rail.scrollLeft > 1;
    const right = rail.scrollLeft + rail.clientWidth < rail.scrollWidth - 1;
    setScrollEdges((previous) => previous.left === left && previous.right === right ? previous : { left, right });
  }, []);
  useLayoutEffect(() => {
    const rail = railRef.current;
    if (!rail) return;
    measureScroll();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measureScroll);
    observer.observe(rail);
    return () => observer.disconnect();
  }, [measureScroll]);
  const scrollChannels = (direction: number) => {
    const rail = railRef.current;
    if (rail) rail.scrollBy({ left: direction * rail.clientWidth });
  };

  const handleAssignFromDrag =
    (targetSlotIndex: number) =>
    (payload: { chapterId: string; index: number; kind: "sequence"; entryId?: string }) => {
      if (payload.kind !== "sequence") return;
      moveItemToChannel(payload.chapterId, payload.index, currentChapterId, targetSlotIndex, payload.entryId);
    };

  return (
    <section className="flex h-full min-w-0 flex-col bg-muted">
      <ExecutorPaginationBar>
        {(scrollEdges.left || scrollEdges.right) && (
          <div className="flex shrink-0 items-center" role="group" aria-label="浏览通道">
            <button type="button" aria-label="向左查看通道" title="向左查看通道" disabled={!scrollEdges.left}
              className="grid size-10 place-items-center rounded-sm hover:bg-accent disabled:opacity-30" onClick={() => scrollChannels(-1)}>
              <ChevronLeft className="size-4" aria-hidden />
            </button>
            <button type="button" aria-label="向右查看通道" title="向右查看通道" disabled={!scrollEdges.right}
              className="grid size-10 place-items-center rounded-sm hover:bg-accent disabled:opacity-30" onClick={() => scrollChannels(1)}>
              <ChevronRight className="size-4" aria-hidden />
            </button>
          </div>
        )}
        <OtherExecTasks cards={others} />
      </ExecutorPaginationBar>
      <div className="min-h-0 flex-1 px-2 py-1">
        <div ref={railRef} onScroll={measureScroll} className="custom-scrollbar h-full min-w-0 overflow-x-auto overflow-y-hidden overscroll-x-contain [&::-webkit-scrollbar]:h-2">
          <div
            data-guide="console-action-exec-cards"
            className="grid h-full w-full gap-1"
            style={{ gridTemplateColumns: `repeat(${PROGRAM_CHANNEL_COUNT}, minmax(92px, 1fr))` }}
          >
            {faderSlots.map((slot) => {
              const task = attached[slot.index];
              const next = task ? nextFaderSlot(slot) : null;
              const taskActions: ChannelTaskProps | null = task ? {
                card: task,
                busy: slot.isBusy || next?.isBusy === true,
                hasNext: Boolean(next?.sequence),
                onContinue: () => onContinue(task.id),
                onReverse: () => onReverseBack(task.id),
                onNext: (prepareOnly) => onNextSequence(task.id, prepareOnly),
                onStop: () => stop(task.id),
                onClose: () => {
                  close(task.id);
                  if (task.status === "completed" && next?.entryId) selectChannelEntry(slot.chapterId, slot.index, next.entryId);
                },
              } : null;
              const maxPercent = task?.maxSpeedPercent ?? slot.maxSpeedPercent;
              const repairMessage =
                document && slot.sequence
                  ? getMotionItemRepairIssue(document, "sequence", slot.sequence.id)?.message ??
                    null
                  : null;
              return (
                <FaderSlot
                  key={slot.itemKey}
                  slot={slot}
                  task={task}
                  taskControls={taskActions ? <ChannelTask {...taskActions} /> : undefined}
                  taskShortcuts={taskActions
                    ? <ChannelTask {...taskActions} placement="shortcuts" />
                    : slot.sequence && <UnavailableChannelShortcuts hasNext={Boolean(slot.nextSequence)} />}
                  taskMenu={taskActions ? <ChannelTask {...taskActions} placement="menu" /> : undefined}
                  faderPosition={task ? speedPercentToFader(task.speedPercent, maxPercent) : slot.faderValue}
                  onTaskSpeedChange={task ? (percent) => {
                    setSpeed(task.id, percent);
                    setFaderValue(slot.itemKey, speedPercentToFader(percent, maxPercent));
                  } : undefined}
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
                  onFaderChange={(value) => {
                    setFaderValue(slot.itemKey, value);
                    if (task) setSpeed(task.id, faderToSpeedPercent(value, maxPercent));
                  }}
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
