import { useRef } from "react";
import type { ActionSequenceConfig } from "@/app/project/action-sequence/types";
import { blockStartMs } from "../batch-ops";
import { useBatchEdit } from "../use-batch-edit";

/** 时间轴上挪时刻、拉间隔：拖动中都从开始那一刻算，松手记一步，也算“刚才改的”，换个地方能照样再改 */
export const useTimingDrag = (sequence: ActionSequenceConfig | null) => {
  const { ops, live, endLive } = useBatchEdit();
  const origin = useRef<ActionSequenceConfig | null>(null);
  const shift = (blockIds: readonly string[], deltaMs: number) => live(ops.move(deltaMs), blockIds);
  return {
    shift,
    /** 单独拖一块，给的是想去的时刻 */
    moveTo: (blockId: string, atMs: number) => {
      const block = (origin.current ??= sequence)?.blocks.find((item) => item.id === blockId);
      if (block) shift([blockId], atMs - blockStartMs(block));
    },
    stretch: (blockIds: readonly string[], spanMs: number) => live(ops.stretch(spanMs), blockIds),
    end: () => {
      origin.current = null;
      endLive();
    },
  };
};
