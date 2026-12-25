import type { ActionSequenceConfig, PoseBlock, StaticPresetBlock, TimelineBlock } from "./types";

/** 只看块的形状，不依赖运动计算 */

/** 能当起始帧的块：位姿，或者整组同一时刻出发的静态预设 */
type SingleFrameBlock = PoseBlock | StaticPresetBlock;

const isSingleFrameBlock = (block: TimelineBlock): block is SingleFrameBlock =>
  block.kind === "pose" || block.kind === "static-preset";

/**
 * 单帧：每台模型都只有起始帧，没有第二个位姿。起始帧的时刻是这台的出发时刻，位姿是要走到的位置。
 * 只看位姿现在的样子，不存标记也不用设置：加了第二个位姿就是多帧，删回一个又是单帧。
 * 带指令、动态预设或引用的是多帧。
 */
export const isSingleFrame = (sequence: Pick<ActionSequenceConfig, "blocks"> | null | undefined): boolean => {
  if (!sequence?.blocks.length) return false;
  const seen = new Set<number>();
  return sequence.blocks.every((block) =>
    isSingleFrameBlock(block) &&
    (block.kind === "pose" ? [block.objectId] : block.orderedObjectIds).every((id) => !seen.has(id) && seen.add(id)));
};

/** 单帧里各台先后出发，不是同一时刻一起走 */
export const departsSeparately = (sequence: Pick<ActionSequenceConfig, "blocks">): boolean =>
  isSingleFrame(sequence) &&
  new Set(sequence.blocks.map((block) => (isSingleFrameBlock(block) ? block.atMs : null))).size > 1;
