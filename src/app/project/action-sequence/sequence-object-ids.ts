import type { ActionSequenceConfig } from "./types";

/**
 * 序列引用的全部物体 id：单物体块的 objectId + 预设块的 orderedObjectIds。
 * 执行时标了不参加的（absentObjectIds）不算。
 */
export const sequenceObjectIds = (sequence: ActionSequenceConfig): Set<number> => {
  const ids = new Set<number>();
  for (const block of sequence.blocks) {
    if (block.kind === "pose" || block.kind === "instruction") {
      ids.add(block.objectId);
      continue;
    }
    for (const objectId of block.orderedObjectIds) ids.add(objectId);
  }
  for (const objectId of sequence.absentObjectIds ?? []) ids.delete(objectId);
  return ids;
};

/**
 * 执行用的动作：只有这几台参加。编排原样留着，预设先按全员排好队形再去掉别的（见 resolveParticipants），
 * 参加的模型的时刻、总时长和准备指纹都不变。不能直接删块：预设的队形会变，前后引用的端点也会断。
 */
export const withParticipants = (sequence: ActionSequenceConfig, objectIds: Iterable<number>): ActionSequenceConfig => {
  const joining = new Set(objectIds);
  const current = sequence.absentObjectIds ?? [];
  const members = [...sequenceObjectIds({ ...sequence, absentObjectIds: undefined })];
  const absent = members.filter((id) => !joining.has(id)).sort((left, right) => left - right);
  if (absent.length === current.length && absent.every((id, index) => id === current[index])) return sequence;
  const { absentObjectIds: _previous, ...authored } = sequence;
  return absent.length > 0 ? { ...authored, absentObjectIds: absent } : authored;
};
