import { memo, useCallback, useLayoutEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { getMotionItemRepairIssue } from "@/app/project/project-motion-readiness";
import { sequenceObjectIds } from "@/app/project/action-sequence/sequence-object-ids";
import { hasStaggeredRefs } from "@/app/project/action-sequence/single-frame-references";
import { PROGRAM_CHANNEL_COUNT } from "@/app/project/program-channels";
import { useProject } from "@/app/project/use-project";
import { useEditSequence } from "../../../hooks/use-edit-sequence";
import { useProgram } from "../../../hooks/use-program";
import { useExecutorSlots } from "../../../hooks/use-executor-slots";
import { useExecCards } from "../../../hooks/use-exec-cards";
import { blocksChannelNavigation } from "../../../hooks/exec-card-run-status";
import { slotAbsence, type MemberProblems } from "../../../hooks/member-problems";
import { faderToSpeedPercent, speedPercentToFader } from "../../../hooks/speed-cap";
import { useSequencePreview } from "../../../hooks/use-sequence-preview";
import { useActionBuilder } from "../../action-builder/use-action-builder";
import { ExecutorPaginationBar } from "./executor-pagination-bar";
import { FaderSlot } from "./fader-slot";
import type { ChannelDestination, ChannelTransfer } from "./channel-controls";
import { OtherExecTasks } from "../exec-cards/exec-cards";
import { resolveChannelCardOwners } from "../channel-card-owners";

/** 实体面板的推杆四支一块、共三块，界面照样分块，抬手就能对上 */
const FADER_BANK_SIZE = 4;
const FADER_BANKS = Array.from({ length: PROGRAM_CHANNEL_COUNT / FADER_BANK_SIZE }, (_, bank) => bank * FADER_BANK_SIZE);

type ExecutorsProps = {
  /** 离线、报错的模型；内容不变时引用不变 */
  problems: MemberProblems;
  transfer?: ChannelTransfer;
  hardwareOnline?: boolean;
  onTriggerSequence: (slotIndex: number, sequenceId: number) => void;
  /** 传节目项身份 FaderSlotState.itemKey */
  onCancelReady: (itemKey: string) => void;
  onNavigateChannel: (slotIndex: number, destination: ChannelDestination) => void;
  onContinue: (cardId: string) => void;
  onReverseBack: (cardId: string) => void;
};

/** ExecArea 跟着任务卡每帧重渲染；推子槽只随自己的数据变化 */
export const Executors = memo(({ problems, onTriggerSequence, onCancelReady, onNavigateChannel, onContinue, onReverseBack, hardwareOnline, transfer }: ExecutorsProps) => {
  const { faderSlots, setFaderValue, setSlotRunOptions, slotForProgramItem } = useExecutorSlots();
  const { currentChapterId, moveItemToChannel } = useProgram();
  const { cards, setSpeed, stop, close } = useExecCards();
  const owners = resolveChannelCardOwners(cards, faderSlots, slotForProgramItem);
  const attached = faderSlots.map((slot) => owners.find((owner) => owner.slot?.itemKey === slot.itemKey)?.card);
  // 同路停稳的任务跟随原条目保留；若游标被别处改动，活动任务仍有停止入口。
  const others = owners.filter(({ card, slot }) => !attached.includes(card) &&
    (!slot || blocksChannelNavigation(card))).map(({ card }) => card);
  const { currentProject } = useProject();
  // 动作页里有没保存的草稿：推子槽提醒，运行的仍是上次保存的版本
  const { draftSequenceIds } = useActionBuilder();
  const editSequence = useEditSequence();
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
    <section className="flex h-full min-w-0 gap-1 bg-muted px-2 py-1">
      <ExecutorPaginationBar
        transitioning={transfer?.pending}
        scrollControls={(scrollEdges.left || scrollEdges.right) && (
          <div className="executor-channel-scroll" role="group" aria-label="浏览通道">
            <button type="button" aria-label="向左查看通道" title="向左查看通道" disabled={!scrollEdges.left}
              onClick={() => scrollChannels(-1)}>
              <ChevronLeft className="size-4" aria-hidden />
            </button>
            <button type="button" aria-label="向右查看通道" title="向右查看通道" disabled={!scrollEdges.right}
              onClick={() => scrollChannels(1)}>
              <ChevronRight className="size-4" aria-hidden />
            </button>
          </div>
        )}
      >
        <OtherExecTasks cards={others} />
      </ExecutorPaginationBar>
      <div className="min-h-0 min-w-0 flex-1">
        <div ref={railRef} onScroll={measureScroll} className="custom-scrollbar h-full min-w-0 overflow-x-auto overflow-y-hidden overscroll-x-contain [&::-webkit-scrollbar]:h-2">
          <div data-guide="console-action-exec-cards" className="fader-banks">
            {FADER_BANKS.map((first) => (
              <div key={first} role="group" aria-label={`F${first + 1}–F${first + FADER_BANK_SIZE}`} className="fader-bank">
                {faderSlots.slice(first, first + FADER_BANK_SIZE).map((slot) => {
                  const task = attached[slot.index];
                  const channelTasks = owners.filter((owner) => owner.slot?.index === slot.index).map((owner) => owner.card);
                  const maxPercent = task?.maxSpeedPercent ?? slot.maxSpeedPercent;
                  // 错峰引用的占用时长取决于起点，按准备键时用实际读数校验，不能按安装位提前禁用。
                  const authored = document?.motion.actionSequences.find(item => item.id === slot.sequence?.id);
                  const repairMessage =
                    document && slot.sequence && !(authored && hasStaggeredRefs(authored))
                      ? getMotionItemRepairIssue(document, "sequence", slot.sequence.id)?.message ??
                        null
                      : null;
                  return (
                    <FaderSlot
                      key={`${slot.chapterId}:${slot.index}`}
                      hardwareOnline={hardwareOnline}
                      transfer={transfer}
                      slot={slot}
                      task={task}
                      channelTasks={channelTasks}
                      onNavigate={(destination) => onNavigateChannel(slot.index, destination)}
                      onContinue={task ? () => onContinue(task.id) : undefined}
                      onReverse={task ? () => onReverseBack(task.id) : undefined}
                      onStop={stop}
                      onClose={task ? () => close(task.id) : undefined}
                      faderPosition={task ? speedPercentToFader(task.speedPercent, maxPercent) : slot.faderValue}
                      onTaskSpeedChange={task ? (percent) => {
                        setSpeed(task.id, percent);
                        setFaderValue(slot.itemKey, speedPercentToFader(percent, maxPercent));
                      } : undefined}
                      repairMessage={repairMessage}
                      absent={authored && problems.size + (slot.members || task ? 1 : 0) > 0
                        ? slotAbsence(sequenceObjectIds(authored), problems, slot, task) : undefined}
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
                      onEdit={editSequence && slot.sequence ? () => editSequence(slot.sequence!.id) : undefined}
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
            ))}
          </div>
        </div>
      </div>
    </section>
  );
});
