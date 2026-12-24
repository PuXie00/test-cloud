import type { SlotRect } from "@/app/viz3d";

type Point = { x: number; y: number };

/** 先排谁：报警最先，其次选中、在动；普通电机最后排，挤不下就让位 */
export const TAG_PRIORITY = { alarm: 0, selected: 1, moving: 2, normal: 3 } as const;

export type MotorTag = {
  motorId: string;
  objectId: string;
  /** 吊点、位置线线头在画布上的位置 */
  hoist: Point;
  end: Point;
  /** 左边的序号 */
  label: string;
  /** 右边的位置；null 时整块牌子只有序号 */
  value: string | null;
  priority: (typeof TAG_PRIORITY)[keyof typeof TAG_PRIORITY];
};

export type MotorTagBox = SlotRect & { motorId: string; labelWidth: number; showValue: boolean };

export const TAG_HEIGHT = 20;
/** 牌子里 12 px 等宽字的字宽；汉字占满 12 px */
const CHAR_WIDTH = 7.25;
const WIDE_CHAR_WIDTH = 12;
const TEXT_PADDING = 12;
/** 被挡住时上下错开一行 */
const ROW = TAG_HEIGHT + 3;
/** 不超过这么多台的模型，写全时多试几个位置 */
const SMALL_MODEL = 8;

const textWidth = (text: string): number =>
  Math.ceil([...text].reduce((width, char) => width + (char > "\u2e7f" ? WIDE_CHAR_WIDTH : CHAR_WIDTH), TEXT_PADDING));

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));

const overlaps = (a: SlotRect, b: SlotRect): boolean =>
  a.left < b.left + b.width + 2 && b.left < a.left + a.width + 2 &&
  a.top < b.top + b.height + 2 && b.top < a.top + a.height + 2;

/** 原位优先，再往上下各错开 count 行 */
const shifts = (count: number): number[] =>
  [0, ...Array.from({ length: count }, (_, row) => [-(row + 1) * ROW, (row + 1) * ROW]).flat()];

/** 牌子挂在线头外侧（线往上走在上面，往下走在下面）；线头出了画面，就沿着线退回到画面边 */
const boxAt = (tag: MotorTag, area: SlotRect, gap: number, showValue: boolean, shift: number): MotorTagBox => {
  const labelWidth = textWidth(tag.label);
  const width = labelWidth + (showValue ? textWidth(tag.value ?? "") : 0);
  const offset = gap + TAG_HEIGHT / 2;
  const wanted = tag.end.y + (tag.end.y <= tag.hoist.y + 1 ? -offset : offset);
  const minY = area.top + TAG_HEIGHT / 2;
  const maxY = area.top + area.height - TAG_HEIGHT / 2;
  const docked = clamp(wanted, minY, maxY);
  const along = Math.abs(tag.end.y - tag.hoist.y) < 1
    ? 1
    : clamp((docked - tag.hoist.y) / (wanted - tag.hoist.y), 0, 1);
  const x = tag.hoist.x + (tag.end.x - tag.hoist.x) * along;
  return {
    motorId: tag.motorId,
    left: Math.round(clamp(x - width / 2, area.left, area.left + area.width - width)),
    top: Math.round(clamp(docked + shift, minY, maxY) - TAG_HEIGHT / 2),
    width,
    height: TAG_HEIGHT,
    labelWidth,
    showValue,
  };
};

/**
 * 给每台电机的牌子找位置，互不遮挡。报警、选中、在动的先排，尽量写全，报警的一定画出来；
 * 其余按模型统一：放得下就都写全，放不下都只留序号，再挤就都不画，只剩 3D 里的线头。
 */
export const layoutMotorTags = (tags: readonly MotorTag[], area: SlotRect, gap: number): MotorTagBox[] => {
  const placed: MotorTagBox[] = [];
  const find = (tag: MotorTag, showValue: boolean, tries: readonly number[], taken: readonly MotorTagBox[]) => {
    for (const shift of tries) {
      const box = boxAt(tag, area, gap, showValue && tag.value !== null, shift);
      if (!taken.some((other) => overlaps(box, other))) return box;
    }
    return null;
  };

  const models = new Map<string, MotorTag[]>();
  for (const tag of [...tags].sort((a, b) => a.priority - b.priority)) {
    if (tag.priority === TAG_PRIORITY.normal) {
      models.set(tag.objectId, [...(models.get(tag.objectId) ?? []), tag]);
      continue;
    }
    const alarmed = tag.priority === TAG_PRIORITY.alarm;
    const box = find(tag, true, shifts(alarmed ? 4 : 2), placed)
      ?? find(tag, false, shifts(alarmed ? 4 : 1), placed)
      ?? (alarmed ? boxAt(tag, area, gap, false, 0) : null);
    if (box) placed.push(box);
  }

  for (const model of models.values()) {
    for (const showValue of [true, false]) {
      const tries = !showValue ? [0] : model.length <= SMALL_MODEL ? shifts(2) : [0, -ROW];
      const boxes: MotorTagBox[] = [];
      for (const tag of model) {
        const box = find(tag, showValue, tries, [...placed, ...boxes]);
        if (!box) break;
        boxes.push(box);
      }
      if (boxes.length === model.length) {
        placed.push(...boxes);
        break;
      }
    }
  }
  return placed;
};
