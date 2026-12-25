import type { ExecCard } from "./use-exec-cards";

/**
 * 动作从 GO 到结束或停稳，全部成员都算占用。还没出发的、停着等下一段的模型遥测报的是静止，
 * 这时点动、手动 GO 或让另一条动作准备它，到点后两条运动指令会撞在一起。
 */
export const isOccupyingCard = (card: ExecCard): boolean =>
  card.plcActive === true ||
  (!card.emergencyStopped && (card.status === "running" || card.status === "stopping"));

export type MemberOccupancy = {
  /** 占着它的动作 */
  actionName: string;
  /** 单帧里还没出发：离出发还有多久（ms） */
  waitMs?: number;
};

export const memberOccupancy = (cards: readonly ExecCard[], objectId: number): MemberOccupancy | null => {
  for (const card of cards) {
    if (!isOccupyingCard(card) || !card.sequenceHandle?.deviceId?.includes(objectId)) continue;
    const departure = card.status === "running" ? card.departures?.find((item) => item.objectId === objectId) : undefined;
    const waitMs = departure && !departure.inPlace ? departure.departMs - (card.run?.runTimeMs ?? 0) : 0;
    return { actionName: card.name, ...(waitMs > 0 ? { waitMs } : {}) };
  }
  return null;
};

/** 0:28：不足 1 秒按 1 秒，免得显示 0:00 还没走 */
export const formatWait = (ms: number): string => {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

export const occupancyNotice = (objectName: string, { actionName, waitMs }: MemberOccupancy): string =>
  waitMs === undefined
    ? `${objectName} 在「${actionName}」里，结束后再操作`
    : `${objectName} 在「${actionName}」里，${formatWait(waitMs)} 后出发`;

/** 被占用的模型 → 占着它的动作名；内容没变时返回原来的对象，免得任务卡每帧更新都带着重渲染 */
export const occupiedMembers = (
  cards: readonly ExecCard[],
  previous: ReadonlyMap<number, string>,
): ReadonlyMap<number, string> => {
  const next = new Map<number, string>();
  for (const card of cards) {
    if (!isOccupyingCard(card)) continue;
    for (const id of card.sequenceHandle?.deviceId ?? []) next.set(id, card.name);
  }
  const same = next.size === previous.size && [...next].every(([id, name]) => previous.get(id) === name);
  return same ? previous : next;
};
