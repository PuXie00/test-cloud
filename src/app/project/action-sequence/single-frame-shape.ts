import type { ActionSequenceConfig, PoseBlock, StaticPresetBlock, TimelineBlock } from "./types";

/** 只看块的形状，不依赖运动计算 */

/** 能当起始帧的块：位姿，或者整组同一时刻出发的静态预设 */
type SingleFrameBlock = PoseBlock | StaticPresetBlock;

const isSingleFrameBlock = (block: TimelineBlock): block is SingleFrameBlock =>
  block.kind === "pose" || block.kind === "static-preset";

/**
 * 这些块不是单帧的原因：empty 还没有位姿；block 有指令、动态预设或引用；repeat 有模型不止一个位姿。
 * 是单帧时为 null。
 */
export type SingleFrameObstacle =
  | { kind: "empty" }
  | { kind: "block"; block: Exclude<TimelineBlock, SingleFrameBlock> }
  | { kind: "repeat"; objectId: number };

export const singleFrameObstacle = (blocks: readonly TimelineBlock[]): SingleFrameObstacle | null => {
  if (blocks.length === 0) return { kind: "empty" };
  const seen = new Set<number>();
  for (const block of blocks) {
    if (!isSingleFrameBlock(block)) return { kind: "block", block };
    for (const objectId of block.kind === "pose" ? [block.objectId] : block.orderedObjectIds) {
      if (seen.has(objectId)) return { kind: "repeat", objectId };
      seen.add(objectId);
    }
  }
  return null;
};

/**
 * 单帧：每台模型都只有起始帧，没有第二个位姿。起始帧的时刻是这台的出发时刻，位姿是要走到的位置。
 * 只看位姿现在的样子，不存标记也不用设置：加了第二个位姿就是多帧，删回一个又是单帧。
 */
export const isSingleFrame = (sequence: Pick<ActionSequenceConfig, "blocks"> | null | undefined): boolean =>
  !!sequence && singleFrameObstacle(sequence.blocks) === null;

/** 单帧里各台先后出发，不是同一时刻一起走 */
export const departsSeparately = (sequence: Pick<ActionSequenceConfig, "blocks">): boolean =>
  isSingleFrame(sequence) &&
  new Set(sequence.blocks.map((block) => (isSingleFrameBlock(block) ? block.atMs : null))).size > 1;
