import { useCallback, useRef, useState } from "react";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import type { ProjectSetup } from "@/app/project/project-document-types";
import { editChannelInterval, type ChannelTransitionDraft } from "./channel-transition-draft";

// 正式序列 ID 为 1–65535。只在时间轴内部使用，绝不加入序列库和工程草稿。
export const TRANSITION_EDIT_ID = -1;

type TransitionFrame = {
  sequence: ActionSequenceConfig;
  channel?: ChannelTransitionDraft;
};

type TransitionDraft = TransitionFrame & {
  pair?: { firstName: string; secondName: string };
  channelSetup?: ProjectSetup;
  returnCursorMs: number;
  past: TransitionFrame[];
  future: TransitionFrame[];
};

const frame = ({ sequence, channel }: TransitionFrame): TransitionFrame => ({ sequence, channel });

/** 临时编排拥有独立的撤销栈，取消时不影响普通序列的草稿和编辑历史。 */
export function useTransitionDraft(historyLimit: number) {
  const [transition, setTransition] = useState<TransitionDraft | null>(null);
  const current = useRef<TransitionDraft | null>(null);
  const lastStep = useRef<object | null>(null);
  const replace = useCallback((next: TransitionDraft | null) => {
    current.current = next;
    lastStep.current = null;
    setTransition(next);
  }, []);

  const edit = useCallback((sequence: ActionSequenceConfig, step: object | null, reset?: ChannelTransitionDraft) => {
    const draft = current.current;
    if (!draft) return;
    // 拖动期间沿用编辑器的同一步，松手后只需撤销一次。
    const past = step && step === lastStep.current
      ? draft.past
      : [...draft.past, frame(draft)].slice(-historyLimit);
    const channel = reset ?? (draft.channel && editChannelInterval(draft.channel, sequence));
    replace({ ...draft, channel, sequence, past, future: [] });
    lastStep.current = step;
  }, [historyLimit, replace]);

  const stepHistory = useCallback((direction: "undo" | "redo") => {
    const draft = current.current;
    if (!draft) return null;
    const { past, future } = draft;
    const target = (direction === "undo" ? past : future).at(-1);
    if (!target) return null;
    // 点到别的行后再撤销或重做，仍聚焦实际编辑的那一行。
    const previous = frame(draft);
    if (previous.channel && target.channel) {
      const { index, objectId } = target.channel;
      previous.channel = { ...previous.channel, index, objectId };
      previous.sequence = previous.channel.intervals[index]!.sequence;
    }
    replace({
      ...draft,
      ...target,
      past: direction === "undo" ? past.slice(0, -1) : [...past, previous],
      future: direction === "undo" ? [...future, previous] : future.slice(0, -1),
    });
    return target;
  }, [replace]);

  return { transition, current, replace, edit, stepHistory };
}
